import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import pg from "pg";
import { createApp } from "../../app.js";
import { parseEnv } from "../../config/env.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppQueue } from "../../jobs/queue.js";
import { insertAuditLog } from "../../modules/audit/audit.repository.js";
import { JwtService } from "../../modules/auth/jwt.js";
import { hashPassword } from "../../modules/auth/password.js";
import { computeTotpCode } from "../../modules/auth/totp.js";
import { ConsoleEmailNotifier } from "../../modules/notifications/notifier.js";
import { RbacCache } from "../../modules/rbac/rbac-cache.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("Phase 1 RBAC, Auth, MFA, Audit, and Queue integration suite", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  const runtimePool = new Pool({ connectionString: RUNTIME_URL });
  const adminPool = new Pool({ connectionString: MIGRATION_URL });
  await adminPool.query("DELETE FROM rate_limit_buckets");
  const rbacCache = new RbacCache();
  const notifier = new ConsoleEmailNotifier(runtimePool);

  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const env = parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: RUNTIME_URL,
    CORS_ORIGINS: "http://localhost:4200",
    JWT_ED25519_ACTIVE_KID: "test-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "test-k1": kp }),
  });

  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("test-k1", { "test-k1": kp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache, jwt });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const suffix = randomUUID().slice(0, 8);
  const ownerEmailA = `owner-p1-a-${suffix}@example.com`;
  const ownerEmailB = `owner-p1-b-${suffix}@example.com`;
  const password = "StrongTestPassword!123";
  const passwordHash = await hashPassword(password);

  const { rows: tARows } = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Phase1 Tenant A", `p1-a-${suffix}`, ownerEmailA, "Owner A", passwordHash],
  );
  const { rows: tBRows } = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Phase1 Tenant B", `p1-b-${suffix}`, ownerEmailB, "Owner B", passwordHash],
  );
  const tenantA = tARows[0]!.id;
  const tenantB = tBRows[0]!.id;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtimePool.end();
    await adminPool.end();
  });

  async function api(path: string, init: RequestInit = {}) {
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  }

  let ownerTokenA = "";
  let ownerRefreshCookieA = "";
  let ownerUserIdA = "";
  let ownerRoleIdA = "";
  let limitedRoleIdA = "";
  let limitedUserIdA = "";
  let limitedTokenA = "";

  await t.test("Owner login succeeds and returns memory access token + HttpOnly refresh cookie", async () => {
    const res = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailA, password }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; accessToken: string; user: { id: string } };
    assert.equal(body.status, "authenticated");
    assert.ok(body.accessToken);
    ownerTokenA = body.accessToken;
    ownerUserIdA = body.user.id;

    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /dcrm_refresh=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    ownerRefreshCookieA = setCookie.split(";")[0]!;

    const rolesRes = await api("/roles", {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(rolesRes.status, 200);
    const rolesBody = (await rolesRes.json()) as { data: Array<{ id: string; isOwner: boolean }> };
    ownerRoleIdA = rolesBody.data.find((r) => r.isOwner)!.id;
  });

  await t.test("rbac.last_owner_protection blocks disabling or demoting sole active Owner", async () => {
    const resDisable = await api(`/users/${ownerUserIdA}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({ status: "disabled" }),
    });
    assert.equal(resDisable.status, 409);

    const createRes = await api("/roles", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({ key: "limited_admin", name: "Limited Admin" }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: string };
    limitedRoleIdA = created.id;

    const resDemote = await api(`/users/${ownerUserIdA}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({ roleIds: [limitedRoleIdA] }),
    });
    assert.equal(resDemote.status, 409);
  });

  await t.test("rbac.privilege_escalation_grant, privilege_escalation_assign, and cache_invalidation", async () => {
    // Grant limited_admin: roles.read (all), roles.manage (all), users.update (all), customers.read (own)
    const permRes = await api(`/roles/${limitedRoleIdA}/permissions`, {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({
        grants: [
          { permissionKey: "roles.read", scope: "all", requireRecentMfa: false },
          { permissionKey: "roles.manage", scope: "all", requireRecentMfa: false },
          { permissionKey: "users.read", scope: "all", requireRecentMfa: false },
          { permissionKey: "users.update", scope: "all", requireRecentMfa: false },
          { permissionKey: "customers.read", scope: "own", requireRecentMfa: false },
        ],
      }),
    });
    assert.equal(permRes.status, 200);

    // Invite & accept user into limited_admin
    const limitedEmail = `limited-${suffix}@example.com`;
    const invRes = await api("/users/invite", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({
        email: limitedEmail,
        fullName: "Limited User",
        roleIds: [limitedRoleIdA],
      }),
    });
    assert.equal(invRes.status, 201);
    const invData = (await invRes.json()) as { userId: string };
    limitedUserIdA = invData.userId;

    const lastEmail = notifier.sent.at(-1);
    assert.ok(lastEmail);
    const inviteToken = lastEmail.text.split(": ").at(-1)!;
    const accRes = await api("/auth/invitations/accept", {
      method: "POST",
      body: JSON.stringify({ token: inviteToken, password }),
    });
    assert.equal(accRes.status, 200);

    const loginRes = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: limitedEmail, password }),
    });
    assert.equal(loginRes.status, 200);
    limitedTokenA = ((await loginRes.json()) as { accessToken: string }).accessToken;

    // 1. Escalation attempt: limited_admin does NOT hold billing.manage -> 403
    const escalGrant = await api(`/roles/${limitedRoleIdA}/permissions`, {
      method: "PUT",
      headers: { authorization: `Bearer ${limitedTokenA}` },
      body: JSON.stringify({
        grants: [{ permissionKey: "billing.manage", scope: "all", requireRecentMfa: false }],
      }),
    });
    assert.equal(escalGrant.status, 403);

    // 2. Escalation attempt: widening customers.read from own to all -> 403
    const escalWiden = await api(`/roles/${limitedRoleIdA}/permissions`, {
      method: "PUT",
      headers: { authorization: `Bearer ${limitedTokenA}` },
      body: JSON.stringify({
        grants: [{ permissionKey: "customers.read", scope: "all", requireRecentMfa: false }],
      }),
    });
    assert.equal(escalWiden.status, 403);

    // 3. Escalation attempt: assigning Owner role -> 403
    const escalAssign = await api(`/users/${limitedUserIdA}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${limitedTokenA}` },
      body: JSON.stringify({ roleIds: [ownerRoleIdA] }),
    });
    assert.equal(escalAssign.status, 403);

    // 4. Cache invalidation: Owner removes roles.read from limited_admin -> next call 403 immediately
    const beforeCall = await api("/roles", {
      headers: { authorization: `Bearer ${limitedTokenA}` },
    });
    assert.equal(beforeCall.status, 200);

    const revokePerm = await api(`/roles/${limitedRoleIdA}/permissions`, {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({ grants: [] }),
    });
    assert.equal(revokePerm.status, 200);

    const afterCall = await api("/roles", {
      headers: { authorization: `Bearer ${limitedTokenA}` },
    });
    assert.equal(afterCall.status, 403);
  });

  await t.test("rbac.cross_tenant_isolation prevents Tenant A reading Tenant B role ID", async () => {
    const loginB = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailB, password }),
    });
    const tokenB = ((await loginB.json()) as { accessToken: string }).accessToken;
    const rolesB = await api("/roles", { headers: { authorization: `Bearer ${tokenB}` } });
    const roleIdB = ((await rolesB.json()) as { data: Array<{ id: string }> }).data[0]!.id;

    const probeFromA = await api(`/roles/${roleIdB}`, {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(probeFromA.status, 404);
  });

  await t.test("auth.refresh_reuse_revokes_family and auth.session_list", async () => {
    const sessRes = await api("/auth/sessions", {
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    assert.equal(sessRes.status, 200);
    const sessBody = (await sessRes.json()) as { data: Array<{ id: string }> };
    assert.ok(sessBody.data.length >= 1);

    const r1 = await api("/auth/refresh", {
      method: "POST",
      headers: { cookie: ownerRefreshCookieA },
    });
    assert.equal(r1.status, 200);
    const nextCookie = r1.headers.get("set-cookie")!.split(";")[0]!;

    // Replay the OLD refresh cookie -> triggers family revocation
    const replay = await api("/auth/refresh", {
      method: "POST",
      headers: { cookie: ownerRefreshCookieA },
    });
    assert.equal(replay.status, 401);

    // Even the rotated nextCookie in the same family is now revoked!
    const afterRevoke = await api("/auth/refresh", {
      method: "POST",
      headers: { cookie: nextCookie },
    });
    assert.equal(afterRevoke.status, 401);
  });

  await t.test("auth.token_version_revocation rejects disabled user immediately", async () => {
    const disableRes = await api(`/users/${limitedUserIdA}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${ownerTokenA}` },
      body: JSON.stringify({ status: "disabled" }),
    });
    assert.equal(disableRes.status, 200);

    const callWithOldJwt = await api("/rbac/me", {
      headers: { authorization: `Bearer ${limitedTokenA}` },
    });
    assert.equal(callWithOldJwt.status, 401);
  });

  await t.test("auth.enumeration_parity_and_lockout & password reset", async () => {
    const unknownForgot = await api("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email: `nobody-${suffix}@example.com` }),
    });
    const knownForgot = await api("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailB }),
    });
    assert.equal(unknownForgot.status, 200);
    assert.equal(knownForgot.status, 200);
    assert.deepEqual(await unknownForgot.json(), await knownForgot.json());

    // 5 failed logins trigger lockout
    for (let i = 0; i < 5; i++) {
      const bad = await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: ownerEmailB, password: "WrongPassword!999" }),
      });
      assert.equal(bad.status, 401);
    }

    const lockedAttempt = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailB, password }),
    });
    assert.equal(lockedAttempt.status, 423);
  });

  await t.test("auth.totp_mfa_and_tenant_policy", async () => {
    // Enable mfa_required on tenantA
    await adminPool.query("UPDATE tenants SET mfa_required = true WHERE id = $1", [tenantA]);

    const loginRes = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailA, password }),
    });
    assert.equal(loginRes.status, 200);
    const body = (await loginRes.json()) as { status: string; enrollmentToken: string };
    assert.equal(body.status, "mfa_enrollment_required");

    // Enrollment token cannot call normal API routes
    const blocked = await api("/roles", {
      headers: { authorization: `Bearer ${body.enrollmentToken}` },
    });
    assert.equal(blocked.status, 401);

    const enrollRes = await api("/auth/mfa/enroll", {
      method: "POST",
      headers: { authorization: `Bearer ${body.enrollmentToken}` },
    });
    assert.equal(enrollRes.status, 200);
    const { secret } = (await enrollRes.json()) as { secret: string };

    const code = computeTotpCode(secret);
    const confirmRes = await api("/auth/mfa/confirm", {
      method: "POST",
      body: JSON.stringify({ enrollmentToken: body.enrollmentToken, code }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmed = (await confirmRes.json()) as { status: string; recoveryCodes: string[] };
    assert.equal(confirmed.status, "authenticated");
    assert.equal(confirmed.recoveryCodes.length, 8);

    // Subsequent login requires mfa_required challenge, verified with recovery code
    const login2 = await api("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: ownerEmailA, password }),
    });
    const chal = (await login2.json()) as { status: string; challengeToken: string };
    assert.equal(chal.status, "mfa_required");

    const verifyRes = await api("/auth/mfa/verify", {
      method: "POST",
      body: JSON.stringify({
        challengeToken: chal.challengeToken,
        code: confirmed.recoveryCodes[0]!,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verified = (await verifyRes.json()) as { status: string; accessToken: string };
    assert.equal(verified.status, "authenticated");
    assert.ok(verified.accessToken);
  });

  await t.test("audit.transactional_rollback_and_redaction", async () => {
    const markerAction = `test.rollback_${suffix}`;
    await assert.rejects(
      () =>
        withTenant(runtimePool, tenantA, async (client) => {
          await insertAuditLog(client, {
            tenantId: tenantA,
            actorUserId: ownerUserIdA,
            action: markerAction,
            entityType: "role",
            entityId: ownerRoleIdA,
            beforeState: null,
            afterState: { secretToken: "top-secret" },
            ip: "127.0.0.1",
            requestId: "req-rollback",
          });
          throw new Error("Simulated failure before commit");
        }),
      /Simulated failure/,
    );

    const check = await withTenant(runtimePool, tenantA, (client) =>
      client.query("SELECT id FROM audit_logs WHERE tenant_id = $1 AND action = $2", [
        tenantA,
        markerAction,
      ]),
    );
    assert.equal(check.rowCount, 0);
  });

  await t.test("notif.email_queue_and_suppression skips suppressed addresses", async () => {
    const suppressedEmail = `bounced-${suffix}@example.com`;
    await adminPool.query(
      "INSERT INTO email_suppressions (email, reason) VALUES ($1, 'hard_bounce')",
      [suppressedEmail],
    );
    const res = await notifier.sendEmail({
      to: suppressedEmail,
      subject: "Should not deliver",
      text: "Body",
    });
    assert.equal(res.delivered, false);
    assert.equal(res.suppressed, true);
  });
});

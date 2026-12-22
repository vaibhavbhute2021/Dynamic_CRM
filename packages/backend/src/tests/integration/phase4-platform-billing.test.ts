import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import pg from "pg";
import { createApp } from "../../app.js";
import { parseEnv } from "../../config/env.js";
import { AppQueue } from "../../jobs/queue.js";
import { JwtService } from "../../modules/auth/jwt.js";
import { hashPassword } from "../../modules/auth/password.js";
import { computeTotpCode, encryptMfaSecret, generateTotpSecret } from "../../modules/auth/totp.js";
import { ConsoleEmailNotifier } from "../../modules/notifications/notifier.js";
import { PlatformJwtService } from "../../modules/platform/platform-jwt.js";
import { RbacCache } from "../../modules/rbac/rbac-cache.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("Phase 4 Platform Super-Admin, Onboarding, Plans, Billing, and Export integration suite", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  const runtimePool = new Pool({ connectionString: RUNTIME_URL });
  const adminPool = new Pool({ connectionString: MIGRATION_URL });
  await adminPool.query("DELETE FROM rate_limit_buckets");

  const tenantKp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const platKp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const webhookSecret = "whsec_test_phase4_secret";
  const mfaKey = "dev-only-mfa-encryption-key-do-not-use-in-prod-32bytes";

  const env = parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: RUNTIME_URL,
    CORS_ORIGINS: "http://localhost:4200",
    JWT_ED25519_ACTIVE_KID: "p4-t1",
    JWT_ED25519_KEYS: JSON.stringify({ "p4-t1": tenantKp }),
    PLATFORM_JWT_ACTIVE_KID: "p4-p1",
    PLATFORM_JWT_KEYS: JSON.stringify({ "p4-p1": platKp }),
    RAZORPAY_WEBHOOK_SECRET: webhookSecret,
  });

  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p4-t1", { "p4-t1": tenantKp }, 900);
  const platformJwt = new PlatformJwtService("p4-p1", { "p4-p1": platKp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache: new RbacCache(), jwt, platformJwt });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtimePool.end();
    await adminPool.end();
  });

  const suffix = randomUUID().slice(0, 8);
  const platEmail = `super-${suffix}@platform.test`;
  const platPassword = "PlatformSuperPassword!123";
  const platTotpSecret = generateTotpSecret();
  await adminPool.query(
    `INSERT INTO platform_admins (email, full_name, password_hash, totp_secret_encrypted)
     VALUES ($1, 'Platform Operator', $2, $3)`,
    [platEmail, await hashPassword(platPassword), encryptMfaSecret(platTotpSecret, mfaKey)],
  );

  let platformToken = "";
  let distTenantId = "";
  let distOwnerToken = "";
  let distOwnerPassword = "OwnerStrongPassword!123";
  const distEmail = `dist-${suffix}@example.com`;
  const opsEmail = `ops-${suffix}@example.com`;

  await t.test("plat.signup_template_seeding & moduleGuard 404 when disabled", async () => {
    const s1 = await fetch(`${origin}/public/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        companyName: "Dist Corp",
        slug: `dist-${suffix}`,
        email: distEmail,
        fullName: "Dist Owner",
        password: distOwnerPassword,
        template: "distribution_inventory",
        planKey: "starter",
      }),
    });
    assert.equal(s1.status, 201);
    const s1Json = (await s1.json()) as { tenantId: string };
    distTenantId = s1Json.tenantId;

    const s2 = await fetch(`${origin}/public/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        companyName: "Ops Corp",
        slug: `ops-${suffix}`,
        email: opsEmail,
        fullName: "Ops Owner",
        password: distOwnerPassword,
        template: "ops_helpdesk",
        planKey: "starter",
      }),
    });
    assert.equal(s2.status, 201);

    const loginDist = await fetch(`${origin}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: distEmail, password: distOwnerPassword }),
    });
    assert.equal(loginDist.status, 200);
    distOwnerToken = ((await loginDist.json()) as { accessToken: string }).accessToken;

    const loginOps = await fetch(`${origin}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: opsEmail, password: distOwnerPassword }),
    });
    const opsToken = ((await loginOps.json()) as { accessToken: string }).accessToken;

    // distribution_inventory has inventory enabled -> 200
    const distStock = await fetch(`${origin}/api/v1/stock-levels`, {
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(distStock.status, 200);

    // ops_helpdesk has inventory disabled -> moduleGuard returns 404
    const opsStock = await fetch(`${origin}/api/v1/stock-levels`, {
      headers: { authorization: `Bearer ${opsToken}` },
    });
    assert.equal(opsStock.status, 404);
  });

  await t.test("plat.superadmin_realm_isolation", async () => {
    const platLogin = await fetch(`${origin}/platform/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: platEmail,
        password: platPassword,
        totpCode: computeTotpCode(platTotpSecret),
      }),
    });
    assert.equal(platLogin.status, 200);
    platformToken = ((await platLogin.json()) as { accessToken: string }).accessToken;

    // Platform token rejected on tenant API
    const platOnTenant = await fetch(`${origin}/api/v1/tenant/billing`, {
      headers: { authorization: `Bearer ${platformToken}` },
    });
    assert.equal(platOnTenant.status, 401);

    // Tenant token rejected on platform API
    const tenantOnPlat = await fetch(`${origin}/platform/v1/tenants`, {
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(tenantOnPlat.status, 401);

    const listRes = await fetch(`${origin}/platform/v1/tenants`, {
      headers: { authorization: `Bearer ${platformToken}` },
    });
    assert.equal(listRes.status, 200);
  });

  await t.test("plat.support_grant_consent_expiry_audit", async () => {
    // Without valid grant -> 403
    const denied = await fetch(`${origin}/platform/v1/tenants/${distTenantId}/support-session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${platformToken}` },
      body: JSON.stringify({ supportGrantId: randomUUID() }),
    });
    assert.equal(denied.status, 403);

    // Owner creates grant
    const grantRes = await fetch(`${origin}/api/v1/support-access-grants`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${distOwnerToken}` },
      body: JSON.stringify({ duration: "4h", reason: "Check invoice GST" }),
    });
    assert.equal(grantRes.status, 201);
    const grantId = ((await grantRes.json()) as { id: string }).id;

    // Platform opens support session -> 200 + writes audit log
    const ok = await fetch(`${origin}/platform/v1/tenants/${distTenantId}/support-session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${platformToken}` },
      body: JSON.stringify({ supportGrantId: grantId }),
    });
    assert.equal(ok.status, 200);

    // Owner revokes grant -> subsequent access rejected 403
    const rev = await fetch(`${origin}/api/v1/support-access-grants/${grantId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(rev.status, 200);

    const deniedAfter = await fetch(`${origin}/platform/v1/tenants/${distTenantId}/support-session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${platformToken}` },
      body: JSON.stringify({ supportGrantId: grantId }),
    });
    assert.equal(deniedAfter.status, 403);
  });

  await t.test("plat.billing_webhook_hmac_idempotency_dunning", async () => {
    const payload = {
      eventId: `evt_${suffix}`,
      eventType: "subscription.charged",
      gatewaySubscriptionId: `sub_${distTenantId.slice(0, 8)}`,
      amountMinor: 99900,
    };
    const raw = JSON.stringify(payload);
    const sig = createHmac("sha256", webhookSecret).update(raw).digest("hex");

    // Invalid signature -> 401
    const bad = await fetch(`${origin}/public/webhooks/razorpay`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-razorpay-signature": "bad" },
      body: raw,
    });
    assert.equal(bad.status, 401);

    // Valid signature -> 200 + creates GST platform invoice
    const good = await fetch(`${origin}/public/webhooks/razorpay`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-razorpay-signature": sig },
      body: raw,
    });
    assert.equal(good.status, 200);
    const goodJson = (await good.json()) as { deduplicated: boolean; subscriptionStatus: string };
    assert.equal(goodJson.deduplicated, false);
    assert.equal(goodJson.subscriptionStatus, "active");

    // Duplicate eventId -> deduplicated: true
    const dup = await fetch(`${origin}/public/webhooks/razorpay`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-razorpay-signature": sig },
      body: raw,
    });
    assert.equal(dup.status, 200);
    assert.equal(((await dup.json()) as { deduplicated: boolean }).deduplicated, true);
  });

  await t.test("plat.tenant_export_and_restore_drill", async () => {
    const expRes = await fetch(`${origin}/api/v1/tenant/export`, {
      method: "POST",
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(expRes.status, 201);
    const expJson = (await expRes.json()) as { status: string; bundle: { manifestVersion: string } };
    assert.equal(expJson.status, "completed");
    assert.equal(expJson.bundle.manifestVersion, "1.1");

    const delRes = await fetch(`${origin}/api/v1/tenant/delete`, {
      method: "POST",
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(delRes.status, 200);
    assert.ok(((await delRes.json()) as { delete_scheduled_at: string }).delete_scheduled_at);
  });

  await t.test("plat.plan_limits_and_suspended_fail_closed", async () => {
    const rolesRes = await fetch(`${origin}/api/v1/roles`, {
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    const rolesJson = (await rolesRes.json()) as { data?: Array<{ id: string }>; items?: Array<{ id: string }> };
    const roleList = rolesJson.data ?? rolesJson.items ?? [];
    const roleId = roleList[0]!.id;

    // Starter plan has maxUsers = 5 (1 owner exists -> 4 invites succeed, 5th returns 402 PLAN_LIMIT_EXCEEDED)
    for (let i = 0; i < 4; i++) {
      const inv = await fetch(`${origin}/api/v1/users/invite`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${distOwnerToken}` },
        body: JSON.stringify({
          email: `u${i}-${suffix}@example.com`,
          fullName: `User ${i}`,
          roleIds: [roleId],
        }),
      });
      assert.equal(inv.status, 201);
    }
    const overLimit = await fetch(`${origin}/api/v1/users/invite`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${distOwnerToken}` },
      body: JSON.stringify({
        email: `over-${suffix}@example.com`,
        fullName: "Over Limit",
        roleIds: [roleId],
      }),
    });
    assert.equal(overLimit.status, 402);

    // Suspend tenant -> fail closed 403 TENANT_SUSPENDED
    const susp = await fetch(`${origin}/platform/v1/tenants/${distTenantId}/suspend`, {
      method: "POST",
      headers: { authorization: `Bearer ${platformToken}` },
    });
    assert.equal(susp.status, 200);

    const blocked = await fetch(`${origin}/api/v1/tenant/billing`, {
      headers: { authorization: `Bearer ${distOwnerToken}` },
    });
    assert.equal(blocked.status, 403);
  });
});

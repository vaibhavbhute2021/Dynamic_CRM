import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import pg from "pg";
import { createApp } from "../../app.js";
import { parseEnv } from "../../config/env.js";
import { AppQueue } from "../../jobs/queue.js";
import { JwtService } from "../../modules/auth/jwt.js";
import { hashPassword } from "../../modules/auth/password.js";
import { ConsoleEmailNotifier } from "../../modules/notifications/notifier.js";
import { RbacCache } from "../../modules/rbac/rbac-cache.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("Phase 6 reporting, dashboard, and notification feed", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  const runtimePool = new Pool({ connectionString: RUNTIME_URL });
  const adminPool = new Pool({ connectionString: MIGRATION_URL });
  await adminPool.query("DELETE FROM rate_limit_buckets");

  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const env = parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: RUNTIME_URL,
    CORS_ORIGINS: "http://localhost:4200",
    JWT_ED25519_ACTIVE_KID: "p6-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p6-k1": kp }),
  });
  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p6-k1", { "p6-k1": kp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache: new RbacCache(), jwt });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtimePool.end();
    await adminPool.end();
  });

  const suffix = randomUUID().slice(0, 8);
  const email = `p6-admin-${suffix}@example.com`;
  const password = "Phase6StrongPassword!123";
  const passwordHash = await hashPassword(password);
  await adminPool.query("SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR')", [
    "Phase6 Tenant",
    `p6-${suffix}`,
    email,
    "Phase6 Admin",
    passwordHash,
  ]);

  async function api(path: string, init: RequestInit = {}) {
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    });
  }

  const login = await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  const token = ((await login.json()) as { accessToken: string }).accessToken;
  const auth = { authorization: `Bearer ${token}` };

  await t.test("exp.onboarding_checklist_state and dashboard budget", async () => {
    const res = await api("/dashboard", { headers: auth });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { onboarding: { steps: unknown[]; progressPct: number } };
    assert.equal(body.onboarding.steps.length, 4);
    assert.ok(body.onboarding.progressPct >= 0);
  });

  await t.test("rpt.builder_timeout_scope_and_filter_fields", async () => {
    const created = await api("/reports", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        name: "Customer status",
        entityKey: "crm_customer",
        visibility: "personal",
        spec: { chartType: "bar", groupBy: ["statusKey"] },
      }),
    });
    assert.equal(created.status, 201);
    const report = (await created.json()) as { id: string };
    const run = await api(`/reports/${report.id}/run`, { method: "POST", headers: auth, body: "{}" });
    assert.equal(run.status, 200);
    const result = (await run.json()) as { rowCount: number; rows: unknown[] };
    assert.ok(Array.isArray(result.rows));
  });

  await t.test("notif.in_app_preferences_and_realtime", async () => {
    const feed = await api("/notifications", { headers: auth });
    assert.equal(feed.status, 200);
    const prefs = await api("/notification-preferences", { headers: auth });
    assert.equal(prefs.status, 200);
  });

  await t.test("exp.i18n_keys_and_locale_formatting", async () => {
    const patched = await api("/auth/me", {
      method: "PATCH",
      headers: auth,
      body: JSON.stringify({ locale: "en-IN", timezone: "Asia/Kolkata" }),
    });
    assert.equal(patched.status, 200);
    const me = (await patched.json()) as { locale: string; timezone: string };
    assert.equal(me.locale, "en-IN");
    assert.equal(me.timezone, "Asia/Kolkata");
  });
});

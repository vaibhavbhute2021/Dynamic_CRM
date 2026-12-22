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
import { assertSafeWebhookUrl } from "../../modules/webhooks/webhook.service.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("Phase 8 SSRF, upload, and CSV injection guards", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  await t.test("sec.ssrf_blocks_private_webhook_targets", async () => {
    await assert.rejects(() => assertSafeWebhookUrl("https://127.0.0.1/hook"));
    await assert.rejects(() => assertSafeWebhookUrl("https://169.254.169.254/latest"));
    await assert.rejects(() => assertSafeWebhookUrl("http://example.com/hook"));
  });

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
    JWT_ED25519_ACTIVE_KID: "p8-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p8-k1": kp }),
  });
  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p8-k1", { "p8-k1": kp }, 900);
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
  const email = `p8-admin-${suffix}@example.com`;
  const password = "Phase8StrongPassword!123";
  const passwordHash = await hashPassword(password);
  await adminPool.query("SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR')", [
    "Phase8 Tenant",
    `p8-${suffix}`,
    email,
    "Phase8 Admin",
    passwordHash,
  ]);

  const login = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const token = ((await login.json()) as { accessToken: string }).accessToken;

  await t.test("sec.upload_mime_and_magic_bytes", async () => {
    const customer = await fetch(`${baseUrl}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "Upload Co" }),
    });
    const customerId = ((await customer.json()) as { id: string }).id;
    const bad = await fetch(`${baseUrl}/attachments/presign`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        entityType: "crm_customer",
        entityId: customerId,
        fileName: "payload.exe",
        mimeType: "application/x-msdownload",
        sizeBytes: 12,
      }),
    });
    assert.equal(bad.status, 422);
  });

  await t.test("sec.csv_export_formula_injection_http", async () => {
    await fetch(`${baseUrl}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "=CMD|calc" }),
    });
    const exported = await fetch(`${baseUrl}/export-jobs`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ entityKey: "crm_customer", columns: ["name"] }),
    });
    assert.equal(exported.status, 200);
    const csv = await exported.text();
    assert.match(csv, /'=CMD\|calc/);
    assert.doesNotMatch(csv, /\n=CMD\|calc/);
  });
});

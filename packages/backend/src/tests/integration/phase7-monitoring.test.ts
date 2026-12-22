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

test("Phase 7 monitoring ingest, credentials, and module flag", {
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
    JWT_ED25519_ACTIVE_KID: "p7-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p7-k1": kp }),
  });
  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p7-k1", { "p7-k1": kp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache: new RbacCache(), jwt });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/api/v1`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtimePool.end();
    await adminPool.end();
  });

  const suffix = randomUUID().slice(0, 8);
  const email = `p7-admin-${suffix}@example.com`;
  const password = "Phase7StrongPassword!123";
  const passwordHash = await hashPassword(password);
  const prov = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Phase7 Tenant", `p7-${suffix}`, email, "Phase7 Admin", passwordHash],
  );
  const tenantId = prov.rows[0]!.id;

  async function api(path: string, init: RequestInit = {}) {
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    });
  }

  const login = await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  const token = ((await login.json()) as { accessToken: string }).accessToken;
  const auth = { authorization: `Bearer ${token}` };

  let nodeId = "";
  let ingestToken = "";

  await t.test("mon.ingest_credential_isolation", async () => {
    const nodeRes = await api("/nodes", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        name: "edge-1",
        kind: "server",
        checkType: "heartbeat",
        target: "edge-1.example",
        checkIntervalSeconds: 60,
      }),
    });
    assert.equal(nodeRes.status, 201);
    nodeId = ((await nodeRes.json()) as { id: string }).id;

    const credRes = await api("/ingest/credentials", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "collector", nodeId }),
    });
    assert.equal(credRes.status, 201);
    ingestToken = ((await credRes.json()) as { token: string }).token;
    assert.ok(ingestToken.startsWith("ing_"));
  });

  await t.test("mon.ingest_idempotency_probes_ssl_heartbeat_module_off", async () => {
    const first = await fetch(`${baseUrl}/ingest/heartbeats`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ingestToken}` },
      body: JSON.stringify({ nodeId, idempotencyKey: `hb-${suffix}-0001` }),
    });
    assert.equal(first.status, 202);
    const second = await fetch(`${baseUrl}/ingest/heartbeats`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ingestToken}` },
      body: JSON.stringify({ nodeId, idempotencyKey: `hb-${suffix}-0001` }),
    });
    assert.equal(second.status, 202);
    const dup = (await second.json()) as { duplicate: boolean };
    assert.equal(dup.duplicate, true);

    await adminPool.query(
      `UPDATE tenant_modules SET enabled = false WHERE tenant_id = $1 AND module_key = 'monitoring'`,
      [tenantId],
    );
    const disabled = await api("/nodes", { headers: auth });
    assert.equal(disabled.status, 404);
    const ingestOff = await fetch(`${baseUrl}/ingest/heartbeats`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ingestToken}` },
      body: JSON.stringify({ nodeId, idempotencyKey: `hb-${suffix}-0002` }),
    });
    assert.equal(ingestOff.status, 404);
  });
});

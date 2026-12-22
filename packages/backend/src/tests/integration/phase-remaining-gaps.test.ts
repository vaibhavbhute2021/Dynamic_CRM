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

test("Remaining architecture routes: tokens, views, orders, jobs, API keys", {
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
    JWT_ED25519_ACTIVE_KID: "gap-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "gap-k1": kp }),
  });
  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("gap-k1", { "gap-k1": kp }, 900);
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
  const email = `gap-admin-${suffix}@example.com`;
  const password = "GapStrongPassword!123";
  const passwordHash = await hashPassword(password);
  await adminPool.query("SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR')", [
    "Gap Tenant",
    `gap-${suffix}`,
    email,
    "Gap Admin",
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

  await t.test("auth.session_list_and_personal_token", async () => {
    const created = await api("/auth/api-tokens", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "laptop", scopes: ["customers.read"] }),
    });
    assert.equal(created.status, 201);
    const body = (await created.json()) as { id: string; rawKey: string };
    assert.ok(body.rawKey.startsWith("dcrm_"));
    const listed = await api("/auth/api-tokens", { headers: auth });
    assert.equal(listed.status, 200);
    const customers = await api("/customers", { headers: { authorization: `Bearer ${body.rawKey}` } });
    assert.equal(customers.status, 200);
    const revoked = await api(`/auth/api-tokens/${body.id}`, { method: "DELETE", headers: auth });
    assert.equal(revoked.status, 200);
  });

  await t.test("saved views patch and delete", async () => {
    const created = await api("/saved-views", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        entityKey: "site",
        name: "Open sites",
        visibility: "personal",
        filters: [],
        columns: ["title"],
      }),
    });
    assert.equal(created.status, 201);
    const id = ((await created.json()) as { id: string }).id;
    const patched = await api(`/saved-views/${id}`, {
      method: "PATCH",
      headers: auth,
      body: JSON.stringify({ name: "Renamed sites" }),
    });
    assert.equal(patched.status, 200);
    const deleted = await api(`/saved-views/${id}`, { method: "DELETE", headers: auth });
    assert.equal(deleted.status, 204);
  });

  await t.test("import job read, product patch, order lines, procurement", async () => {
    const imported = await api("/import-jobs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ entityKey: "crm_customer", dryRun: true, csvContent: "name\nGap Co" }),
    });
    assert.equal(imported.status, 201);
    const jobId = ((await imported.json()) as { id: string }).id;
    const job = await api(`/import-jobs/${jobId}`, { headers: auth });
    assert.equal(job.status, 200);

    const product = await api("/products", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        sku: `SKU-${suffix}`,
        name: "License seat",
        kind: "license",
        defaultUnitPriceMinor: 10000,
        taxRateBps: 1800,
      }),
    });
    assert.equal(product.status, 201);
    const productId = ((await product.json()) as { id: string }).id;
    const patched = await api(`/products/${productId}`, {
      method: "PATCH",
      headers: auth,
      body: JSON.stringify({ name: "License seat v2" }),
    });
    assert.equal(patched.status, 200);

    const customer = await api("/customers", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Procure Co" }),
    });
    const customerId = ((await customer.json()) as { id: string }).id;
    const quote = await api("/quotes", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        customerId,
        quoteNumber: `Q-${suffix}`,
        currencyCode: "INR",
        placeOfSupplyState: "27",
        lines: [
          {
            productId,
            description: "License seat",
            quantity: "1",
            unitPriceMinor: 10000,
            taxRateBps: 1800,
          },
        ],
      }),
    });
    assert.equal(quote.status, 201);
    const quoteId = ((await quote.json()) as { id: string }).id;
    const converted = await api(`/quotes/${quoteId}/convert`, { method: "POST", headers: auth, body: "{}" });
    assert.equal(converted.status, 201);
    const convertedBody = (await converted.json()) as { id: string; orderId: string };
    const orderId = convertedBody.orderId ?? convertedBody.id;
    const lines = await api(`/orders/${orderId}/lines`, { headers: auth });
    assert.equal(lines.status, 200);
    const procurement = await api("/procurement", { headers: auth });
    assert.equal(procurement.status, 200);
  });

  await t.test("openapi lists architecture paths", async () => {
    const oapi = await fetch(`http://127.0.0.1:${port}/api/v1/openapi.json`);
    assert.equal(oapi.status, 200);
    const body = (await oapi.json()) as { paths: Record<string, unknown> };
    assert.ok(body.paths["/api/v1/auth/api-tokens"]);
    assert.ok(body.paths["/api/v1/procurement"]);
    assert.ok(body.paths["/api/v1/orders/{id}/lines"]);
  });
});

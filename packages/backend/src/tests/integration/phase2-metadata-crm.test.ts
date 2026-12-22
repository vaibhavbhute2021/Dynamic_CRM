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

test("Phase 2 Metadata, Dynamic Engine, /records/:entity, CRM, Search, and Import/Export integration suite", {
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
    JWT_ED25519_ACTIVE_KID: "p2-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p2-k1": kp }),
  });

  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p2-k1", { "p2-k1": kp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache: new RbacCache(), jwt });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const suffix = randomUUID().slice(0, 8);
  const slugA = `p2-a-${suffix}`;
  const emailA = `owner-p2-a-${suffix}@example.com`;
  const emailB = `owner-p2-b-${suffix}@example.com`;
  const password = "StrongTestPassword!123";
  const passwordHash = await hashPassword(password);

  await adminPool.query(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR')",
    ["Phase2 Tenant A", slugA, emailA, "Owner A", passwordHash],
  );
  await adminPool.query(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR')",
    ["Phase2 Tenant B", `p2-b-${suffix}`, emailB, "Owner B", passwordHash],
  );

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

  const loginA = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: emailA, password }),
  });
  const tokenA = ((await loginA.json()) as { accessToken: string }).accessToken;

  const loginB = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: emailB, password }),
  });
  const tokenB = ((await loginB.json()) as { accessToken: string }).accessToken;

  await t.test("AC-10, AC-11, AC-12 custom field round trip, TYPE_IMMUTABLE, and tenant layout isolation", async () => {
    const cfRes = await api("/custom-fields", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        targetEntity: "crm_customer",
        key: "plan",
        label: "Subscription Plan",
        dataType: "enum",
        required: true,
        isFilterable: true,
        enumOptions: [
          { value: "gold", label: "Gold" },
          { value: "silver", label: "Silver" },
        ],
        layout: { section: "Billing Tier", width: "full" },
      }),
    });
    assert.equal(cfRes.status, 201);
    const cf = (await cfRes.json()) as { id: string };

    // AC-11: changing dataType returns 409 TYPE_IMMUTABLE
    const immRes = await api(`/custom-fields/${cf.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ dataType: "text" }),
    });
    assert.equal(immRes.status, 409);
    const immBody = (await immRes.json()) as { error: { code: string } };
    assert.equal(immBody.error.code, "TYPE_IMMUTABLE");

    // AC-12: Tenant B does not see Tenant A's custom field definition
    const bFields = await api("/custom-fields?targetEntity=crm_customer", {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    assert.equal(((await bFields.json()) as { data: unknown[] }).data.length, 0);

    // AC-10: create without required `plan` fails 422 with customAttributes.plan
    const badCust = await api("/customers", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ name: "Missing Plan Co" }),
    });
    assert.equal(badCust.status, 422);
    const badBody = (await badCust.json()) as { error: { details: Array<{ path: string }> } };
    assert.equal(badBody.error.details[0]?.path, "customAttributes.plan");

    const goodCust = await api("/customers", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: "Gold Customer",
        customAttributes: { plan: "gold" },
      }),
    });
    assert.equal(goodCust.status, 201);

    const queryRes = await api("/customers/query", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        filters: [{ field: "customAttributes.plan", op: "eq", value: "gold" }],
      }),
    });
    assert.equal(queryRes.status, 200);
    const queried = (await queryRes.json()) as { data: Array<{ name: string }> };
    assert.equal(queried.data.length, 1);
    assert.equal(queried.data[0]?.name, "Gold Customer");
  });

  await t.test("AC-26 generic /records/:entity and 20-field filterable cap", async () => {
    const entRes = await api("/custom-entities", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        key: "site",
        label: "Site",
        pluralLabel: "Sites",
      }),
    });
    assert.equal(entRes.status, 201);
    const ent = (await entRes.json()) as { id: string };

    for (let i = 1; i <= 20; i++) {
      const fRes = await api("/custom-fields", {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          targetEntity: "custom_record",
          customEntityId: ent.id,
          key: `f_${i}`,
          label: `Field ${i}`,
          dataType: "text",
          isFilterable: true,
        }),
      });
      assert.equal(fRes.status, 201);
    }

    // 21st filterable field rejected 422
    const f21 = await api("/custom-fields", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        targetEntity: "custom_record",
        customEntityId: ent.id,
        key: "f_21",
        label: "Field 21",
        dataType: "text",
        isFilterable: true,
      }),
    });
    assert.equal(f21.status, 422);

    const recRes = await api("/records/site", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        title: "Mumbai DC-1",
        customAttributes: { f_1: "ap-south" },
      }),
    });
    assert.equal(recRes.status, 201);

    const listRes = await api("/records/site/query", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        filters: [{ field: "customAttributes.f_1", op: "eq", value: "ap-south" }],
      }),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { data: Array<{ title: string }> };
    assert.equal(listBody.data.length, 1);
    assert.equal(listBody.data[0]?.title, "Mumbai DC-1");
  });

  await t.test("AC-27 CSV dry-run import, commit, and formula-injection-safe export", async () => {
    const csv = "name,customAttributes.plan\n=EvilCo,gold\nMissingPlan,\nValidCo,silver";
    const dryRes = await api("/import-jobs", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ entityKey: "crm_customer", dryRun: true, csvContent: csv }),
    });
    assert.equal(dryRes.status, 201);
    const dry = (await dryRes.json()) as { succeededRows: number; failedRows: number };
    assert.equal(dry.succeededRows, 2);
    assert.equal(dry.failedRows, 1);

    const commitRes = await api("/import-jobs", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ entityKey: "crm_customer", dryRun: false, csvContent: "name,customAttributes.plan\n=FormulaCorp,gold" }),
    });
    assert.equal(commitRes.status, 201);

    const exportRes = await api("/export-jobs", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ entityKey: "crm_customer", columns: ["name", "customAttributes.plan"] }),
    });
    assert.equal(exportRes.status, 200);
    const exportedCsv = await exportRes.text();
    assert.match(exportedCsv, /'=FormulaCorp,gold/);
  });

  await t.test("CRM leads, web-to-lead, transactional conversion, activities, and global search", async () => {
    const w2l = await api(`/public/web-to-lead/${slugA}`, {
      method: "POST",
      body: JSON.stringify({
        fullName: "Priya Sharma",
        companyName: "Sharma Logistics",
        email: `priya-${suffix}@example.com`,
      }),
    });
    assert.equal(w2l.status, 201);
    const { leadId } = (await w2l.json()) as { leadId: string };

    const conv = await api(`/leads/${leadId}/convert`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ createOpportunity: true, amountMinor: 500000 }),
    });
    assert.equal(conv.status, 200);
    const convBody = (await conv.json()) as { customerId: string; contactId: string; opportunityId: string };
    assert.ok(convBody.customerId);
    assert.ok(convBody.contactId);
    assert.ok(convBody.opportunityId);

    const act = await api("/activities", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        entityType: "crm_customer",
        entityId: convBody.customerId,
        customerId: convBody.customerId,
        kind: "call",
        subject: "Kickoff call",
      }),
    });
    assert.equal(act.status, 201);

    const searchRes = await api("/search?q=Sharma", {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assert.equal(searchRes.status, 200);
    const searchBody = (await searchRes.json()) as { data: Array<{ row: { name: string } }> };
    assert.equal(searchBody.data.length, 1);
    assert.equal(searchBody.data[0]?.row.name, "Sharma Logistics");
  });
});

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

test("Phase 3 Orders, GST Billing, and Inventory integration suite", {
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
    JWT_ED25519_ACTIVE_KID: "p3-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p3-k1": kp }),
  });

  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p3-k1", { "p3-k1": kp }, 900);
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
  const email = `p3-admin-${suffix}@example.com`;
  const password = "Phase3StrongPassword!123";
  const passwordHash = await hashPassword(password);

  const provRes = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Phase3 Tenant", `p3-${suffix}`, email, "Phase3 Admin", passwordHash],
  );
  const tenantId = provRes.rows[0]!.id;
  await adminPool.query(
    `UPDATE tenants SET state_code = '27', allow_negative_stock = false WHERE id = $1`,
    [tenantId],
  );

  const userRes = await adminPool.query<{ id: string }>(
    `SELECT id FROM users WHERE tenant_id = $1 AND email = $2`,
    [tenantId, email],
  );
  const userId = userRes.rows[0]!.id;

  const roleRes = await adminPool.query<{ id: string }>(
    `SELECT role_id AS id FROM user_roles WHERE tenant_id = $1 AND user_id = $2 LIMIT 1`,
    [tenantId, userId],
  );
  const roleId = roleRes.rows[0]!.id;

  const customerId = randomUUID();
  await adminPool.query(
    `INSERT INTO field_permissions (tenant_id, role_id, entity_key, field_key, access)
     VALUES ($1, $2, 'crm_invoices', 'internal_cost_notes', 'hidden')`,
    [tenantId, roleId],
  );
  await adminPool.query(
    `INSERT INTO crm_customers (id, tenant_id, name, status_key, account_owner_user_id)
     VALUES ($1, $2, 'Acme Buyer', 'active', $3)`,
    [customerId, tenantId, userId],
  );

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginRes.status, 200);
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const authHeaders = {
    "content-type": "application/json",
    authorization: `Bearer ${accessToken}`,
  };

  let productId = "";
  let warehouseId = "";
  let locationA = "";
  let locationB = "";
  let quoteId = "";
  let orderId = "";
  let secondOrderId = "";
  let invoiceId = "";

  await t.test("inv.po_receipt_and_weighted_avg_cost + inv.low_stock_opens_and_resolves_incident", async () => {
    const prodRes = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sku: `SKU-${suffix}`,
        name: "Industrial Sensor",
        hsnSacCode: "9031",
        kind: "hardware",
        taxRateBps: 1800,
        trackInventory: true,
        defaultUnitPriceMinor: 100000,
      }),
    });
    assert.equal(prodRes.status, 201);
    productId = ((await prodRes.json()) as { id: string }).id;

    const whRes = await fetch(`${baseUrl}/warehouses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ code: "WH-1", name: "Main Warehouse", stateCode: "27" }),
    });
    assert.equal(whRes.status, 201);
    warehouseId = ((await whRes.json()) as { id: string }).id;

    const locARes = await fetch(`${baseUrl}/warehouses/${warehouseId}/locations`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ code: "BIN-A", name: "Bin A" }),
    });
    assert.equal(locARes.status, 201);
    locationA = ((await locARes.json()) as { id: string }).id;

    const locBRes = await fetch(`${baseUrl}/warehouses/${warehouseId}/locations`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ code: "BIN-B", name: "Bin B" }),
    });
    assert.equal(locBRes.status, 201);
    locationB = ((await locBRes.json()) as { id: string }).id;

    // Set reorder rule at 5.0000 -> opens low_stock incident when stock is 0
    const rrRes = await fetch(`${baseUrl}/reorder-rules`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        productId,
        warehouseId,
        reorderPoint: "5.0000",
        reorderQty: "10.0000",
      }),
    });
    assert.equal(rrRes.status, 200);

    const openInc = await adminPool.query(
      `SELECT status FROM alert_incidents WHERE tenant_id = $1 AND product_id = $2 AND source = 'low_stock'`,
      [tenantId, productId],
    );
    assert.equal(openInc.rows[0]?.status, "open");

    const supRes = await fetch(`${baseUrl}/suppliers`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Parts Supplier", stateCode: "27" }),
    });
    assert.equal(supRes.status, 201);
    const supplierId = ((await supRes.json()) as { id: string }).id;

    // PO 1: 4 units @ 10000 minor; PO 2: 6 units @ 20000 minor -> weighted avg = (4*10000 + 6*20000)/10 = 16000
    const poRes = await fetch(`${baseUrl}/purchase-orders`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        supplierId,
        warehouseId,
        poNumber: `PO-${suffix}`,
        lines: [{ productId, qtyOrdered: "10.0000", unitCostMinor: 10000 }],
      }),
    });
    assert.equal(poRes.status, 201);
    const po = (await poRes.json()) as { id: string; lines: Array<{ id: string }> };

    const gr1 = await fetch(`${baseUrl}/goods-receipts`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        purchaseOrderId: po.id,
        receiptNumber: `GR-1-${suffix}`,
        lines: [{ purchaseOrderLineId: po.lines[0]!.id, locationId: locationA, qtyReceived: "4.0000", unitCostMinor: 10000 }],
      }),
    });
    assert.equal(gr1.status, 201);

    // Still <= 5 -> incident stays open
    const stillOpen = await adminPool.query(
      `SELECT status FROM alert_incidents WHERE tenant_id = $1 AND product_id = $2 AND source = 'low_stock'`,
      [tenantId, productId],
    );
    assert.equal(stillOpen.rows[0]?.status, "open");

    const gr2 = await fetch(`${baseUrl}/goods-receipts`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        purchaseOrderId: po.id,
        receiptNumber: `GR-2-${suffix}`,
        lines: [{ purchaseOrderLineId: po.lines[0]!.id, locationId: locationA, qtyReceived: "6.0000", unitCostMinor: 20000 }],
      }),
    });
    assert.equal(gr2.status, 201);

    // Total on hand is 10 > 5 -> low_stock incident auto-resolved & weighted avg cost = 16000
    const resolvedInc = await adminPool.query(
      `SELECT status FROM alert_incidents WHERE tenant_id = $1 AND product_id = $2 AND source = 'low_stock'`,
      [tenantId, productId],
    );
    assert.equal(resolvedInc.rows[0]?.status, "resolved");

    const prodCheck = await adminPool.query(`SELECT avg_cost_minor::text FROM products WHERE id = $1`, [productId]);
    assert.equal(prodCheck.rows[0]?.avg_cost_minor, "16000");
  });

  await t.test("ord.quote_to_order_conversion & ord.invoice_payment_and_pdf_filter", async () => {
    const qRes = await fetch(`${baseUrl}/quotes`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        customerId,
        quoteNumber: `QT-${suffix}`,
        placeOfSupplyState: "27",
        lines: [{ productId, description: "Industrial Sensor", quantity: "2.0000", unitPriceMinor: 100000, taxRateBps: 1800 }],
      }),
    });
    assert.equal(qRes.status, 201);
    const quote = (await qRes.json()) as { id: string; grandTotalMinor: number };
    quoteId = quote.id;
    assert.equal(quote.grandTotalMinor, 236000);

    const convRes = await fetch(`${baseUrl}/quotes/${quoteId}/convert`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ orderNumber: `SO-1-${suffix}` }),
    });
    assert.equal(convRes.status, 201);
    orderId = ((await convRes.json()) as { id: string }).id;

    const invRes = await fetch(`${baseUrl}/invoices`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ orderId, invoiceNumber: `INV-${suffix}`, issueImmediately: true }),
    });
    assert.equal(invRes.status, 201);
    invoiceId = ((await invRes.json()) as { id: string }).id;

    // Set internal_cost_notes directly to verify filterFields strips hidden field on PDF payload
    await adminPool.query(
      `UPDATE crm_invoices SET custom_attributes = '{"internal_cost_notes":"secret-margin"}'::jsonb WHERE id = $1`,
      [invoiceId],
    );

    const payRes = await fetch(`${baseUrl}/invoices/${invoiceId}/payments`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ amountMinor: 236000, method: "bank_transfer", reference: "UTR123" }),
    });
    assert.equal(payRes.status, 201);
    const payBody = (await payRes.json()) as { invoiceStatus: string };
    assert.equal(payBody.invoiceStatus, "paid");

    const financeEmail = `p3-finance-${suffix}@example.com`;
    const financeHash = await hashPassword("Phase3FinancePassword!123");
    const financeRole = await adminPool.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, key, name, is_system, is_owner)
       VALUES ($1, 'finance_reader', 'Finance Reader', false, false) RETURNING id`,
      [tenantId],
    );
    const financeRoleId = financeRole.rows[0]!.id;
    await adminPool.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_key, scope)
       VALUES ($1, $2, 'invoices.read', 'all')`,
      [tenantId, financeRoleId],
    );
    await adminPool.query(
      `INSERT INTO field_permissions (tenant_id, role_id, entity_key, field_key, access)
       VALUES ($1, $2, 'crm_invoices', 'internal_cost_notes', 'hidden')`,
      [tenantId, financeRoleId],
    );
    const financeUser = await adminPool.query<{ id: string }>(
      `INSERT INTO users (tenant_id, email, full_name, password_hash, role, status, timezone, email_verified_at)
       VALUES ($1, $2, 'Finance Reader', $3, 'account_manager', 'active', 'Asia/Kolkata', now()) RETURNING id`,
      [tenantId, financeEmail, financeHash],
    );
    await adminPool.query(
      `INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [tenantId, financeUser.rows[0]!.id, financeRoleId],
    );
    const financeLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: financeEmail, password: "Phase3FinancePassword!123" }),
    });
    assert.equal(financeLogin.status, 200);
    const financeToken = ((await financeLogin.json()) as { accessToken: string }).accessToken;

    const pdfRes = await fetch(`${baseUrl}/invoices/${invoiceId}/pdf`, {
      headers: { authorization: `Bearer ${financeToken}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get("content-type") ?? "", /pdf/);
    const pdfText = await pdfRes.text();
    assert.equal(pdfText.includes("secret-margin"), false);
    assert.equal(pdfText.includes("internal_cost_notes"), false);
  });

  await t.test("inv.concurrent_reservation_no_oversell", async () => {
    // Adjust stock in BIN-A down from 10 to 1.0000 so two concurrent 1.0000 reservations race for the last unit
    const adjRes = await fetch(`${baseUrl}/stock-adjustments`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        productId,
        locationId: locationA,
        qtyDelta: "-9.0000",
        reasonNote: "Set up 1 unit concurrency test",
      }),
    });
    assert.equal(adjRes.status, 201);

    // Create a second order of qty 1.0000 via quote convert (first order is qty 2, let's create two 1-unit orders)
    const q1 = await fetch(`${baseUrl}/quotes`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        customerId,
        quoteNumber: `QT-C1-${suffix}`,
        placeOfSupplyState: "27",
        lines: [{ productId, description: "Sensor", quantity: "1.0000", unitPriceMinor: 100000, taxRateBps: 1800 }],
      }),
    });
    const q1Json = (await q1.json()) as { id: string };
    const o1 = await fetch(`${baseUrl}/quotes/${q1Json.id}/convert`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ orderNumber: `SO-C1-${suffix}` }),
    });
    const o1Id = ((await o1.json()) as { id: string }).id;

    const q2 = await fetch(`${baseUrl}/quotes`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        customerId,
        quoteNumber: `QT-C2-${suffix}`,
        placeOfSupplyState: "27",
        lines: [{ productId, description: "Sensor", quantity: "1.0000", unitPriceMinor: 100000, taxRateBps: 1800 }],
      }),
    });
    const q2Json = (await q2.json()) as { id: string };
    const o2 = await fetch(`${baseUrl}/quotes/${q2Json.id}/convert`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ orderNumber: `SO-C2-${suffix}` }),
    });
    secondOrderId = ((await o2.json()) as { id: string }).id;

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/orders/${o1Id}/reserve`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ defaultLocationId: locationA }),
      }),
      fetch(`${baseUrl}/orders/${secondOrderId}/reserve`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ defaultLocationId: locationA }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const winnerOrderId = r1.status === 200 ? o1Id : secondOrderId;
    const fulfilRes = await fetch(`${baseUrl}/orders/${winnerOrderId}/fulfil`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(fulfilRes.status, 200);
  });

  await t.test("inv.ledger_append_only_no_update", async () => {
    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      await assert.rejects(
        () => client.query(`UPDATE stock_movements SET qty_delta = 999 WHERE tenant_id = $1`, [tenantId]),
        /permission denied/i,
      );
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      await assert.rejects(
        () => client.query(`DELETE FROM stock_movements WHERE tenant_id = $1`, [tenantId]),
        /permission denied/i,
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  await t.test("inv.nightly_reconciliation_parity", async () => {
    // Also test a transfer across BIN-A -> BIN-B after adding 2 units
    await fetch(`${baseUrl}/stock-adjustments`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ productId, locationId: locationA, qtyDelta: "2.0000", reasonNote: "Replenish" }),
    });
    const trRes = await fetch(`${baseUrl}/stock-transfers`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ productId, fromLocationId: locationA, toLocationId: locationB, qty: "1.0000" }),
    });
    assert.equal(trRes.status, 201);

    const recRes = await fetch(`${baseUrl}/inventory/reconcile`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(recRes.status, 200);
    const rec = (await recRes.json()) as { balanced: boolean; mismatches: unknown[] };
    assert.equal(rec.balanced, true);
    assert.equal(rec.mismatches.length, 0);
  });

});

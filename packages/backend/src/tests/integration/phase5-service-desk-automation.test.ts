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
import { ConsoleEmailNotifier } from "../../modules/notifications/notifier.js";
import { RbacCache } from "../../modules/rbac/rbac-cache.js";
import { ServiceDeskService } from "../../modules/service-desk/service-desk.service.js";
import { WebhookService } from "../../modules/webhooks/webhook.service.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("Phase 5 Service Desk, SLA Scanner, Workflow Loop Guard, Webhooks & API Keys integration suite", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  const runtimePool = new Pool({ connectionString: RUNTIME_URL });
  const adminPool = new Pool({ connectionString: MIGRATION_URL });
  await adminPool.query("DELETE FROM rate_limit_buckets");

  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const mfaKey = "dev-only-mfa-encryption-key-do-not-use-in-prod-32bytes";

  let posterShouldFail = true;
  const capturedWebhooks: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const webhookPoster = async (url: string, body: string, headers: Record<string, string>) => {
    capturedWebhooks.push({ url, body, headers });
    return { status: posterShouldFail ? 500 : 200 };
  };

  const env = parseEnv({
    NODE_ENV: "test",
    DATABASE_URL: RUNTIME_URL,
    CORS_ORIGINS: "http://localhost:4200",
    JWT_ED25519_ACTIVE_KID: "p5-k1",
    JWT_ED25519_KEYS: JSON.stringify({ "p5-k1": kp }),
  });

  const notifier = new ConsoleEmailNotifier(runtimePool);
  const queue = new AppQueue(RUNTIME_URL!, notifier);
  const jwt = new JwtService("p5-k1", { "p5-k1": kp }, 900);
  const app = createApp({ env, pool: runtimePool, notifier, queue, rbacCache: new RbacCache(), jwt, webhookPoster });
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
  const email = `p5-owner-${suffix}@example.com`;
  const password = "Phase5StrongPassword!123";
  const passwordHash = await hashPassword(password);

  const provRes = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'UTC', 'INR') AS id",
    ["Phase5 Tenant", `p5-${suffix}`, email, "Phase5 Owner", passwordHash],
  );
  const tenantId = provRes.rows[0]!.id;
  const customerId = randomUUID();
  await adminPool.query(
    `INSERT INTO crm_customers (id, tenant_id, name, status_key) VALUES ($1, $2, 'Helpdesk Client', 'active')`,
    [customerId, tenantId],
  );

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const authHeaders = { "content-type": "application/json", authorization: `Bearer ${accessToken}` };

  await t.test("sd.sla_clock_walk_and_concurrent_breach (AC-05, AC-06)", async () => {
    const slaRes = await fetch(`${baseUrl}/sla-contracts`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Default 24x7 SLA",
        customerId,
        clockMode: "24x7",
        timezone: "UTC",
        businessHours: {
          mon: [["09:00", "17:00"]],
          tue: [["09:00", "17:00"]],
          wed: [["09:00", "17:00"]],
          thu: [["09:00", "17:00"]],
          fri: [["09:00", "17:00"]],
          sat: [],
          sun: [],
        },
        targets: {
          urgent: { response_minutes: 15, resolution_minutes: 60 },
          high: { response_minutes: 30, resolution_minutes: 120 },
          normal: { response_minutes: 30, resolution_minutes: 120 },
          low: { response_minutes: 60, resolution_minutes: 240 },
        },
        isDefault: true,
      }),
    });
    assert.equal(slaRes.status, 201);

    const tkRes = await fetch(`${baseUrl}/tickets`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ customerId, title: "Router offline", priority: "normal" }),
    });
    assert.equal(tkRes.status, 201);
    const ticket = (await tkRes.json()) as { id: string };

    // Pause -> resume SLA
    const pauseRes = await fetch(`${baseUrl}/tickets/${ticket.id}/status`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ statusKey: "waiting_on_customer" }),
    });
    assert.equal(pauseRes.status, 200);
    const resumeRes = await fetch(`${baseUrl}/tickets/${ticket.id}/status`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ statusKey: "in_progress" }),
    });
    assert.equal(resumeRes.status, 200);

    // Backdate response_due_at so concurrent scanners race to claim the breach
    await adminPool.query(
      `UPDATE crm_tickets SET response_due_at = now() - interval '5 minutes' WHERE id = $1`,
      [ticket.id],
    );

    const scanner = new ServiceDeskService(runtimePool);
    const [b1, b2] = await Promise.all([scanner.runSlaBreachScanner(50), scanner.runSlaBreachScanner(50)]);
    const claimedForTicket = [...b1, ...b2].filter((r) => r.ticket_id === ticket.id);
    assert.equal(claimedForTicket.length, 1);
  });

  await t.test("auto.workflow_trigger_and_loop_guard (AC-28) & auto.approval_pause_and_resume", async () => {
    // Recursive rule: ticket.created -> emit ticket.updated; ticket.updated -> emit ticket.updated (hits loop guard at depth 3)
    const r1 = await fetch(`${baseUrl}/workflows`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Loop Starter",
        triggerEvent: "ticket.created",
        actions: [{ type: "emit_event", value: "ticket.updated" }],
      }),
    });
    assert.equal(r1.status, 201);

    const r2 = await fetch(`${baseUrl}/workflows`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Self Loop",
        triggerEvent: "ticket.updated",
        actions: [{ type: "emit_event", value: "ticket.updated" }],
      }),
    });
    assert.equal(r2.status, 201);

    const rApp = await fetch(`${baseUrl}/workflows`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Approval Gate",
        triggerEvent: "ticket.created",
        condition: { priority: "urgent" },
        actions: [{ type: "require_approval" }],
      }),
    });
    assert.equal(rApp.status, 201);

    const tkRes = await fetch(`${baseUrl}/tickets`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ customerId, title: "Core switch down", priority: "urgent" }),
    });
    assert.equal(tkRes.status, 201);

    const runsRes = await fetch(`${baseUrl}/workflows/runs`, { headers: authHeaders });
    const runs = ((await runsRes.json()) as { items: Array<{ status: string; depth: number }> }).items;
    assert.ok(runs.some((r) => r.status === "skipped_loop" && r.depth >= 3));
    assert.ok(runs.some((r) => r.status === "awaiting_approval"));

    const appRows = await adminPool.query<{ id: string }>(
      `SELECT id FROM workflow_approvals WHERE tenant_id = $1 AND status = 'pending' LIMIT 1`,
      [tenantId],
    );
    const decideRes = await fetch(`${baseUrl}/approvals/${appRows.rows[0]!.id}/decide`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ decision: "approved", note: "Approved by owner" }),
    });
    assert.equal(decideRes.status, 200);
  });

  await t.test("whk.hmac_ssrf_block_retry_replay (AC-29)", async () => {
    // SSRF targets must be rejected 422
    for (const badUrl of ["http://127.0.0.1/hook", "https://169.254.169.254/latest", "https://10.0.0.5/hook"]) {
      const bad = await fetch(`${baseUrl}/webhooks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "Bad", url: badUrl, events: ["ticket.created"] }),
      });
      assert.equal(bad.status, 422);
    }

    const epRes = await fetch(`${baseUrl}/webhooks`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Good", url: "https://example.com/webhook", events: ["ticket.created"] }),
    });
    assert.equal(epRes.status, 201);
    const { signingSecret } = (await epRes.json()) as { signingSecret: string };

    const whSvc = new WebhookService(runtimePool, mfaKey, webhookPoster);
    const dispatches = await whSvc.dispatchEvent(tenantId, "ticket.created", { ticketId: "t1" });
    assert.equal(dispatches[0]?.status, "failed");

    // Verify HMAC signature on captured request
    const cap = capturedWebhooks[0]!;
    const sigHeader = cap.headers["x-webhook-signature"] ?? "";
    const parts = Object.fromEntries(sigHeader.split(",").map((kv) => kv.split("=")));
    const expected = createHmac("sha256", signingSecret).update(`${parts["t"]}.${cap.body}`).digest("hex");
    assert.equal(parts["v1"], expected);

    // Replay after endpoint recovers -> delivered
    posterShouldFail = false;
    const replayRes = await fetch(`${baseUrl}/webhooks/deliveries/${dispatches[0]!.deliveryId}/replay`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(replayRes.status, 200);
    assert.equal(((await replayRes.json()) as { status: string }).status, "delivered");
  });

  await t.test("api_keys, notification preferences, and openapi.json", async () => {
    const keyRes = await fetch(`${baseUrl}/api-keys`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "CI Integration", scopes: ["tickets.read"] }),
    });
    assert.equal(keyRes.status, 201);
    const keyJson = (await keyRes.json()) as { id: string; rawKey: string };
    assert.ok(keyJson.rawKey.startsWith("dcrm_"));

    const prefRes = await fetch(`${baseUrl}/notifications/preferences`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ eventType: "ticket.breached", emailEnabled: true, inAppEnabled: false }),
    });
    assert.equal(prefRes.status, 200);

    const oapi = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(oapi.status, 200);
    assert.equal(((await oapi.json()) as { openapi: string }).openapi, "3.1.0");
  });
});

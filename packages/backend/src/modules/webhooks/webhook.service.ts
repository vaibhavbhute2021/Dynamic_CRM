import { createHmac } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type { Pool } from "pg";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { decryptMfaSecret, encryptMfaSecret, generateOpaqueToken } from "../auth/totp.js";

function isPrivateOrLoopbackIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, "");
  if (net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = normalized.toLowerCase();
  return lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd");
}

/**
 * SSRF guard for outbound webhook URLs: requires HTTPS and rejects loopback/private/link-local targets.
 */
export async function assertSafeWebhookUrl(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid webhook URL");
  }
  if (parsed.protocol !== "https:") {
    throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Webhook URL must use https");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Private or local hostname");
  }
  if (net.isIP(host)) {
    if (isPrivateOrLoopbackIp(host)) {
      throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Private or loopback IP");
    }
    return;
  }
  try {
    const addrs = await dns.lookup(host, { all: true });
    for (const addr of addrs) {
      if (isPrivateOrLoopbackIp(addr.address)) {
        throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Host resolves to private/loopback IP");
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Unable to resolve webhook host");
  }
}

export type WebhookHttpPoster = (
  url: string,
  body: string,
  headers: Record<string, string>,
) => Promise<{ status: number }>;

export class WebhookService {
  constructor(
    private readonly pool: Pool,
    private readonly mfaKey: string,
    private readonly poster: WebhookHttpPoster = async (url, body, headers) => {
      const res = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(5000) });
      return { status: res.status };
    },
  ) {}

  async createEndpoint(input: { name: string; url: string; events: string[] }) {
    const ctx = requireContext();
    await assertSafeWebhookUrl(input.url);
    const rawSecret = `whsec_${generateOpaqueToken(24)}`;
    const encrypted = encryptMfaSecret(rawSecret, this.mfaKey);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO webhook_endpoints (tenant_id, name, url, events, secret_encrypted)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, url, events, active, created_at`,
        [ctx.tenantId, input.name, input.url, input.events, encrypted],
      );
      return { ...res.rows[0], signingSecret: rawSecret };
    });
  }

  async listEndpoints() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, url, events, active, created_at
         FROM webhook_endpoints WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async dispatchEvent(tenantId: string, eventType: string, payload: Record<string, unknown>) {
    return withTenant(this.pool, tenantId, async (client) => {
      const epRes = await client.query<{
        id: string;
        url: string;
        secret_encrypted: string;
      }>(
        `SELECT id, url, secret_encrypted
         FROM webhook_endpoints
         WHERE tenant_id = $1 AND active = true AND $2 = ANY(events)`,
        [tenantId, eventType],
      );

      const results = [];
      for (const ep of epRes.rows) {
        const delRes = await client.query<{ id: string }>(
          `INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event_type, payload, status)
           VALUES ($1, $2, $3, $4::jsonb, 'pending')
           RETURNING id`,
          [tenantId, ep.id, eventType, JSON.stringify(payload)],
        );
        const deliveryId = delRes.rows[0]!.id;
        results.push(await this.executeDelivery(client, tenantId, deliveryId, ep.url, ep.secret_encrypted, eventType, payload));
      }
      return results;
    });
  }

  async replayDelivery(deliveryId: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query<{
        id: string;
        event_type: string;
        payload: Record<string, unknown>;
        url: string;
        secret_encrypted: string;
      }>(
        `SELECT d.id, d.event_type, d.payload, e.url, e.secret_encrypted
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.tenant_id = d.tenant_id
         WHERE d.tenant_id = $1 AND d.id = $2`,
        [ctx.tenantId, deliveryId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError(404, "NOT_FOUND", "Webhook delivery not found");
      }
      return this.executeDelivery(
        client,
        ctx.tenantId,
        row.id,
        row.url,
        row.secret_encrypted,
        row.event_type,
        row.payload,
      );
    });
  }

  private async executeDelivery(
    client: import("pg").PoolClient,
    tenantId: string,
    deliveryId: string,
    url: string,
    secretEncrypted: string,
    eventType: string,
    payload: Record<string, unknown>,
  ) {
    try {
      await assertSafeWebhookUrl(url);
    } catch (err) {
      await client.query(
        `UPDATE webhook_deliveries
         SET status = 'blocked_ssrf', attempt_count = attempt_count + 1, last_error = $3
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, deliveryId, err instanceof Error ? err.message : "SSRF_BLOCKED"],
      );
      return { deliveryId, status: "blocked_ssrf" };
    }

    const secret = decryptMfaSecret(secretEncrypted, this.mfaKey);
    const body = JSON.stringify({ eventType, payload });
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

    try {
      const res = await this.poster(url, body, {
        "content-type": "application/json",
        "x-webhook-signature": `t=${ts},v1=${sig}`,
      });
      if (res.status >= 200 && res.status < 300) {
        await client.query(
          `UPDATE webhook_deliveries
           SET status = 'delivered', attempt_count = attempt_count + 1, response_status = $3, delivered_at = now()
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, deliveryId, res.status],
        );
        return { deliveryId, status: "delivered", responseStatus: res.status };
      }
      await client.query(
        `UPDATE webhook_deliveries
         SET status = 'failed', attempt_count = attempt_count + 1, response_status = $3,
             last_error = $4, next_retry_at = now() + interval '5 minutes'
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, deliveryId, res.status, `HTTP ${res.status}`],
      );
      return { deliveryId, status: "failed", responseStatus: res.status };
    } catch (err) {
      await client.query(
        `UPDATE webhook_deliveries
         SET status = 'failed', attempt_count = attempt_count + 1,
             last_error = $3, next_retry_at = now() + interval '5 minutes'
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, deliveryId, err instanceof Error ? err.message : "Network error"],
      );
      return { deliveryId, status: "failed" };
    }
  }
}

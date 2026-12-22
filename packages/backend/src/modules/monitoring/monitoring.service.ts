import dns from "node:dns/promises";
import net from "node:net";
import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { generateOpaqueToken, sha256Hex } from "../auth/totp.js";
import { filterFields } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";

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

async function assertSafeProbeTarget(raw: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new AppError(422, "VALIDATION_ERROR", "Invalid probe target");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AppError(422, "VALIDATION_ERROR", "Probe target must use http or https");
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Private or local hostname");
  }
  if (net.isIP(host) && isPrivateOrLoopbackIp(host)) {
    throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Private or loopback IP");
  }
  if (!net.isIP(host)) {
    const addrs = await dns.lookup(host, { all: true });
    for (const addr of addrs) {
      if (isPrivateOrLoopbackIp(addr.address)) {
        throw new AppError(422, "VALIDATION_ERROR", "SSRF_BLOCKED: Host resolves to private/loopback IP");
      }
    }
  }
  return parsed;
}

export class MonitoringService {
  constructor(private readonly pool: Pool) {}

  async listNodes(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "monitored_node", "n", "nodes.read", 2);
      const { rows } = await client.query(
        `SELECT n.id, n.customer_id, n.name, n.kind, n.check_type, n.target, n.check_interval_seconds,
                n.status, n.last_seen_at, n.ssl_expires_at, n.metadata, n.custom_attributes
         FROM monitored_nodes AS n
         WHERE n.tenant_id = $1 AND n.deleted_at IS NULL AND ${scope.sql}
         ORDER BY n.name ASC`,
        [ctx.tenantId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "monitored_node", {
          id: r.id,
          customerId: r.customer_id,
          name: r.name,
          kind: r.kind,
          checkType: r.check_type,
          target: r.target,
          checkIntervalSeconds: r.check_interval_seconds,
          status: r.status,
          lastSeenAt: r.last_seen_at,
          sslExpiresAt: r.ssl_expires_at,
          metadata: r.metadata,
          customAttributes: r.custom_attributes,
        }),
      );
    });
  }

  async createNode(
    ctx: RequestContext,
    input: {
      customerId?: string | null | undefined;
      name: string;
      kind: string;
      checkType: string;
      target: string;
      checkIntervalSeconds: number;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO monitored_nodes (
           tenant_id, customer_id, name, kind, check_type, target, check_interval_seconds, next_check_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         RETURNING id`,
        [
          ctx.tenantId,
          input.customerId ?? null,
          input.name,
          input.kind,
          input.checkType,
          input.target,
          input.checkIntervalSeconds,
        ],
      );
      const id = rows[0]!.id;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "monitoring.node.create",
        entityType: "monitored_node",
        entityId: id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, ...input, status: "unknown" };
    });
  }

  async createIngestCredential(ctx: RequestContext, input: { name: string; nodeId?: string | null | undefined }) {
    const raw = `ing_${generateOpaqueToken(24)}`;
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO ingest_credentials (tenant_id, node_id, name, token_hash)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ctx.tenantId, input.nodeId ?? null, input.name, sha256Hex(raw)],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "monitoring.ingest_credential.create",
        entityType: "ingest_credential",
        entityId: rows[0]!.id,
        beforeState: null,
        afterState: { name: input.name, nodeId: input.nodeId ?? null },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id: rows[0]!.id, name: input.name, token: raw };
    });
  }

  async revokeIngestCredential(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `UPDATE ingest_credentials SET revoked_at = now()
         WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
         RETURNING id, revoked_at`,
        [ctx.tenantId, id],
      );
      if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Ingest credential not found");
      return rows[0];
    });
  }

  async ingestMetrics(opts: {
    tenantId: string;
    credentialNodeId: string | null;
    idempotencyKey: string;
    nodeId: string;
    samples: Array<{ metricName: string; value: number; recordedAt?: string | undefined; unit?: string | undefined }>;
  }) {
    return withTenant(this.pool, opts.tenantId, async (client) => {
      const receipt = await client.query(
        `INSERT INTO ingest_receipts (tenant_id, idempotency_key) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [opts.tenantId, opts.idempotencyKey],
      );
      if ((receipt.rowCount ?? 0) === 0) {
        return { accepted: 0, duplicate: true };
      }
      if (opts.credentialNodeId && opts.credentialNodeId !== opts.nodeId) {
        throw new AppError(403, "FORBIDDEN", "Credential is not valid for this node");
      }
      const node = await client.query<{ id: string }>(
        `SELECT id FROM monitored_nodes WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [opts.tenantId, opts.nodeId],
      );
      if (!node.rows[0]) throw new AppError(404, "NOT_FOUND", "Node not found");

      for (const sample of opts.samples) {
        await client.query(
          `INSERT INTO telemetry_metrics (tenant_id, node_id, metric_name, recorded_at, value, unit)
           VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()), $5, $6)
           ON CONFLICT DO NOTHING`,
          [opts.tenantId, opts.nodeId, sample.metricName, sample.recordedAt ?? null, sample.value, sample.unit ?? null],
        );
        await this.evaluateRules(client, opts.tenantId, opts.nodeId, sample.metricName, sample.value);
      }

      await client.query(
        `UPDATE monitored_nodes SET status = 'up', last_seen_at = now() WHERE tenant_id = $1 AND id = $2`,
        [opts.tenantId, opts.nodeId],
      );
      return { accepted: opts.samples.length, duplicate: false };
    });
  }

  async ingestHeartbeat(opts: {
    tenantId: string;
    credentialNodeId: string | null;
    nodeId: string;
    idempotencyKey: string;
  }) {
    return this.ingestMetrics({
      tenantId: opts.tenantId,
      credentialNodeId: opts.credentialNodeId,
      idempotencyKey: opts.idempotencyKey,
      nodeId: opts.nodeId,
      samples: [{ metricName: "heartbeat.ok", value: 1 }],
    });
  }

  async listAlertRules(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, node_id, name, metric_name, comparator, threshold, severity, enabled
         FROM alert_rules WHERE tenant_id = $1 ORDER BY name ASC`,
        [ctx.tenantId],
      );
      return rows;
    });
  }

  async createAlertRule(
    ctx: RequestContext,
    input: {
      name: string;
      metricName: string;
      comparator: string;
      threshold: number;
      severity: string;
      nodeId?: string | null | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO alert_rules (tenant_id, node_id, name, metric_name, comparator, threshold, severity)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [ctx.tenantId, input.nodeId ?? null, input.name, input.metricName, input.comparator, input.threshold, input.severity],
      );
      return { id: rows[0]!.id, ...input };
    });
  }

  async listIncidents(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "alert_incident", "i", "incidents.read", 2);
      const { rows } = await client.query(
        `SELECT i.id, i.source, i.status, i.severity, i.summary, i.node_id, i.customer_id, i.opened_at
         FROM alert_incidents AS i
         WHERE i.tenant_id = $1 AND ${scope.sql}
         ORDER BY i.opened_at DESC
         LIMIT 200`,
        [ctx.tenantId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "alert_incident", {
          id: r.id,
          source: r.source,
          status: r.status,
          severity: r.severity,
          summary: r.summary,
          nodeId: r.node_id,
          customerId: r.customer_id,
          openedAt: r.opened_at,
        }),
      );
    });
  }

  async metricBuckets(ctx: RequestContext, nodeId: string, metricName: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      await client.query("SET LOCAL statement_timeout = '1500ms'");
      const { rows } = await client.query(
        `SELECT date_trunc('minute', recorded_at) AS bucket, avg(value) AS avg_value, max(value) AS max_value
         FROM telemetry_metrics
         WHERE tenant_id = $1 AND node_id = $2 AND metric_name = $3
           AND recorded_at >= now() - interval '24 hours'
         GROUP BY 1
         ORDER BY 1 ASC`,
        [ctx.tenantId, nodeId, metricName],
      );
      return rows;
    });
  }

  async runPullProbeScanner(): Promise<number> {
    const claimed = await this.pool.query<{
      id: string;
      tenant_id: string;
      name: string;
      customer_id: string | null;
      target: string;
      check_type: string;
    }>("SELECT id, tenant_id, name, customer_id, target, check_type FROM claim_due_probes(50)");
    for (const node of claimed.rows) {
      let up = false;
      try {
        if (node.check_type === "http" || node.check_type === "ssl") {
          const url = await assertSafeProbeTarget(node.target);
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 8_000);
          const res = await fetch(url, { method: "GET", redirect: "manual", signal: ac.signal });
          clearTimeout(timer);
          up = res.status >= 200 && res.status < 500;
        } else {
          up = false;
        }
      } catch {
        up = false;
      }
      await withTenant(this.pool, node.tenant_id, async (client) => {
        await client.query(
          `UPDATE monitored_nodes SET status = $3, last_checked_at = now(), last_seen_at = CASE WHEN $3 = 'up' THEN now() ELSE last_seen_at END
           WHERE tenant_id = $1 AND id = $2`,
          [node.tenant_id, node.id, up ? "up" : "down"],
        );
        if (!up) {
          await client.query(
            `INSERT INTO alert_incidents (tenant_id, source, node_id, customer_id, status, severity, summary)
             SELECT $1, 'check', $2, $3, 'open', 'critical', $4
             WHERE NOT EXISTS (
               SELECT 1 FROM alert_incidents
               WHERE tenant_id = $1 AND node_id = $2 AND source = 'check' AND status <> 'resolved'
             )`,
            [node.tenant_id, node.id, node.customer_id, `Probe failed for ${node.name}`],
          );
        }
      });
    }
    return claimed.rows.length;
  }

  async runHeartbeatScanner(): Promise<number> {
    const claimed = await this.pool.query<{ id: string; tenant_id: string; name: string; customer_id: string | null }>(
      "SELECT id, tenant_id, name, customer_id FROM claim_stale_heartbeats(50)",
    );
    for (const node of claimed.rows) {
      await withTenant(this.pool, node.tenant_id, async (client) => {
        await client.query(`UPDATE monitored_nodes SET status = 'down' WHERE tenant_id = $1 AND id = $2`, [
          node.tenant_id,
          node.id,
        ]);
        await client.query(
          `INSERT INTO alert_incidents (tenant_id, source, node_id, customer_id, status, severity, summary)
           SELECT $1, 'heartbeat', $2, $3, 'open', 'critical', $4
           WHERE NOT EXISTS (
             SELECT 1 FROM alert_incidents
             WHERE tenant_id = $1 AND node_id = $2 AND source = 'heartbeat' AND status <> 'resolved'
           )`,
          [node.tenant_id, node.id, node.customer_id, `Heartbeat missed for ${node.name}`],
        );
      });
    }
    return claimed.rows.length;
  }

  private async evaluateRules(
    client: import("pg").PoolClient,
    tenantId: string,
    nodeId: string,
    metricName: string,
    value: number,
  ) {
    const rules = await client.query<{
      id: string;
      comparator: string;
      threshold: number;
      severity: string;
      name: string;
    }>(
      `SELECT id, comparator, threshold, severity, name
       FROM alert_rules
       WHERE tenant_id = $1 AND enabled = true AND metric_name = $2
         AND (node_id IS NULL OR node_id = $3)`,
      [tenantId, metricName, nodeId],
    );
    for (const rule of rules.rows) {
      if (!compare(value, rule.comparator, Number(rule.threshold))) continue;
      await client.query(
        `INSERT INTO alert_incidents (tenant_id, source, rule_id, node_id, status, severity, summary, last_value)
         SELECT $1, 'rule', $2, $3, 'open', $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1 FROM alert_incidents
           WHERE tenant_id = $1 AND rule_id = $2 AND node_id = $3 AND status <> 'resolved'
         )`,
        [tenantId, rule.id, nodeId, rule.severity, `${rule.name}: ${metricName}=${value}`, value],
      );
    }
  }
}

function compare(value: number, comparator: string, threshold: number): boolean {
  switch (comparator) {
    case "gt":
      return value > threshold;
    case "gte":
      return value >= threshold;
    case "lt":
      return value < threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return value === threshold;
    case "neq":
      return value !== threshold;
    default:
      return false;
  }
}

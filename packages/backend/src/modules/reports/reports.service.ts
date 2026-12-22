import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { filterFields } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";

const ENTITY_SQL: Record<string, { table: string; alias: string; entity: string; permission: "customers.read" | "opportunities.read" | "orders.read" | "tickets.read" | "products.read" }> = {
  crm_customer: { table: "crm_customers", alias: "r", entity: "crm_customer", permission: "customers.read" },
  crm_opportunity: { table: "crm_opportunities", alias: "r", entity: "crm_opportunity", permission: "opportunities.read" },
  crm_order: { table: "crm_orders", alias: "r", entity: "crm_order", permission: "orders.read" },
  crm_ticket: { table: "crm_tickets", alias: "r", entity: "crm_ticket", permission: "tickets.read" },
};

export interface ReportSpec {
  columns?: string[] | undefined;
  groupBy?: string[] | undefined;
  aggregates?: Array<{ field: string; fn: "count" | "sum" | "avg" | "min" | "max" }> | undefined;
  chartType?: "table" | "bar" | "line" | undefined;
}

export class ReportsService {
  constructor(private readonly pool: Pool) {}

  async list(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, name, entity_key, spec, visibility, owner_user_id, created_at
         FROM report_definitions
         WHERE tenant_id = $1 AND (visibility = 'tenant' OR owner_user_id = $2)
         ORDER BY name ASC`,
        [ctx.tenantId, ctx.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        entityKey: r.entity_key,
        spec: r.spec,
        visibility: r.visibility,
        ownerUserId: r.owner_user_id,
        createdAt: r.created_at,
      }));
    });
  }

  async create(
    ctx: RequestContext,
    input: { name: string; entityKey: string; spec: ReportSpec; visibility: "personal" | "tenant" },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO report_definitions (tenant_id, owner_user_id, name, entity_key, spec, visibility)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING id`,
        [ctx.tenantId, ctx.userId, input.name, input.entityKey, JSON.stringify(input.spec), input.visibility],
      );
      const id = rows[0]!.id;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "reports.create",
        entityType: "report_definition",
        entityId: id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, ...input };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, name, entity_key, spec, visibility, owner_user_id, created_at
         FROM report_definitions
         WHERE tenant_id = $1 AND id = $2 AND (visibility = 'tenant' OR owner_user_id = $3)`,
        [ctx.tenantId, id, ctx.userId],
      );
      const r = rows[0];
      if (!r) throw new AppError(404, "NOT_FOUND", "Report not found");
      return {
        id: r.id,
        name: r.name,
        entityKey: r.entity_key,
        spec: r.spec,
        visibility: r.visibility,
        ownerUserId: r.owner_user_id,
        createdAt: r.created_at,
      };
    });
  }

  async run(ctx: RequestContext, id: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      await client.query("SET LOCAL statement_timeout = '1500ms'");
      const def = await client.query<{ entity_key: string; spec: ReportSpec; name: string }>(
        `SELECT entity_key, spec, name FROM report_definitions
         WHERE tenant_id = $1 AND id = $2 AND (visibility = 'tenant' OR owner_user_id = $3)`,
        [ctx.tenantId, id, ctx.userId],
      );
      const report = def.rows[0];
      if (!report) throw new AppError(404, "NOT_FOUND", "Report not found");

      const mapping = ENTITY_SQL[report.entity_key];
      if (!mapping) throw new AppError(422, "VALIDATION_ERROR", "Unsupported report entity");

      const scope = scopePredicate(ctx, mapping.entity, mapping.alias, mapping.permission, 2);
      const { rows } = await client.query(
        `SELECT ${mapping.alias}.*
         FROM ${mapping.table} AS ${mapping.alias}
         WHERE ${mapping.alias}.tenant_id = $1 AND ${scope.sql}
         ORDER BY ${mapping.alias}.created_at DESC
         LIMIT 10000`,
        [ctx.tenantId, ...scope.params],
      );

      const filtered = rows.map((row) =>
        filterFields(ctx, mapping.entity, camelize(row as Record<string, unknown>)),
      );

      const groupBy = report.spec.groupBy?.[0];
      let groups: Array<{ key: string; count: number }> = [];
      if (groupBy) {
        const counts = new Map<string, number>();
        for (const row of filtered) {
          const key = String((row as Record<string, unknown>)[groupBy] ?? "unknown");
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        groups = [...counts.entries()].map(([key, count]) => ({ key, count }));
      }

      return {
        id,
        name: report.name,
        entityKey: report.entity_key,
        chartType: report.spec.chartType ?? "table",
        rowCount: filtered.length,
        truncated: filtered.length >= 10000,
        rows: filtered.slice(0, 500),
        groups,
      };
    });
  }

  async schedule(
    ctx: RequestContext,
    reportId: string,
    input: { cronExpr: string; recipientEmails: string[]; format: "csv" | "pdf" },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO report_schedules (tenant_id, report_id, cron_expr, recipient_emails, format)
         VALUES ($1, $2, $3, $4::citext[], $5)
         RETURNING id`,
        [ctx.tenantId, reportId, input.cronExpr, input.recipientEmails, input.format],
      );
      return { id: rows[0]!.id, reportId, ...input };
    });
  }
}

function camelize(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const camel = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    out[camel] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

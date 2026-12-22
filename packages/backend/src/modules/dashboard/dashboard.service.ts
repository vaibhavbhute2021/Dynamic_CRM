import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";

export class DashboardService {
  constructor(private readonly pool: Pool) {}

  async getDashboard(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      await client.query("SET LOCAL statement_timeout = '1500ms'");
      const layout = await client.query<{ id: string; name: string; widgets: unknown }>(
        `SELECT id, name, widgets
         FROM dashboard_layouts
         WHERE tenant_id = $1 AND (user_id = $2 OR (user_id IS NULL AND role_id = ANY($3::uuid[])))
         ORDER BY user_id NULLS LAST
         LIMIT 1`,
        [ctx.tenantId, ctx.userId, ctx.roleIds],
      );

      const customers = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM crm_customers WHERE tenant_id = $1 AND deleted_at IS NULL`,
        [ctx.tenantId],
      );
      const tickets = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM crm_tickets WHERE tenant_id = $1 AND deleted_at IS NULL`,
        [ctx.tenantId],
      );
      const incidents = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM alert_incidents WHERE tenant_id = $1 AND status <> 'resolved'`,
        [ctx.tenantId],
      );
      const users = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM users WHERE tenant_id = $1 AND status = 'active'`,
        [ctx.tenantId],
      );
      const gst = await client.query<{ gstin: string | null; state_code: string | null; name: string }>(
        `SELECT gstin, state_code, name FROM tenants WHERE id = $1`,
        [ctx.tenantId],
      );

      const tenant = gst.rows[0];
      const checklist = [
        { key: "company_gst", label: "Company & GST details", done: Boolean(tenant?.gstin && tenant.state_code) },
        { key: "invite_team", label: "Invite team", done: Number(users.rows[0]?.n ?? 0) > 1 },
        { key: "review_roles", label: "Review roles and fields", done: ctx.roleIds.length > 0 },
        { key: "first_record", label: "Create first record", done: Number(customers.rows[0]?.n ?? 0) > 0 },
      ];
      const doneCount = checklist.filter((c) => c.done).length;

      return {
        layout: layout.rows[0] ?? { id: null, name: "Default", widgets: [] },
        widgets: {
          customers: Number(customers.rows[0]?.n ?? 0),
          tickets: Number(tickets.rows[0]?.n ?? 0),
          openIncidents: Number(incidents.rows[0]?.n ?? 0),
        },
        onboarding: {
          templateName: tenant?.name ?? "Workspace",
          progressPct: Math.round((doneCount / checklist.length) * 100),
          steps: checklist,
        },
      };
    });
  }

  async putLayout(ctx: RequestContext, input: { name: string; widgets: unknown[] }) {
    if (input.widgets.length > 8) {
      throw new AppError(422, "VALIDATION_ERROR", "Dashboard layouts are capped at 8 widgets");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM dashboard_layouts WHERE tenant_id = $1 AND user_id = $2`,
        [ctx.tenantId, ctx.userId],
      );
      let id = existing.rows[0]?.id;
      if (id) {
        await client.query(
          `UPDATE dashboard_layouts SET name = $3, widgets = $4::jsonb WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, id, input.name, JSON.stringify(input.widgets)],
        );
      } else {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO dashboard_layouts (tenant_id, user_id, name, widgets)
           VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
          [ctx.tenantId, ctx.userId, input.name, JSON.stringify(input.widgets)],
        );
        id = inserted.rows[0]!.id;
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "dashboard.layout.put",
        entityType: "dashboard_layout",
        entityId: id ?? null,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, name: input.name, widgets: input.widgets };
    });
  }
}

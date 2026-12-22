import type { Pool, PoolClient } from "pg";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { filterFields } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";
import { computeDueAt, computeRemainingBusinessSeconds, type SlaClockConfig } from "./sla-clock.js";

export interface CreateSlaContractInput {
  name: string;
  customerId?: string | undefined;
  clockMode: "24x7" | "business_hours";
  timezone: string;
  businessHours: Record<string, Array<[string, string]>>;
  holidays?: string[] | undefined;
  targets: Record<string, { response_minutes: number; resolution_minutes: number }>;
  isDefault?: boolean | undefined;
}

export interface CreateTicketInput {
  customerId: string;
  title: string;
  description?: string | undefined;
  priority?: "low" | "normal" | "high" | "urgent" | undefined;
  slaContractId?: string | undefined;
}

export type WorkflowTriggerEmitter = (
  client: PoolClient,
  tenantId: string,
  event: string,
  entityType: string,
  entityId: string,
  record: Record<string, unknown>,
) => Promise<void>;

export class ServiceDeskService {
  constructor(
    private readonly pool: Pool,
    private readonly onEvent?: WorkflowTriggerEmitter,
  ) {}

  async createSlaContract(input: CreateSlaContractInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const escRes = await client.query<{ id: string }>(
        `INSERT INTO escalation_policies (tenant_id, name, steps)
         VALUES ($1, $2, '[{"afterMinutes":15,"notify":"owner"}]'::jsonb)
         RETURNING id`,
        [ctx.tenantId, `${input.name} Escalation`],
      );
      const res = await client.query(
        `INSERT INTO sla_contracts (
           tenant_id, customer_id, escalation_policy_id, name, clock_mode, timezone,
           business_hours, holidays, targets, is_default
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
         RETURNING id, name, clock_mode, timezone, targets, is_default, created_at`,
        [
          ctx.tenantId,
          input.customerId ?? null,
          escRes.rows[0]!.id,
          input.name,
          input.clockMode,
          input.timezone,
          JSON.stringify(input.businessHours),
          JSON.stringify(input.holidays ?? []),
          JSON.stringify(input.targets),
          input.isDefault ?? false,
        ],
      );
      return res.rows[0];
    });
  }

  async listSlaContracts() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, customer_id, name, clock_mode, timezone, business_hours, holidays, targets, is_default
         FROM sla_contracts
         WHERE tenant_id = $1 AND deleted_at IS NULL
         ORDER BY created_at DESC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async createTicket(input: CreateTicketInput) {
    const ctx = requireContext();
    const priority = input.priority ?? "normal";

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const slaRes = await client.query<{
        id: string;
        clock_mode: "24x7" | "business_hours";
        timezone: string;
        business_hours: Record<string, Array<[string, string]>>;
        holidays: string[];
        targets: Record<string, { response_minutes: number; resolution_minutes: number }>;
      }>(
        input.slaContractId
          ? `SELECT id, clock_mode, timezone, business_hours, holidays, targets
             FROM sla_contracts WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`
          : `SELECT id, clock_mode, timezone, business_hours, holidays, targets
             FROM sla_contracts
             WHERE tenant_id = $1 AND deleted_at IS NULL AND is_default = true
               AND (customer_id = $2 OR customer_id IS NULL)
             ORDER BY customer_id NULLS LAST
             LIMIT 1`,
        input.slaContractId ? [ctx.tenantId, input.slaContractId] : [ctx.tenantId, input.customerId],
      );
      const sla = slaRes.rows[0];
      const now = new Date();
      let responseDueAt: Date | null = null;
      let resolutionDueAt: Date | null = null;

      if (sla) {
        const target = sla.targets[priority] ?? sla.targets["normal"];
        if (target) {
          const cfg: SlaClockConfig = {
            clockMode: sla.clock_mode,
            timezone: sla.timezone,
            businessHours: toClockHours(sla.business_hours),
            holidays: sla.holidays,
          };
          responseDueAt = computeDueAt(now, target.response_minutes, cfg);
          resolutionDueAt = computeDueAt(now, target.resolution_minutes, cfg);
        }
      }

      const res = await client.query(
        `INSERT INTO crm_tickets (
           tenant_id, customer_id, sla_contract_id, status_key, priority, title, description,
           response_due_at, resolution_due_at, created_by
         )
         VALUES ($1, $2, $3, 'new', $4, $5, $6, $7, $8, $9)
         RETURNING id, customer_id, sla_contract_id, status_key, priority, title, description,
                   response_due_at, resolution_due_at, response_breached, resolution_breached, created_at`,
        [
          ctx.tenantId,
          input.customerId,
          sla?.id ?? null,
          priority,
          input.title,
          input.description ?? "",
          responseDueAt,
          resolutionDueAt,
          ctx.userId,
        ],
      );
      const ticket = res.rows[0];

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "ticket.create",
        entityType: "crm_tickets",
        entityId: ticket.id,
        beforeState: null,
        afterState: ticket,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });

      if (this.onEvent) {
        await this.onEvent(client, ctx.tenantId, "ticket.created", "crm_tickets", ticket.id, ticket);
      }

      return filterFields(ctx, "crm_tickets", ticket);
    });
  }

  async listTickets() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_ticket", "t", "tickets.read", 2);
      const res = await client.query(
        `SELECT t.id, t.customer_id, t.status_key, t.priority, t.title,
                t.response_due_at, t.resolution_due_at, t.response_breached, t.resolution_breached,
                t.sla_paused_at, t.created_at
         FROM crm_tickets t
         WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND ${scope.sql}
         ORDER BY t.created_at DESC
         LIMIT 200`,
        [ctx.tenantId, ...scope.params],
      );
      return res.rows.map((r) => filterFields(ctx, "crm_tickets", r));
    });
  }

  async updateTicketStatus(ticketId: string, nextStatus: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const tkRes = await client.query<{
        id: string;
        status_key: string;
        sla_contract_id: string | null;
        response_due_at: Date | null;
        resolution_due_at: Date | null;
        sla_paused_at: Date | null;
        response_remaining_seconds: number | null;
        resolution_remaining_seconds: number | null;
      }>(
        `SELECT id, status_key, sla_contract_id, response_due_at, resolution_due_at,
                sla_paused_at, response_remaining_seconds, resolution_remaining_seconds
         FROM crm_tickets WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [ctx.tenantId, ticketId],
      );
      const tk = tkRes.rows[0];
      if (!tk) {
        throw new AppError(404, "NOT_FOUND", "Ticket not found");
      }

      const now = new Date();
      let responseDueAt = tk.response_due_at;
      let resolutionDueAt = tk.resolution_due_at;
      let slaPausedAt = tk.sla_paused_at;
      let respRem = tk.response_remaining_seconds;
      let resRem = tk.resolution_remaining_seconds;

      const sdRes = await client.query<{ pauses_sla: boolean }>(
        `SELECT pauses_sla FROM status_definitions
         WHERE tenant_id = $1 AND entity_type = 'crm_ticket' AND key = $2`,
        [ctx.tenantId, nextStatus],
      );
      const pausesSla = Boolean(sdRes.rows[0]?.pauses_sla);

      if (pausesSla && !tk.sla_paused_at) {
        const cfg = await this.loadSlaConfig(client, ctx.tenantId, tk.sla_contract_id);
        respRem = responseDueAt ? computeRemainingBusinessSeconds(now, new Date(responseDueAt), cfg) : 0;
        resRem = resolutionDueAt ? computeRemainingBusinessSeconds(now, new Date(resolutionDueAt), cfg) : 0;
        slaPausedAt = now;
        responseDueAt = null;
        resolutionDueAt = null;
      } else if (!pausesSla && tk.sla_paused_at) {
        const cfg = await this.loadSlaConfig(client, ctx.tenantId, tk.sla_contract_id);
        responseDueAt = respRem !== null ? computeDueAt(now, Math.ceil(respRem / 60), cfg) : null;
        resolutionDueAt = resRem !== null ? computeDueAt(now, Math.ceil(resRem / 60), cfg) : null;
        slaPausedAt = null;
        respRem = null;
        resRem = null;
      }

      const upd = await client.query(
        `UPDATE crm_tickets
         SET status_key = $3,
             response_due_at = $4,
             resolution_due_at = $5,
             sla_paused_at = $6,
             response_remaining_seconds = $7,
             resolution_remaining_seconds = $8,
             resolved_at = CASE WHEN $3 IN ('resolved', 'closed') AND resolved_at IS NULL THEN now() ELSE resolved_at END
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, status_key, response_due_at, resolution_due_at, sla_paused_at, resolved_at`,
        [ctx.tenantId, ticketId, nextStatus, responseDueAt, resolutionDueAt, slaPausedAt, respRem, resRem],
      );
      return upd.rows[0];
    });
  }

  async addComment(ticketId: string, body: string, visibility: "public" | "internal") {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ticket_comments (tenant_id, ticket_id, author_user_id, visibility, body)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, ticket_id, visibility, body, created_at`,
        [ctx.tenantId, ticketId, ctx.userId, visibility, body],
      );
      if (visibility === "public" && !ctx.customerId) {
        await client.query(
          `UPDATE crm_tickets
           SET first_responded_at = COALESCE(first_responded_at, now())
           WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, ticketId],
        );
      }
      return res.rows[0];
    });
  }

  async runSlaBreachScanner(limit = 50) {
    const res = await this.pool.query<{
      ticket_id: string;
      tenant_id: string;
      customer_id: string;
      title: string;
      priority: string;
      breached_response: boolean;
      breached_resolution: boolean;
    }>(`SELECT * FROM claim_due_sla_breaches($1)`, [limit]);

    for (const row of res.rows) {
      await withTenant(this.pool, row.tenant_id, async (client) => {
        await client.query(
          `INSERT INTO alert_incidents (tenant_id, source, severity, status, summary, ticket_id, customer_id)
           VALUES ($1, 'sla', 'critical', 'open', $2, $3, $4)`,
          [
            row.tenant_id,
            `SLA breach (${row.breached_response ? "response" : "resolution"}): ${row.title}`,
            row.ticket_id,
            row.customer_id,
          ],
        );
      });
    }
    return res.rows;
  }

  private async loadSlaConfig(
    client: PoolClient,
    tenantId: string,
    slaContractId: string | null,
  ): Promise<SlaClockConfig> {
    if (!slaContractId) {
      return { clockMode: "24x7", timezone: "UTC", businessHours: {}, holidays: [] };
    }
    const res = await client.query<{
      clock_mode: "24x7" | "business_hours";
      timezone: string;
      business_hours: Record<string, Array<[string, string]>>;
      holidays: string[];
    }>(
      `SELECT clock_mode, timezone, business_hours, holidays FROM sla_contracts WHERE tenant_id = $1 AND id = $2`,
      [tenantId, slaContractId],
    );
    const row = res.rows[0];
    if (!row) {
      return { clockMode: "24x7", timezone: "UTC", businessHours: {}, holidays: [] };
    }
    return {
      clockMode: row.clock_mode,
      timezone: row.timezone,
      businessHours: toClockHours(row.business_hours),
      holidays: row.holidays,
    };
  }
}

function toClockHours(
  raw: Record<string, Array<[string, string]>>,
): Record<string, { start: string; end: string } | null> {
  const out: Record<string, { start: string; end: string } | null> = {};
  for (const [day, spans] of Object.entries(raw)) {
    const first = spans[0];
    out[day] = first ? { start: first[0], end: first[1] } : null;
  }
  return out;
}

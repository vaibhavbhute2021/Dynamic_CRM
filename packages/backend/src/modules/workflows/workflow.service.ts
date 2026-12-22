import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";

export interface WorkflowAction {
  type: "set_priority" | "require_approval" | "emit_event";
  value?: string | undefined;
  approverUserId?: string | undefined;
}

export interface CreateWorkflowRuleInput {
  name: string;
  triggerEvent: string;
  condition?: Record<string, unknown> | undefined;
  actions: WorkflowAction[];
  active?: boolean | undefined;
}

export class WorkflowService {
  constructor(private readonly pool: Pool) {}

  async createRule(input: CreateWorkflowRuleInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO workflow_rules (tenant_id, name, trigger_event, condition_json, actions_json, active, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
         RETURNING id, name, trigger_event, condition_json, actions_json, active, created_at`,
        [
          ctx.tenantId,
          input.name,
          input.triggerEvent,
          JSON.stringify(input.condition ?? {}),
          JSON.stringify(input.actions),
          input.active ?? true,
          ctx.userId,
        ],
      );
      return res.rows[0];
    });
  }

  async listRules() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, trigger_event, condition_json, actions_json, active, created_at
         FROM workflow_rules WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async getRule(id: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, trigger_event, condition_json, actions_json, active, created_at
         FROM workflow_rules WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id],
      );
      if (!res.rows[0]) throw new AppError(404, "NOT_FOUND", "Workflow not found");
      return res.rows[0];
    });
  }

  async updateRule(
    id: string,
    input: {
      name?: string | undefined;
      triggerEvent?: string | undefined;
      condition?: Record<string, unknown> | undefined;
      actions?: WorkflowAction[] | undefined;
      active?: boolean | undefined;
    },
  ) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT id, name, trigger_event, condition_json, actions_json, active
         FROM workflow_rules WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Workflow not found");
      const res = await client.query(
        `UPDATE workflow_rules
         SET name = $3, trigger_event = $4, condition_json = $5::jsonb, actions_json = $6::jsonb, active = $7
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, name, trigger_event, condition_json, actions_json, active, created_at`,
        [
          ctx.tenantId,
          id,
          input.name ?? row.name,
          input.triggerEvent ?? row.trigger_event,
          JSON.stringify(input.condition ?? row.condition_json),
          JSON.stringify(input.actions ?? row.actions_json),
          input.active ?? row.active,
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "workflows.update",
        entityType: "workflow_rule",
        entityId: id,
        beforeState: row,
        afterState: res.rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return res.rows[0];
    });
  }

  async listRuns() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, workflow_rule_id, trigger_event, entity_type, entity_id, correlation_id, depth, status, created_at, completed_at
         FROM workflow_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async evaluateTriggers(
    client: PoolClient,
    tenantId: string,
    triggerEvent: string,
    entityType: string,
    entityId: string,
    record: Record<string, unknown>,
    correlationId: string = randomUUID(),
    depth = 0,
  ): Promise<void> {
    const rulesRes = await client.query<{
      id: string;
      condition_json: Record<string, unknown>;
      actions_json: WorkflowAction[];
    }>(
      `SELECT id, condition_json, actions_json
       FROM workflow_rules
       WHERE tenant_id = $1 AND trigger_event = $2 AND active = true`,
      [tenantId, triggerEvent],
    );
    if (rulesRes.rows.length === 0) return;

    // Infinite-loop guard (max recursion depth 3)
    if (depth >= 3) {
      for (const rule of rulesRes.rows) {
        await client.query(
          `INSERT INTO workflow_runs (tenant_id, workflow_rule_id, trigger_event, entity_type, entity_id, correlation_id, depth, status, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'skipped_loop', now())`,
          [tenantId, rule.id, triggerEvent, entityType, entityId, correlationId, depth],
        );
      }
      return;
    }

    // Per-tenant daily run cap
    const capRes = await client.query<{ limits: { maxDailyWorkflowRuns?: number } }>(
      `SELECT p.limits FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1`,
      [tenantId],
    );
    const maxRuns = capRes.rows[0]?.limits?.maxDailyWorkflowRuns;
    if (typeof maxRuns === "number") {
      const cntRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM workflow_runs
         WHERE tenant_id = $1 AND created_at >= date_trunc('day', now())`,
        [tenantId],
      );
      if ((cntRes.rows[0]?.cnt ?? 0) >= maxRuns) {
        for (const rule of rulesRes.rows) {
          await client.query(
            `INSERT INTO workflow_runs (tenant_id, workflow_rule_id, trigger_event, entity_type, entity_id, correlation_id, depth, status, completed_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'skipped_quota', now())`,
            [tenantId, rule.id, triggerEvent, entityType, entityId, correlationId, depth],
          );
        }
        return;
      }
    }

    for (const rule of rulesRes.rows) {
      const matches = Object.entries(rule.condition_json).every(([k, v]) => record[k] === v);
      if (!matches) continue;

      const requiresApproval = rule.actions_json.some((a) => a.type === "require_approval");
      const runStatus = requiresApproval ? "awaiting_approval" : "completed";
      const runRes = await client.query<{ id: string }>(
        `INSERT INTO workflow_runs (tenant_id, workflow_rule_id, trigger_event, entity_type, entity_id, correlation_id, depth, status, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          tenantId,
          rule.id,
          triggerEvent,
          entityType,
          entityId,
          correlationId,
          depth,
          runStatus,
          requiresApproval ? null : new Date(),
        ],
      );
      const runId = runRes.rows[0]!.id;

      for (const action of rule.actions_json) {
        if (action.type === "require_approval") {
          await client.query(
            `INSERT INTO workflow_approvals (tenant_id, workflow_run_id, approver_user_id, status)
             VALUES ($1, $2, $3, 'pending')`,
            [tenantId, runId, action.approverUserId ?? null],
          );
        } else if (action.type === "set_priority" && entityType === "crm_tickets" && action.value) {
          await client.query(
            `UPDATE crm_tickets SET priority = $3 WHERE tenant_id = $1 AND id = $2`,
            [tenantId, entityId, action.value],
          );
          await this.evaluateTriggers(
            client,
            tenantId,
            "ticket.updated",
            entityType,
            entityId,
            { ...record, priority: action.value },
            correlationId,
            depth + 1,
          );
        } else if (action.type === "emit_event" && action.value) {
          await this.evaluateTriggers(
            client,
            tenantId,
            action.value,
            entityType,
            entityId,
            record,
            correlationId,
            depth + 1,
          );
        }
      }
    }
  }

  async decideApproval(approvalId: string, decision: "approved" | "rejected", note?: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const appRes = await client.query<{ id: string; workflow_run_id: string; status: string }>(
        `SELECT id, workflow_run_id, status FROM workflow_approvals WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, approvalId],
      );
      const approval = appRes.rows[0];
      if (!approval) {
        throw new AppError(404, "NOT_FOUND", "Approval not found");
      }
      if (approval.status !== "pending") {
        throw new AppError(409, "CONFLICT", "Approval already decided");
      }

      await client.query(
        `UPDATE workflow_approvals
         SET status = $3, decision_note = $4, decided_by = $5, decided_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, approvalId, decision, note ?? null, ctx.userId],
      );

      await client.query(
        `UPDATE workflow_runs
         SET status = $3, completed_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, approval.workflow_run_id, decision === "approved" ? "completed" : "failed"],
      );

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: `workflow.approval.${decision}`,
        entityType: "workflow_approvals",
        entityId: approvalId,
        beforeState: { status: "pending" },
        afterState: { status: decision, note: note ?? null },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });

      return { id: approvalId, status: decision };
    });
  }
}

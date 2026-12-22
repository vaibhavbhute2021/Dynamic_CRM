import type { PermissionKey, RbacScope } from "@dynamic-crm/shared-types";
import type { RequestContext } from "../../context/als.js";

export interface EntityScopeConfig {
  customerColumn?: string;
  ownerColumns?: readonly string[];
  teamColumn?: string;
}

export const ENTITY_SCOPE_CONFIG: Readonly<Record<string, EntityScopeConfig>> = {
  crm_customer: { customerColumn: "id", ownerColumns: ["account_owner_user_id", "created_by"] },
  crm_contact: { customerColumn: "customer_id" },
  crm_lead: { ownerColumns: ["owner_user_id", "created_by"], teamColumn: "team_id" },
  crm_opportunity: { customerColumn: "customer_id", ownerColumns: ["owner_user_id", "created_by"] },
  crm_order: { customerColumn: "customer_id", ownerColumns: ["created_by"] },
  crm_ticket: { customerColumn: "customer_id", ownerColumns: ["assignee_user_id", "created_by"] },
  crm_activity: { customerColumn: "customer_id", ownerColumns: ["owner_user_id", "created_by"] },
  custom_record: { customerColumn: "customer_id", ownerColumns: ["created_by"] },
  monitored_node: { customerColumn: "customer_id" },
  alert_incident: { customerColumn: "customer_id" },
  users: { customerColumn: "customer_id", ownerColumns: ["id"] },
  roles: {},
};

export interface ScopePredicateResult {
  sql: string;
  params: unknown[];
}

export function resolveEffectiveScope(ctx: RequestContext, permissionKey: PermissionKey): RbacScope {
  if (ctx.effectivePermissions?.isOwner) {
    return "all";
  }
  return ctx.effectivePermissions?.scopes.get(permissionKey) ?? "none";
}

/**
 * Generates a parameterized SQL predicate enforcing row-level record scope
 * (`none`, `linked_customer`, `own`, `team`, `all`) on top of PostgreSQL RLS.
 */
export function scopePredicate(
  ctx: RequestContext,
  entity: keyof typeof ENTITY_SCOPE_CONFIG | string,
  alias: string,
  permissionKey: PermissionKey,
  startParamIndex: number,
): ScopePredicateResult {
  const scope = resolveEffectiveScope(ctx, permissionKey);
  if (scope === "all") {
    return { sql: "TRUE", params: [] };
  }
  if (scope === "none") {
    return { sql: "FALSE", params: [] };
  }

  const prefix = alias ? `${alias}.` : "";
  const cfg = ENTITY_SCOPE_CONFIG[entity] ?? {};

  if (scope === "linked_customer") {
    if (!ctx.customerId || !cfg.customerColumn) {
      return { sql: "FALSE", params: [] };
    }
    return {
      sql: `${prefix}${cfg.customerColumn} = $${startParamIndex}`,
      params: [ctx.customerId],
    };
  }

  if (scope === "own") {
    if (!ctx.userId || !cfg.ownerColumns || cfg.ownerColumns.length === 0) {
      return { sql: "FALSE", params: [] };
    }
    const clauses = cfg.ownerColumns.map((col) => `${prefix}${col} = $${startParamIndex}`);
    return {
      sql: `(${clauses.join(" OR ")})`,
      params: [ctx.userId],
    };
  }

  // scope === "team"
  const conditions: string[] = [];
  const params: unknown[] = [];
  let idx = startParamIndex;

  if (ctx.userId && cfg.ownerColumns && cfg.ownerColumns.length > 0) {
    const userParam = idx++;
    params.push(ctx.userId);
    for (const col of cfg.ownerColumns) {
      conditions.push(`${prefix}${col} = $${userParam}`);
    }
    if (ctx.teamIds.length > 0) {
      const teamsParam = idx++;
      params.push(ctx.teamIds);
      for (const col of cfg.ownerColumns) {
        conditions.push(
          `EXISTS (SELECT 1 FROM team_members tm WHERE tm.tenant_id = ${prefix}tenant_id AND tm.user_id = ${prefix}${col} AND tm.team_id = ANY($${teamsParam}::uuid[]))`,
        );
      }
    }
  }

  if (cfg.teamColumn && ctx.teamIds.length > 0) {
    const teamColParam = idx++;
    params.push(ctx.teamIds);
    conditions.push(`${prefix}${cfg.teamColumn} = ANY($${teamColParam}::uuid[])`);
  }

  if (conditions.length === 0) {
    return { sql: "FALSE", params: [] };
  }

  return {
    sql: `(${conditions.join(" OR ")})`,
    params,
  };
}

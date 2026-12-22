import {
  ACCESS_RANK,
  PERMISSION_KEY_SET,
  SCOPE_RANK,
  computeEffectivePermissions,
  type EffectivePermissions,
} from "@dynamic-crm/shared-types";
import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import type { RbacCache } from "./rbac-cache.js";
import {
  type FieldPermissionRecord,
  type RoleGrantRecord,
  type RoleRecord,
  type UserSummaryRecord,
  countActiveOwnersExcluding,
  deleteRole,
  emitRbacInvalidated,
  getRoleById,
  insertRole,
  listRoles,
  listUsers,
  loadRolesForEvaluation,
  replaceFieldPermissions,
  replaceRolePermissions,
  replaceUserRoles,
  updateRoleMeta,
} from "./rbac.repository.js";

export class RbacService {
  constructor(
    private readonly pool: Pool,
    private readonly cache: RbacCache,
  ) {}

  async resolveUserEffectivePermissions(
    tenantId: string,
    userId: string,
    roleIds: readonly string[],
    rolesRevision: number,
  ): Promise<EffectivePermissions> {
    const cached = this.cache.get(tenantId, userId, rolesRevision);
    if (cached) {
      return cached;
    }

    const roles = await withTenant(this.pool, tenantId, (client) =>
      loadRolesForEvaluation(client, tenantId, roleIds),
    );
    const effective = computeEffectivePermissions(roles);
    this.cache.set(tenantId, userId, rolesRevision, effective);
    return effective;
  }

  async listRoles(ctx: RequestContext): Promise<RoleRecord[]> {
    return withTenant(this.pool, ctx.tenantId, (client) => listRoles(client, ctx.tenantId));
  }

  async getRole(ctx: RequestContext, roleId: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const found = await getRoleById(client, ctx.tenantId, roleId);
      if (!found) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }
      return found;
    });
  }

  async createRole(
    ctx: RequestContext,
    input: { key: string; name: string; description?: string | null | undefined; cloneFromRoleId?: string | undefined },
  ): Promise<RoleRecord> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      let clonedGrants: RoleGrantRecord[] = [];
      let clonedFields: FieldPermissionRecord[] = [];

      if (input.cloneFromRoleId) {
        const source = await getRoleById(client, ctx.tenantId, input.cloneFromRoleId);
        if (!source) {
          throw new AppError(404, "NOT_FOUND", "Source role not found");
        }
        this.assertNoGrantEscalation(ctx, source.grants);
        this.assertNoFieldEscalation(ctx, source.fields);
        clonedGrants = source.grants;
        clonedFields = source.fields;
      }

      const role = await insertRole(client, {
        tenantId: ctx.tenantId,
        key: input.key,
        name: input.name,
        description: input.description ?? null,
      });

      if (clonedGrants.length > 0) {
        await replaceRolePermissions(client, ctx.tenantId, role.id, clonedGrants);
      }
      if (clonedFields.length > 0) {
        await replaceFieldPermissions(client, ctx.tenantId, role.id, clonedFields);
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.role.create",
        entityType: "role",
        entityId: role.id,
        beforeState: null,
        afterState: { role, grants: clonedGrants, fields: clonedFields },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return role;
    });
  }

  async updateRole(
    ctx: RequestContext,
    roleId: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
  ): Promise<RoleRecord> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getRoleById(client, ctx.tenantId, roleId);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }
      if (existing.role.isOwner) {
        throw new AppError(403, "FORBIDDEN", "Owner role cannot be modified");
      }

      const updated = await updateRoleMeta(client, ctx.tenantId, roleId, patch);
      if (!updated) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.role.update",
        entityType: "role",
        entityId: roleId,
        beforeState: existing.role,
        afterState: updated,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return updated;
    });
  }

  async removeRole(ctx: RequestContext, roleId: string): Promise<void> {
    await withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getRoleById(client, ctx.tenantId, roleId);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }
      if (existing.role.isSystem || existing.role.isOwner) {
        throw new AppError(403, "FORBIDDEN", "System roles cannot be deleted");
      }
      const deleted = await deleteRole(client, ctx.tenantId, roleId);
      if (!deleted) {
        throw new AppError(409, "CONFLICT", "Role cannot be deleted while assigned");
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.role.delete",
        entityType: "role",
        entityId: roleId,
        beforeState: existing.role,
        afterState: null,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    });
    this.cache.invalidateTenant(ctx.tenantId);
  }

  async setRolePermissions(
    ctx: RequestContext,
    roleId: string,
    grants: readonly RoleGrantRecord[],
  ): Promise<void> {
    for (const grant of grants) {
      if (!PERMISSION_KEY_SET.has(grant.permissionKey)) {
        throw new AppError(422, "VALIDATION_ERROR", `Unknown permission key: ${grant.permissionKey}`);
      }
    }

    this.assertNoGrantEscalation(ctx, grants);

    await withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getRoleById(client, ctx.tenantId, roleId);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }
      if (existing.role.isOwner) {
        throw new AppError(403, "FORBIDDEN", "Owner role permissions cannot be modified");
      }

      // Actor must also hold at least every permission currently on the role being narrowed/edited
      this.assertNoGrantEscalation(ctx, existing.grants);

      await replaceRolePermissions(client, ctx.tenantId, roleId, grants);
      await emitRbacInvalidated(client, ctx.tenantId, roleId);
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.role_permissions.update",
        entityType: "role",
        entityId: roleId,
        beforeState: { grants: existing.grants },
        afterState: { grants },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    });

    this.cache.invalidateTenant(ctx.tenantId);
  }

  async setFieldPermissions(
    ctx: RequestContext,
    roleId: string,
    fields: readonly FieldPermissionRecord[],
  ): Promise<void> {
    this.assertNoFieldEscalation(ctx, fields);

    await withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await getRoleById(client, ctx.tenantId, roleId);
      if (!existing) {
        throw new AppError(404, "NOT_FOUND", "Role not found");
      }
      if (existing.role.isOwner) {
        throw new AppError(403, "FORBIDDEN", "Owner role field permissions cannot be modified");
      }

      await replaceFieldPermissions(client, ctx.tenantId, roleId, fields);
      await emitRbacInvalidated(client, ctx.tenantId, roleId);
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.field_permissions.update",
        entityType: "role",
        entityId: roleId,
        beforeState: { fields: existing.fields },
        afterState: { fields },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    });

    this.cache.invalidateTenant(ctx.tenantId);
  }

  async listUsers(ctx: RequestContext): Promise<UserSummaryRecord[]> {
    return withTenant(this.pool, ctx.tenantId, (client) => listUsers(client, ctx.tenantId));
  }

  async updateUserAccess(
    ctx: RequestContext,
    targetUserId: string,
    input: { status?: "active" | "disabled" | undefined; roleIds?: readonly string[] | undefined },
  ): Promise<void> {
    await withTenant(this.pool, ctx.tenantId, async (client) => {
      const userRes = await client.query<{
        id: string;
        status: "invited" | "active" | "disabled";
        token_version: number;
      }>("SELECT id, status, token_version FROM users WHERE tenant_id = $1 AND id = $2", [
        ctx.tenantId,
        targetUserId,
      ]);
      const userRow = userRes.rows[0];
      if (!userRow) {
        throw new AppError(404, "NOT_FOUND", "User not found");
      }

      const currentRolesRes = await client.query<{ role_id: string }>(
        "SELECT role_id FROM user_roles WHERE tenant_id = $1 AND user_id = $2",
        [ctx.tenantId, targetUserId],
      );
      const currentRoleIds = currentRolesRes.rows.map((r) => r.role_id);

      if (input.roleIds !== undefined) {
        if (input.roleIds.length === 0) {
          throw new AppError(422, "VALIDATION_ERROR", "User must retain at least one role");
        }
        const targetRoles = await loadRolesForEvaluation(client, ctx.tenantId, input.roleIds);
        if (targetRoles.length !== new Set(input.roleIds).size) {
          throw new AppError(404, "NOT_FOUND", "One or more roles not found");
        }
        if (!ctx.effectivePermissions?.isOwner) {
          if (targetRoles.some((r) => r.isOwner)) {
            throw new AppError(403, "PRIVILEGE_ESCALATION", "Cannot assign Owner role");
          }
          for (const r of targetRoles) {
            this.assertNoGrantEscalation(ctx, r.grants);
            this.assertNoFieldEscalation(ctx, r.fields);
          }
          const currentRolesLoaded = await loadRolesForEvaluation(client, ctx.tenantId, currentRoleIds);
          if (currentRolesLoaded.some((r) => r.isOwner)) {
            throw new AppError(403, "PRIVILEGE_ESCALATION", "Cannot modify an Owner user");
          }
        }

        const targetOwnerCheck = await client.query<{ is_owner: boolean }>(
          "SELECT is_owner FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[])",
          [ctx.tenantId, input.roleIds],
        );
        const keepsOwner = targetOwnerCheck.rows.some((r) => r.is_owner);
        if (!keepsOwner) {
          const otherOwners = await countActiveOwnersExcluding(client, ctx.tenantId, targetUserId);
          const wasOwner = await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_owner = true`,
            [ctx.tenantId, targetUserId],
          );
          if (Number(wasOwner.rows[0]?.cnt ?? 0) > 0 && otherOwners === 0) {
            throw new AppError(409, "LAST_OWNER_PROTECTED", "Cannot remove the last active owner");
          }
        }

        await replaceUserRoles(client, ctx.tenantId, targetUserId, input.roleIds);
      }

      if (input.status === "disabled") {
        const wasOwnerRes = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM user_roles ur JOIN roles r ON r.id = ur.role_id
           WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_owner = true`,
          [ctx.tenantId, targetUserId],
        );
        if (Number(wasOwnerRes.rows[0]?.cnt ?? 0) > 0) {
          const otherOwners = await countActiveOwnersExcluding(client, ctx.tenantId, targetUserId);
          if (otherOwners === 0) {
            throw new AppError(409, "LAST_OWNER_PROTECTED", "Cannot disable the last active owner");
          }
        }
      }

      if (input.status !== undefined || input.roleIds !== undefined) {
        const nextStatus = input.status ?? userRow.status;
        await client.query(
          `UPDATE users
           SET status = $3, token_version = token_version + 1
           WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, targetUserId, nextStatus],
        );
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.user_access.update",
        entityType: "user",
        entityId: targetUserId,
        beforeState: { status: userRow.status, roleIds: currentRoleIds },
        afterState: { status: input.status ?? userRow.status, roleIds: input.roleIds ?? currentRoleIds },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    });

    this.cache.invalidateTenant(ctx.tenantId);
  }

  private assertNoGrantEscalation(
    ctx: RequestContext,
    grants: readonly { permissionKey: string; scope: keyof typeof SCOPE_RANK }[],
  ): void {
    if (ctx.effectivePermissions?.isOwner) {
      return;
    }
    for (const grant of grants) {
      if (grant.scope === "none") continue;
      const actorScope = ctx.effectivePermissions?.scopes.get(grant.permissionKey) ?? "none";
      if (SCOPE_RANK[grant.scope] > SCOPE_RANK[actorScope]) {
        throw new AppError(
          403,
          "PRIVILEGE_ESCALATION",
          `Cannot grant ${grant.permissionKey} at scope ${grant.scope}`,
        );
      }
    }
  }

  async listTeams(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT t.id, t.name, t.description,
                COALESCE(array_agg(tm.user_id) FILTER (WHERE tm.user_id IS NOT NULL), '{}') AS member_ids
         FROM teams t
         LEFT JOIN team_members tm ON tm.tenant_id = t.tenant_id AND tm.team_id = t.id
         WHERE t.tenant_id = $1
         GROUP BY t.id
         ORDER BY t.name ASC`,
        [ctx.tenantId],
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        memberIds: r.member_ids,
      }));
    });
  }

  async createTeam(ctx: RequestContext, input: { name: string; description?: string | null | undefined; memberIds?: string[] | undefined }) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO teams (tenant_id, name, description) VALUES ($1, $2, $3) RETURNING id`,
        [ctx.tenantId, input.name, input.description ?? null],
      );
      const id = rows[0]!.id;
      for (const userId of input.memberIds ?? []) {
        await client.query(
          `INSERT INTO team_members (tenant_id, team_id, user_id) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [ctx.tenantId, id, userId],
        );
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.team.create",
        entityType: "team",
        entityId: id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, name: input.name, description: input.description ?? null, memberIds: input.memberIds ?? [] };
    });
  }

  async updateTeam(
    ctx: RequestContext,
    teamId: string,
    input: { name?: string | undefined; description?: string | null | undefined; memberIds?: string[] | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await client.query(`SELECT id, name, description FROM teams WHERE tenant_id = $1 AND id = $2`, [
        ctx.tenantId,
        teamId,
      ]);
      if (!existing.rows[0]) throw new AppError(404, "NOT_FOUND", "Team not found");
      await client.query(
        `UPDATE teams SET name = COALESCE($3, name), description = COALESCE($4, description)
         WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, teamId, input.name ?? null, input.description === undefined ? null : input.description],
      );
      if (input.memberIds) {
        await client.query(`DELETE FROM team_members WHERE tenant_id = $1 AND team_id = $2`, [ctx.tenantId, teamId]);
        for (const userId of input.memberIds) {
          await client.query(
            `INSERT INTO team_members (tenant_id, team_id, user_id) VALUES ($1, $2, $3)`,
            [ctx.tenantId, teamId, userId],
          );
        }
      }
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "rbac.team.update",
        entityType: "team",
        entityId: teamId,
        beforeState: existing.rows[0],
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id: teamId, updated: true };
    });
  }

  private assertNoFieldEscalation(
    ctx: RequestContext,
    fields: readonly { entityKey: string; fieldKey: string; access: keyof typeof ACCESS_RANK }[],
  ): void {
    if (ctx.effectivePermissions?.isOwner) {
      return;
    }
    for (const field of fields) {
      if (field.access === "hidden") continue;
      const actorAccess =
        ctx.effectivePermissions?.fields.get(field.entityKey)?.get(field.fieldKey) ??
        (ctx.customerId !== null ? "hidden" : "write");
      if (ACCESS_RANK[field.access] > ACCESS_RANK[actorAccess]) {
        throw new AppError(
          403,
          "PRIVILEGE_ESCALATION",
          `Cannot grant ${field.access} on ${field.entityKey}.${field.fieldKey}`,
        );
      }
    }
  }
}

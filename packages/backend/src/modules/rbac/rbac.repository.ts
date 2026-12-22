import {
  type FieldAccess,
  type RbacScope,
  type RoleInput,
} from "@dynamic-crm/shared-types";
import type { PoolClient } from "pg";

export interface RoleRecord {
  id: string;
  tenantId: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isOwner: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoleGrantRecord {
  permissionKey: string;
  scope: RbacScope;
  requireRecentMfa: boolean;
}

export interface FieldPermissionRecord {
  entityKey: string;
  fieldKey: string;
  access: FieldAccess;
}

export interface UserSummaryRecord {
  id: string;
  tenantId: string;
  email: string;
  fullName: string;
  status: "invited" | "active" | "disabled";
  customerId: string | null;
  mfaEnabled: boolean;
  roleIds: string[];
  teamIds: string[];
  createdAt: string;
}

export async function loadRolesForEvaluation(
  client: PoolClient,
  tenantId: string,
  roleIds: readonly string[],
): Promise<RoleInput[]> {
  if (roleIds.length === 0) {
    return [];
  }

  const rolesRes = await client.query<{ id: string; is_owner: boolean }>(
    `SELECT id, is_owner FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, roleIds],
  );

  const grantsRes = await client.query<{
    role_id: string;
    permission_key: string;
    scope: RbacScope;
    require_recent_mfa: boolean;
  }>(
    `SELECT role_id, permission_key, scope, require_recent_mfa
     FROM role_permissions
     WHERE tenant_id = $1 AND role_id = ANY($2::uuid[])`,
    [tenantId, roleIds],
  );

  const fieldsRes = await client.query<{
    role_id: string;
    entity_key: string;
    field_key: string;
    access: FieldAccess;
  }>(
    `SELECT role_id, entity_key, field_key, access
     FROM field_permissions
     WHERE tenant_id = $1 AND role_id = ANY($2::uuid[])`,
    [tenantId, roleIds],
  );

  return rolesRes.rows.map((role) => ({
    isOwner: role.is_owner,
    grants: grantsRes.rows
      .filter((g) => g.role_id === role.id)
      .map((g) => ({
        permissionKey: g.permission_key,
        scope: g.scope,
        requireRecentMfa: g.require_recent_mfa,
      })),
    fields: fieldsRes.rows
      .filter((f) => f.role_id === role.id)
      .map((f) => ({
        entityKey: f.entity_key,
        fieldKey: f.field_key,
        access: f.access,
      })),
  }));
}

export async function listRoles(client: PoolClient, tenantId: string): Promise<RoleRecord[]> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    name: string;
    description: string | null;
    is_system: boolean;
    is_owner: boolean;
    revision: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, tenant_id, key, name, description, is_system, is_owner, revision, created_at, updated_at
     FROM roles
     WHERE tenant_id = $1
     ORDER BY is_owner DESC, is_system DESC, name ASC`,
    [tenantId],
  );

  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    name: r.name,
    description: r.description,
    isSystem: r.is_system,
    isOwner: r.is_owner,
    revision: Number(r.revision),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function getRoleById(
  client: PoolClient,
  tenantId: string,
  roleId: string,
): Promise<{ role: RoleRecord; grants: RoleGrantRecord[]; fields: FieldPermissionRecord[] } | null> {
  const roleRes = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    name: string;
    description: string | null;
    is_system: boolean;
    is_owner: boolean;
    revision: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, tenant_id, key, name, description, is_system, is_owner, revision, created_at, updated_at
     FROM roles
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, roleId],
  );

  const row = roleRes.rows[0];
  if (!row) {
    return null;
  }

  const grantsRes = await client.query<{
    permission_key: string;
    scope: RbacScope;
    require_recent_mfa: boolean;
  }>(
    `SELECT permission_key, scope, require_recent_mfa
     FROM role_permissions
     WHERE tenant_id = $1 AND role_id = $2
     ORDER BY permission_key`,
    [tenantId, roleId],
  );

  const fieldsRes = await client.query<{
    entity_key: string;
    field_key: string;
    access: FieldAccess;
  }>(
    `SELECT entity_key, field_key, access
     FROM field_permissions
     WHERE tenant_id = $1 AND role_id = $2
     ORDER BY entity_key, field_key`,
    [tenantId, roleId],
  );

  return {
    role: {
      id: row.id,
      tenantId: row.tenant_id,
      key: row.key,
      name: row.name,
      description: row.description,
      isSystem: row.is_system,
      isOwner: row.is_owner,
      revision: Number(row.revision),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    },
    grants: grantsRes.rows.map((g) => ({
      permissionKey: g.permission_key,
      scope: g.scope,
      requireRecentMfa: g.require_recent_mfa,
    })),
    fields: fieldsRes.rows.map((f) => ({
      entityKey: f.entity_key,
      fieldKey: f.field_key,
      access: f.access,
    })),
  };
}

export async function insertRole(
  client: PoolClient,
  input: { tenantId: string; key: string; name: string; description: string | null },
): Promise<RoleRecord> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    name: string;
    description: string | null;
    is_system: boolean;
    is_owner: boolean;
    revision: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO roles (tenant_id, key, name, description)
     VALUES ($1, $2, $3, $4)
     RETURNING id, tenant_id, key, name, description, is_system, is_owner, revision, created_at, updated_at`,
    [input.tenantId, input.key, input.name, input.description],
  );
  const r = rows[0]!;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    name: r.name,
    description: r.description,
    isSystem: r.is_system,
    isOwner: r.is_owner,
    revision: Number(r.revision),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function updateRoleMeta(
  client: PoolClient,
  tenantId: string,
  roleId: string,
  patch: { name?: string | undefined; description?: string | null | undefined },
): Promise<RoleRecord | null> {
  const sets: string[] = [];
  const params: unknown[] = [tenantId, roleId];
  if (patch.name !== undefined) {
    params.push(patch.name);
    sets.push(`name = $${params.length}`);
  }
  if (patch.description !== undefined) {
    params.push(patch.description);
    sets.push(`description = $${params.length}`);
  }
  if (sets.length === 0) {
    const existing = await getRoleById(client, tenantId, roleId);
    return existing?.role ?? null;
  }

  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    key: string;
    name: string;
    description: string | null;
    is_system: boolean;
    is_owner: boolean;
    revision: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE roles SET ${sets.join(", ")}
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, tenant_id, key, name, description, is_system, is_owner, revision, created_at, updated_at`,
    params,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    tenantId: r.tenant_id,
    key: r.key,
    name: r.name,
    description: r.description,
    isSystem: r.is_system,
    isOwner: r.is_owner,
    revision: Number(r.revision),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function deleteRole(
  client: PoolClient,
  tenantId: string,
  roleId: string,
): Promise<boolean> {
  const res = await client.query(
    "DELETE FROM roles WHERE tenant_id = $1 AND id = $2 AND is_system = false",
    [tenantId, roleId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function replaceRolePermissions(
  client: PoolClient,
  tenantId: string,
  roleId: string,
  grants: readonly RoleGrantRecord[],
): Promise<void> {
  await client.query("DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2", [
    tenantId,
    roleId,
  ]);

  for (const grant of grants) {
    await client.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_key, scope, require_recent_mfa)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, roleId, grant.permissionKey, grant.scope, grant.requireRecentMfa],
    );
  }
}

export async function replaceFieldPermissions(
  client: PoolClient,
  tenantId: string,
  roleId: string,
  fields: readonly FieldPermissionRecord[],
): Promise<void> {
  await client.query("DELETE FROM field_permissions WHERE tenant_id = $1 AND role_id = $2", [
    tenantId,
    roleId,
  ]);

  for (const field of fields) {
    await client.query(
      `INSERT INTO field_permissions (tenant_id, role_id, entity_key, field_key, access)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, roleId, field.entityKey, field.fieldKey, field.access],
    );
  }
}

export async function listUsers(client: PoolClient, tenantId: string): Promise<UserSummaryRecord[]> {
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    email: string;
    full_name: string;
    status: "invited" | "active" | "disabled";
    customer_id: string | null;
    mfa_enabled: boolean;
    role_ids: string[] | null;
    team_ids: string[] | null;
    created_at: Date;
  }>(
    `SELECT u.id, u.tenant_id, u.email::text AS email, u.full_name, u.status, u.customer_id, u.mfa_enabled,
            COALESCE(array_agg(DISTINCT ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), ARRAY[]::uuid[]) AS role_ids,
            COALESCE(array_agg(DISTINCT tm.team_id) FILTER (WHERE tm.team_id IS NOT NULL), ARRAY[]::uuid[]) AS team_ids,
            u.created_at
     FROM users AS u
     LEFT JOIN user_roles AS ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
     LEFT JOIN team_members AS tm ON tm.user_id = u.id AND tm.tenant_id = u.tenant_id
     WHERE u.tenant_id = $1
     GROUP BY u.id
     ORDER BY u.full_name ASC`,
    [tenantId],
  );

  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    email: r.email,
    fullName: r.full_name,
    status: r.status,
    customerId: r.customer_id,
    mfaEnabled: r.mfa_enabled,
    roleIds: r.role_ids ?? [],
    teamIds: r.team_ids ?? [],
    createdAt: r.created_at.toISOString(),
  }));
}

export async function countActiveOwnersExcluding(
  client: PoolClient,
  tenantId: string,
  excludeUserId: string,
): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT count(DISTINCT ur.user_id)::text AS count
     FROM user_roles AS ur
     JOIN roles AS r ON r.id = ur.role_id
     JOIN users AS u ON u.id = ur.user_id
     WHERE ur.tenant_id = $1
       AND r.is_owner = true
       AND u.status = 'active'
       AND u.id <> $2`,
    [tenantId, excludeUserId],
  );
  return Number(rows[0]?.count ?? 0);
}

export async function getUserRoles(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ role_id: string }>(
    "SELECT role_id FROM user_roles WHERE tenant_id = $1 AND user_id = $2",
    [tenantId, userId],
  );
  return rows.map((r) => r.role_id);
}

export async function replaceUserRoles(
  client: PoolClient,
  tenantId: string,
  userId: string,
  roleIds: readonly string[],
): Promise<void> {
  const existing = await getUserRoles(client, tenantId, userId);
  const targetSet = new Set(roleIds);

  for (const oldRoleId of existing) {
    if (!targetSet.has(oldRoleId)) {
      await client.query(
        "DELETE FROM user_roles WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3",
        [tenantId, userId, oldRoleId],
      );
    }
  }

  for (const newRoleId of targetSet) {
    await client.query(
      `INSERT INTO user_roles (tenant_id, user_id, role_id)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [tenantId, userId, newRoleId],
    );
  }
}

export async function emitRbacInvalidated(
  client: PoolClient,
  tenantId: string,
  roleId: string,
): Promise<void> {
  const payload = JSON.stringify({ type: "rbac.invalidated", tenantId, roleId });
  await client.query("SELECT pg_notify('dynamic_crm_events', $1)", [payload]);
}

import type { PoolClient } from "pg";
import { redact } from "./redact.js";

export interface AuditWriteInput {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeState: unknown;
  afterState: unknown;
  ip: string | null;
  requestId: string | null;
}

export interface AuditLogRow {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeState: unknown;
  afterState: unknown;
  ip: string | null;
  requestId: string | null;
  createdAt: string;
}

export async function insertAuditLog(client: PoolClient, input: AuditWriteInput): Promise<void> {
  const beforeJson = input.beforeState !== undefined && input.beforeState !== null ? JSON.stringify(redact(input.beforeState)) : null;
  const afterJson = input.afterState !== undefined && input.afterState !== null ? JSON.stringify(redact(input.afterState)) : null;

  await client.query(
    `INSERT INTO audit_logs (
       tenant_id, actor_user_id, action, entity_type, entity_id,
       before_state, after_state, ip, request_id
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::inet, $9)`,
    [
      input.tenantId,
      input.actorUserId,
      input.action,
      input.entityType,
      input.entityId,
      beforeJson,
      afterJson,
      input.ip,
      input.requestId,
    ],
  );
}

export async function listAuditLogs(
  client: PoolClient,
  tenantId: string,
  opts: { limit: number; cursor?: string | undefined; entityType?: string | undefined },
): Promise<{ data: AuditLogRow[]; nextCursor: string | null }> {
  const params: unknown[] = [tenantId];
  const where: string[] = ["tenant_id = $1"];

  if (opts.entityType) {
    params.push(opts.entityType);
    where.push(`entity_type = $${params.length}`);
  }
  if (opts.cursor) {
    params.push(opts.cursor);
    where.push(`created_at < $${params.length}::timestamptz`);
  }

  params.push(opts.limit + 1);
  const { rows } = await client.query<{
    id: string;
    tenant_id: string;
    actor_user_id: string | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    before_state: unknown;
    after_state: unknown;
    ip: string | null;
    request_id: string | null;
    created_at: Date;
  }>(
    `SELECT id, tenant_id, actor_user_id, action, entity_type, entity_id,
            before_state, after_state, ip::text AS ip, request_id, created_at
     FROM audit_logs
     WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  );

  const hasMore = rows.length > opts.limit;
  const sliced = hasMore ? rows.slice(0, opts.limit) : rows;
  const last = sliced.at(-1);

  return {
    data: sliced.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      actorUserId: r.actor_user_id,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      beforeState: r.before_state,
      afterState: r.after_state,
      ip: r.ip,
      requestId: r.request_id,
      createdAt: r.created_at.toISOString(),
    })),
    nextCursor: hasMore && last ? last.created_at.toISOString() : null,
  };
}

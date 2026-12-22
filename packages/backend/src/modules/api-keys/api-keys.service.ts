import { PERMISSION_KEY_SET } from "@dynamic-crm/shared-types";
import type { Pool } from "pg";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { generateOpaqueToken, sha256Hex } from "../auth/totp.js";

function assertCatalogScopes(scopes: string[]): void {
  for (const scope of scopes) {
    if (!PERMISSION_KEY_SET.has(scope)) {
      throw new AppError(422, "VALIDATION_ERROR", "Unknown API key scope");
    }
  }
}

export class ApiKeysService {
  constructor(private readonly pool: Pool) {}

  async createApiKey(name: string, scopes: string[]) {
    const ctx = requireContext();
    assertCatalogScopes(scopes);
    const rawKey = `dcrm_${generateOpaqueToken(24)}`;
    const keyHash = sha256Hex(rawKey);
    const keyPrefix = rawKey.slice(0, 12);

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO api_keys (tenant_id, name, key_prefix, key_hash, scopes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, key_prefix, scopes, created_at`,
        [ctx.tenantId, name, keyPrefix, keyHash, scopes, ctx.userId],
      );
      return { ...res.rows[0], rawKey };
    });
  }

  async listApiKeys() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, created_at
         FROM api_keys WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async revokeApiKey(id: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
         RETURNING id, revoked_at`,
        [ctx.tenantId, id],
      );
      if (!res.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "API key not found");
      }
      return res.rows[0];
    });
  }

  async verifyApiKey(rawKey: string) {
    const keyHash = sha256Hex(rawKey);
    const res = await this.pool.query<{
      id: string;
      tenant_id: string;
      scopes: string[];
      tenant_status: string;
    }>(`SELECT * FROM lookup_api_key($1)`, [keyHash]);
    const row = res.rows[0];
    if (!row) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid API key");
    }
    if (row.tenant_status !== "active") {
      throw new AppError(403, "TENANT_SUSPENDED", "Tenant is not active");
    }
    await withTenant(this.pool, row.tenant_id, async (client) => {
      await client.query(`UPDATE api_keys SET last_used_at = now() WHERE tenant_id = $1 AND id = $2`, [
        row.tenant_id,
        row.id,
      ]);
    });
    return row;
  }

  async listPersonalTokens() {
    const ctx = requireContext();
    if (!ctx.userId) throw new AppError(401, "UNAUTHENTICATED", "User session required");
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, created_at
         FROM api_keys
         WHERE tenant_id = $1 AND created_by = $2
         ORDER BY created_at DESC`,
        [ctx.tenantId, ctx.userId],
      );
      return res.rows;
    });
  }

  async createPersonalToken(name: string, scopes: string[]) {
    const ctx = requireContext();
    if (!ctx.userId) throw new AppError(401, "UNAUTHENTICATED", "User session required");
    return this.createApiKey(name, scopes);
  }

  async revokePersonalToken(id: string) {
    const ctx = requireContext();
    if (!ctx.userId) throw new AppError(401, "UNAUTHENTICATED", "User session required");
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE api_keys SET revoked_at = now()
         WHERE tenant_id = $1 AND id = $2 AND created_by = $3 AND revoked_at IS NULL
         RETURNING id, revoked_at`,
        [ctx.tenantId, id, ctx.userId],
      );
      if (!res.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "API token not found");
      }
      return res.rows[0];
    });
  }

  async listNotifications() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, kind, title, body, link_path, read_at, created_at
         FROM notifications
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 100`,
        [ctx.tenantId, ctx.userId],
      );
      return res.rows;
    });
  }

  async listNotificationPreferences() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT event_type, email_enabled, in_app_enabled, updated_at
         FROM user_notification_preferences
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY event_type ASC`,
        [ctx.tenantId, ctx.userId],
      );
      return res.rows;
    });
  }

  async upsertNotificationPreference(input: {
    eventType: string;
    emailEnabled: boolean;
    inAppEnabled: boolean;
  }) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO user_notification_preferences (tenant_id, user_id, event_type, email_enabled, in_app_enabled)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, user_id, event_type)
         DO UPDATE SET email_enabled = EXCLUDED.email_enabled, in_app_enabled = EXCLUDED.in_app_enabled
         RETURNING event_type, email_enabled, in_app_enabled, updated_at`,
        [ctx.tenantId, ctx.userId, input.eventType, input.emailEnabled, input.inAppEnabled],
      );
      return res.rows[0];
    });
  }
}

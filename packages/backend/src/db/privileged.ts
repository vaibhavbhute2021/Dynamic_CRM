import type { Pool } from "pg";

export interface UserLoginLookupRow {
  id: string;
  tenant_id: string;
  customer_id: string | null;
  password_hash: string;
  status: "invited" | "active" | "disabled";
  full_name: string;
  token_version: number;
  mfa_enabled: boolean;
  failed_login_count: number;
  locked_until: Date | null;
  tenant_status: "provisioning" | "active" | "suspended" | "cancelled";
  mfa_required: boolean;
}

export interface SessionLoadRow {
  id: string;
  tenant_id: string;
  customer_id: string | null;
  status: "invited" | "active" | "disabled";
  token_version: number;
  tenant_status: "provisioning" | "active" | "suspended" | "cancelled";
  roles_revision: string;
  role_ids: string[];
  team_ids: string[];
}

export interface RefreshTokenLookupRow {
  id: string;
  tenant_id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
}

export interface AuthTokenLookupRow {
  id: string;
  tenant_id: string;
  user_id: string;
  expires_at: Date;
  consumed_at: Date | null;
}

/**
 * Privileged SECURITY DEFINER function wrappers and non-tenant system table access.
 * Every cross-tenant call here MUST correspond to docs/03_DATABASE_SCHEMA.md §7.
 */
export async function lookupUserByEmail(
  pool: Pool,
  email: string,
): Promise<UserLoginLookupRow | null> {
  const { rows } = await pool.query<UserLoginLookupRow>(
    "SELECT * FROM lookup_user_by_email($1)",
    [email],
  );
  return rows[0] ?? null;
}

export async function loadSession(pool: Pool, userId: string): Promise<SessionLoadRow | null> {
  const { rows } = await pool.query<SessionLoadRow>("SELECT * FROM load_session($1)", [userId]);
  return rows[0] ?? null;
}

export async function lookupRefreshToken(
  pool: Pool,
  tokenHash: string,
): Promise<RefreshTokenLookupRow | null> {
  const { rows } = await pool.query<RefreshTokenLookupRow>(
    "SELECT * FROM lookup_refresh_token($1)",
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function lookupAuthToken(
  pool: Pool,
  tokenHash: string,
  purpose: "email_verify" | "password_reset" | "invite",
): Promise<AuthTokenLookupRow | null> {
  const { rows } = await pool.query<AuthTokenLookupRow>(
    "SELECT * FROM lookup_auth_token($1, $2)",
    [tokenHash, purpose],
  );
  return rows[0] ?? null;
}

export async function isEmailSuppressed(pool: Pool, email: string): Promise<boolean> {
  const { rows } = await pool.query<{ is_email_suppressed: boolean }>(
    "SELECT is_email_suppressed($1)",
    [email],
  );
  return rows[0]?.is_email_suppressed ?? false;
}

export async function lookupActiveTenantBySlug(pool: Pool, slug: string): Promise<string | null> {
  const { rows } = await pool.query<{ lookup_active_tenant_by_slug: string | null }>(
    "SELECT lookup_active_tenant_by_slug($1)",
    [slug],
  );
  return rows[0]?.lookup_active_tenant_by_slug ?? null;
}

export async function purgeRateLimitBuckets(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ purge_rate_limit_buckets: string }>(
    "SELECT purge_rate_limit_buckets()",
  );
  return Number(rows[0]?.purge_rate_limit_buckets ?? 0);
}

export async function consumeRateLimitBucket(
  pool: Pool,
  bucketKey: string,
  windowSeconds: number,
  maxHits: number,
): Promise<{ allowed: boolean; count: number; retryAfterSeconds: number }> {
  const { rows } = await pool.query<{ hit_count: number; expires_at: Date }>(
    `INSERT INTO rate_limit_buckets (bucket_key, window_start, hit_count, expires_at)
     VALUES ($1, now(), 1, now() + make_interval(secs => $2))
     ON CONFLICT (bucket_key) DO UPDATE
       SET window_start = CASE
             WHEN rate_limit_buckets.expires_at <= now() THEN now()
             ELSE rate_limit_buckets.window_start
           END,
           hit_count = CASE
             WHEN rate_limit_buckets.expires_at <= now() THEN 1
             ELSE rate_limit_buckets.hit_count + 1
           END,
           expires_at = CASE
             WHEN rate_limit_buckets.expires_at <= now() THEN now() + make_interval(secs => $2)
             ELSE rate_limit_buckets.expires_at
           END
     RETURNING hit_count, expires_at`,
    [bucketKey, windowSeconds],
  );

  const row = rows[0];
  if (!row) {
    return { allowed: true, count: 1, retryAfterSeconds: 0 };
  }
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((row.expires_at.getTime() - Date.now()) / 1000),
  );
  return {
    allowed: row.hit_count <= maxHits,
    count: row.hit_count,
    retryAfterSeconds,
  };
}

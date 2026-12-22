import type { Pool } from "pg";

export interface RoleCheckResult {
  currentUser: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
}

/**
 * Verifies the runtime database connection does NOT run as a superuser or with BYPASSRLS.
 * Required by NFR-01 and docs/02_ARCHITECTURE.md §3.3.
 */
export async function assertNonPrivilegedDbRole(pool: Pool): Promise<RoleCheckResult> {
  const { rows } = await pool.query<{
    current_user: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT current_user, rolsuper, rolbypassrls
     FROM pg_roles
     WHERE rolname = current_user`,
  );

  const row = rows[0];
  if (!row) {
    throw new Error("Boot check failed: unable to inspect current_user in pg_roles");
  }
  if (row.rolsuper || row.rolbypassrls) {
    throw new Error(
      `Refusing to boot: database role "${row.current_user}" has privileged attributes (rolsuper=${String(row.rolsuper)}, rolbypassrls=${String(row.rolbypassrls)})`,
    );
  }

  return {
    currentUser: row.current_user,
    rolsuper: row.rolsuper,
    rolbypassrls: row.rolbypassrls,
  };
}

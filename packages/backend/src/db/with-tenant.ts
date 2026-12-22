import type { Pool, PoolClient } from "pg";

/**
 * Executes a single transaction scoped to `tenantId` via transaction-local `set_config`.
 * The 3rd argument MUST remain `true` so the setting cannot leak across pooled connections.
 */
export async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Connection is discarded on release if rollback fails.
    }
    throw error;
  } finally {
    client.release();
  }
}

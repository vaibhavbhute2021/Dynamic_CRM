import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

export async function query<T extends QueryResultRow>(
  client: PoolClient,
  text: string,
  params: readonly unknown[] = [],
): Promise<QueryResult<T>> {
  return client.query<T>(text, [...params]);
}

export async function pingDatabase(pool: Pool): Promise<boolean> {
  const res = await pool.query<{ ok: number }>("SELECT 1 AS ok");
  return res.rows[0]?.ok === 1;
}

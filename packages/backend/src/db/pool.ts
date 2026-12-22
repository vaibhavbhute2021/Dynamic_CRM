import pg, { type Pool } from "pg";

export function createRuntimePool(connectionString: string): Pool {
  return new pg.Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

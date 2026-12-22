import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import PgBoss from "pg-boss";

const { Client } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../../migrations");

function withDatabaseName(connectionString: string, dbName: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${dbName}`;
  return url.toString();
}

export async function runMigrations(options: {
  migrationUrl: string;
  runtimePassword?: string;
}): Promise<string[]> {
  const targetUrl = new URL(options.migrationUrl);
  const targetDb = targetUrl.pathname.replace(/^\//, "") || "dynamic_crm";
  const adminClient = new Client({
    connectionString: withDatabaseName(options.migrationUrl, "postgres"),
  });

  await adminClient.connect();
  try {
    const rolesCheck = await adminClient.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('dynamic_crm_migrator', 'dynamic_crm_runtime')",
    );
    const existingRoles = new Set(rolesCheck.rows.map((r) => r.rolname));
    if (!existingRoles.has("dynamic_crm_migrator")) {
      await adminClient.query("CREATE ROLE dynamic_crm_migrator NOLOGIN BYPASSRLS");
    }
    if (!existingRoles.has("dynamic_crm_runtime")) {
      await adminClient.query("CREATE ROLE dynamic_crm_runtime NOLOGIN NOBYPASSRLS");
    }
    if (options.runtimePassword) {
      await adminClient.query(
        `ALTER ROLE dynamic_crm_runtime LOGIN PASSWORD '${options.runtimePassword.replace(/'/g, "''")}'`,
      );
    }

    const dbCheck = await adminClient.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname = $1",
      [targetDb],
    );
    if (dbCheck.rowCount === 0) {
      if (!/^[a-zA-Z0-9_]+$/.test(targetDb)) {
        throw new Error(`Unsafe target database name: ${targetDb}`);
      }
      await adminClient.query(`CREATE DATABASE ${targetDb} OWNER dynamic_crm_migrator`);
    }
  } finally {
    await adminClient.end();
  }

  const dbClient = new Client({ connectionString: options.migrationUrl });
  await dbClient.connect();
  const applied: string[] = [];

  try {
    const hasMigrationsTable = await dbClient.query<{ reg: string | null }>(
      "SELECT to_regclass('public.schema_migrations')::text AS reg",
    );
    const appliedSet = new Set<string>();
    if (hasMigrationsTable.rows[0]?.reg) {
      const existing = await dbClient.query<{ filename: string }>(
        "SELECT filename FROM schema_migrations",
      );
      for (const row of existing.rows) {
        appliedSet.add(row.filename);
      }
    }

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql") && f !== "000_roles.sql")
      .sort();

    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      await dbClient.query(sql);
      applied.push(file);
    }

    // Ensure pg-boss queue tables exist and are accessible to dynamic_crm_runtime
    const boss = new PgBoss({
      connectionString: options.migrationUrl,
      schema: "pgboss",
      migrate: true,
    });
    await boss.start();
    await boss.createQueue("email.send");
    await boss.stop({ graceful: false, timeout: 500 });

    await dbClient.query(`
      GRANT ALL PRIVILEGES ON SCHEMA pgboss TO dynamic_crm_runtime;
      GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA pgboss TO dynamic_crm_runtime;
      GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA pgboss TO dynamic_crm_runtime;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO dynamic_crm_runtime;
      DO $$ DECLARE r record; BEGIN
        FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'pgboss' LOOP
          EXECUTE format('ALTER TABLE pgboss.%I OWNER TO dynamic_crm_runtime', r.tablename);
        END LOOP;
      END $$;
    `);
  } finally {
    await dbClient.end();
  }

  return applied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const migrationUrl = process.env["DATABASE_MIGRATION_URL"];
  if (!migrationUrl) {
    console.error("DATABASE_MIGRATION_URL is required to run migrations.");
    process.exit(1);
  }
  let runtimePassword: string | undefined;
  const runtimeUrl = process.env["DATABASE_URL"];
  if (runtimeUrl) {
    const parsed = new URL(runtimeUrl);
    if (parsed.password) {
      runtimePassword = decodeURIComponent(parsed.password);
    }
  }
  const runOpts = runtimePassword ? { migrationUrl, runtimePassword } : { migrationUrl };
  runMigrations(runOpts)
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `Applied migrations: ${applied.join(", ")}`
          : "All migrations already applied.",
      );
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

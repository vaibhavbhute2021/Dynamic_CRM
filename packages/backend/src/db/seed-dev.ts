import pg from "pg";
import { hashPassword } from "../modules/auth/password.js";

const { Client } = pg;

async function main() {
  const migrationUrl = process.env["DATABASE_MIGRATION_URL"];
  if (!migrationUrl) {
    console.error("DATABASE_MIGRATION_URL is required");
    process.exit(1);
  }

  const client = new Client({ connectionString: migrationUrl });
  await client.connect();

  try {
    const email = "admin@demo.local";
    const existing = await client.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [
      email,
    ]);
    if ((existing.rowCount ?? 0) > 0) {
      console.log("Demo tenant already seeded (admin@demo.local / DemoPassword!123).");
      return;
    }

    const passwordHash = await hashPassword("DemoPassword!123");
    const { rows } = await client.query<{ id: string }>(
      "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
      ["Demo Operations", "demo", email, "Demo Owner", passwordHash],
    );
    const tenantId = rows[0]!.id;

    await client.query(
      `INSERT INTO crm_customers (tenant_id, name, status_key, currency_code, timezone)
       VALUES ($1, 'Acme Cloud Pvt Ltd', 'active', 'INR', 'Asia/Kolkata')`,
      [tenantId],
    );

    console.log("Seeded demo tenant:");
    console.log("  Tenant ID:", tenantId);
    console.log("  Email:     admin@demo.local");
    console.log("  Password:  DemoPassword!123");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});

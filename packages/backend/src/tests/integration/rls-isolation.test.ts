import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { assertNonPrivilegedDbRole } from "../../db/boot-check.js";
import { loadSession, lookupUserByEmail } from "../../db/privileged.js";
import { withTenant } from "../../db/with-tenant.js";

const { Pool } = pg;

const RUNTIME_URL = process.env["DATABASE_URL"];
const MIGRATION_URL = process.env["DATABASE_MIGRATION_URL"];

test("RLS isolation, boot assertion, and Phase 1 RBAC triggers on PostgreSQL 17", {
  skip: !RUNTIME_URL || !MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL required" : false,
}, async (t) => {
  const runtimePool = new Pool({ connectionString: RUNTIME_URL });
  const adminPool = new Pool({ connectionString: MIGRATION_URL });

  const suffix = randomUUID().slice(0, 8);
  const slugA = `tenant-a-${suffix}`;
  const slugB = `tenant-b-${suffix}`;
  const emailA = `owner-a-${suffix}@example.com`;
  const emailB = `owner-b-${suffix}@example.com`;
  const dummyHash = "$argon2id$v=19$m=19456,t=2,p=1$abcdefghijklmnop$12345678901234567890123456789012";

  const { rows: provA } = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Tenant Alpha", slugA, emailA, "Owner Alpha", dummyHash],
  );
  const { rows: provB } = await adminPool.query<{ id: string }>(
    "SELECT provision_tenant($1, $2, $3, $4, $5, 'Asia/Kolkata', 'INR') AS id",
    ["Tenant Beta", slugB, emailB, "Owner Beta", dummyHash],
  );
  const tenantA = provA[0]!.id;
  const tenantB = provB[0]!.id;

  const custA = await withTenant(runtimePool, tenantA, async (client) => {
    const res = await client.query<{ id: string }>(
      `INSERT INTO crm_customers (tenant_id, name, status_key, currency_code, timezone)
       VALUES ($1, 'Alpha Customer', 'active', 'INR', 'Asia/Kolkata')
       RETURNING id`,
      [tenantA],
    );
    return res.rows[0]!.id;
  });

  await withTenant(runtimePool, tenantB, async (client) => {
    await client.query(
      `INSERT INTO crm_customers (tenant_id, name, status_key, currency_code, timezone)
       VALUES ($1, 'Beta Customer', 'active', 'INR', 'Asia/Kolkata')`,
      [tenantB],
    );
    await client.query(
      `INSERT INTO telemetry_metrics (tenant_id, node_id, metric_name, recorded_at, value)
       VALUES ($1, $2, 'cpu.util_pct', now(), 42.5)`,
      [tenantB, randomUUID()],
    );
  });

  t.after(async () => {
    await runtimePool.end();
    await adminPool.end();
  });

  await t.test("NFR-01 boot assertion refuses superuser/BYPASSRLS and accepts runtime role", async () => {
    await assert.rejects(() => assertNonPrivilegedDbRole(adminPool), /Refusing to boot/);
    const check = await assertNonPrivilegedDbRole(runtimePool);
    assert.equal(check.currentUser, "dynamic_crm_runtime");
    assert.equal(check.rolsuper, false);
    assert.equal(check.rolbypassrls, false);
  });

  await t.test("runtime role cannot execute provision_tenant", async () => {
    await assert.rejects(
      () =>
        runtimePool.query(
          "SELECT provision_tenant('X', 'x-slug', 'x@example.com', 'X', $1, 'UTC', 'USD')",
          [dummyHash],
        ),
      /permission denied/i,
    );
  });

  await t.test("queries without app.tenant_id fail closed (zero rows and write rejected)", async () => {
    const custRes = await runtimePool.query("SELECT id FROM crm_customers");
    assert.equal(custRes.rowCount, 0);

    const roleRes = await runtimePool.query("SELECT id FROM roles");
    assert.equal(roleRes.rowCount, 0);

    const metricRes = await runtimePool.query("SELECT metric_name FROM telemetry_metrics");
    assert.equal(metricRes.rowCount, 0);

    await assert.rejects(
      () =>
        runtimePool.query(
          `INSERT INTO crm_customers (tenant_id, name, status_key)
           VALUES ($1, 'Forged', 'active')`,
          [tenantA],
        ),
      /row-level security/i,
    );
  });

  await t.test("AC-01 tenant A session cannot read or insert tenant B rows across core and RBAC tables", async () => {
    await withTenant(runtimePool, tenantA, async (client) => {
      const customers = await client.query<{ id: string }>("SELECT id FROM crm_customers");
      assert.deepEqual(
        customers.rows.map((r) => r.id),
        [custA],
      );

      const roles = await client.query<{ tenant_id: string; key: string }>(
        "SELECT tenant_id, key FROM roles",
      );
      assert.equal(roles.rowCount, 1);
      assert.equal(roles.rows[0]!.tenant_id, tenantA);
      assert.equal(roles.rows[0]!.key, "owner");

      const metrics = await client.query("SELECT metric_name FROM telemetry_metrics");
      assert.equal(metrics.rowCount, 0);
    });

    await withTenant(runtimePool, tenantA, async (client) => {
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO crm_customers (tenant_id, name, status_key)
             VALUES ($1, 'Cross-tenant leak', 'active')`,
            [tenantB],
          ),
        /row-level security/i,
      );
    });

    await withTenant(runtimePool, tenantA, async (client) => {
      await assert.rejects(
        () =>
          client.query("UPDATE crm_customers SET tenant_id = $1 WHERE id = $2", [tenantB, custA]),
        /tenant_id is immutable/i,
      );
    });
  });

  await t.test("SECURITY DEFINER lookup_user_by_email & load_session return v1.1 RBAC state", async () => {
    const user = await lookupUserByEmail(runtimePool, emailA);
    assert.ok(user);
    assert.equal(user.tenant_id, tenantA);
    assert.equal(user.tenant_status, "active");

    const session = await loadSession(runtimePool, user.id);
    assert.ok(session);
    assert.equal(session.tenant_id, tenantA);
    assert.equal(session.role_ids.length, 1);
    assert.equal(Number(session.roles_revision), 1);
  });

  await t.test("user_roles_last_owner_guard blocks removing the last active owner", async () => {
    await withTenant(runtimePool, tenantA, async (client) => {
      await assert.rejects(
        () => client.query("DELETE FROM user_roles WHERE tenant_id = $1", [tenantA]),
        /cannot remove the last active owner/i,
      );
    });
  });
});

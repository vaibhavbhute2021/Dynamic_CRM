# Dynamic CRM — Database Schema (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Audience | Engineering and AI implementation agents |
| Governs | Tables, constraints, indexes, row-level security, migration order, and privileged functions |

Behavior is defined in [01_PRD.md](01_PRD.md). The process that uses this schema is defined in [02_ARCHITECTURE.md](02_ARCHITECTURE.md). Custom-attribute validation and JSONB query shapes are defined in [04_DYNAMIC_ENGINE.md](04_DYNAMIC_ENGINE.md).

The executable migrations are:

| File | Transaction | Purpose |
| --- | --- | --- |
| [sql/000_roles.sql](sql/000_roles.sql) | No. `CREATE ROLE` cannot run inside a transaction. | `dynamic_crm_migrator` (`BYPASSRLS`) and `dynamic_crm_runtime` (`NOBYPASSRLS`). Both are `NOLOGIN` until the deployment runbook sets a password. |
| [sql/001_core.sql](sql/001_core.sql) | Single transaction. | Extensions, types, tables, indexes, triggers, RLS, privileged functions, grants. |
| [sql/002_timescale.sql](sql/002_timescale.sql) | No surrounding transaction. | Hypertable, compression, retention, one-minute continuous aggregate. Production path. |
| [sql/003_native_partition.sql](sql/003_native_partition.sql) | Replacement, not an addition. | Monthly declarative partitions when TimescaleDB cannot be installed. Do not combine with `002`. |

Apply order for production (**AWS Lightsail Managed PostgreSQL 17**):

```bash
psql -d postgres -v ON_ERROR_STOP=1 -f docs/sql/000_roles.sql
psql -d postgres -c "CREATE DATABASE dynamic_crm OWNER dynamic_crm_migrator;"
psql -d dynamic_crm -v ON_ERROR_STOP=1 -f docs/sql/001_core.sql
# Note: On Lightsail Managed PostgreSQL (no TimescaleDB), replace telemetry_metrics
# with 003_native_partition.sql BEFORE loading metric data, and omit 002_timescale.sql.
# Then apply v1.1 phase migrations in order:
# 004_phase1_rbac_auth.sql -> 005_phase2_crm_metadata.sql -> 006_phase3_orders_inventory.sql
# -> 007_phase4_platform_billing.sql -> 008_phase5_automation_webhooks.sql -> 009_phase6_reporting.sql
```

The database name is `dynamic_crm`. `001_core.sql` grants `CONNECT` on that name.

Deployment runbook, after the files above, and not committed with a password:

```sql
ALTER ROLE dynamic_crm_runtime LOGIN PASSWORD '...';
ALTER ROLE dynamic_crm_migrator LOGIN PASSWORD '...';
```

The API receives only the runtime URL. The migration job receives only the migrator URL.

## 1. Verification

`000_roles.sql` and `001_core.sql` were applied on PostgreSQL 16.15. The script uses no PostgreSQL 17-only syntax; PostgreSQL 17 remains the production target. The checks that passed:

- `provision_tenant` created two tenants, each with 23 statuses, the default transitions, a business-hours SLA, two SSL alert rules, and four role layouts (the owner layout has 8 widgets).
- A business-hours window that ends before it starts was rejected by `business_hours_valid`.
- A transition out of the terminal opportunity status `won` was rejected.
- A `block_hours` order committed without a line failed at `COMMIT` with `block_hours orders require exactly one line`. An order committed with exactly one `block_hours` line succeeded.
- A hardware line without a procurement status was rejected. A license line in `to_order` was accepted.
- Changing a custom field's `data_type` was rejected as immutable, and `entity_schema_revisions` advanced for `crm_customer`.
- A ticket whose customer belonged to another tenant was rejected.
- `claim_due_probes` returned the due HTTP node. `claim_stale_heartbeats` returned the stale heartbeat node.
- Eight GIN indexes exist, one on every `custom_attributes` column. Twenty-six tenant-owned tables have row-level security enabled and forced.
- As `dynamic_crm_runtime`, `crm_customers` and `telemetry_metrics` returned zero rows before `app.tenant_id` was set. With the setting, each statement returned only that tenant's rows. An insert of the other tenant's id failed the `WITH CHECK` policy.
- `provision_tenant` is not executable by the runtime role.

`002_timescale.sql` was not executed in this environment. TimescaleDB is not packaged here. The script follows the TimescaleDB 2.17 classic signatures: `create_hypertable(relation, time_column_name, chunk_time_interval => ...)`, compression and retention policies, and a continuous aggregate created `WITH NO DATA`.

## 2. Conventions

- Primary keys are `uuid` from `gen_random_uuid()`.
- Tenant-owned tables have `tenant_id uuid NOT NULL` referencing `tenants(id) ON DELETE RESTRICT`. A tenant is cancelled by status, not by a cascading delete.
- Instants are `timestamptz` (UTC). Calendar dates are `date`.
- Relational money is `bigint` minor units plus `char(3)` currency. Hours are `numeric`. Metric samples are `double precision` because they are measurements, not money.
- Live business rows use `deleted_at`. Partial unique indexes ignore soft-deleted rows so a slug or email can be reused.
- `custom_attributes jsonb NOT NULL DEFAULT '{}'` is an object of at most 16 KiB of text. The dynamic engine is the authority for keys. The database keeps the document well-formed.
- `updated_at` is maintained by `set_updated_at`. `tenant_id` cannot change; `reject_tenant_id_change` raises if an update touches it.
- Status values that a tenant can edit are `text` keys into `status_definitions`. Closed product sets (roles, check types, priorities, metric comparators) are PostgreSQL enums.
- Foreign keys are indexed. PostgreSQL does not create those indexes itself.
- The runtime role has `SELECT`, `INSERT`, `UPDATE`, `DELETE` on tenant tables, with `UPDATE` and `DELETE` revoked on `audit_logs` and `ingest_receipts`.

`tenants` is the only business table without `tenant_id`. It is not covered by RLS. The application reads it through `provision_tenant` and `list_active_tenant_ids`, not through a tenant-scoped repository.

## 3. Logical model

```
tenants
  ├── users ──── refresh_tokens
  │     └── customer_id ──► crm_customers   (client_viewer only)
  ├── status_definitions ── status_transitions
  ├── escalation_policies
  ├── custom_entity_definitions ── custom_field_definitions
  │                              └── custom_records
  ├── entity_schema_revisions
  ├── crm_customers ── crm_contacts
  │       ├── crm_opportunities
  │       ├── sla_contracts
  │       ├── crm_orders ── crm_order_lines
  │       ├── monitored_nodes ── ingest_credentials
  │       │                  └── telemetry_metrics   (no FK; see section 6)
  │       └── crm_tickets ── ticket_comments
  ├── alert_rules ── alert_incidents ── notification_intents
  ├── dashboard_layouts
  ├── audit_logs
  └── ingest_receipts
```

`schema_migrations` records applied filenames. It has no `tenant_id`. The runtime role has no privileges on it.

## 4. Tables that the product contract depends on

Column-level rules live in `001_core.sql`. This section is the map from requirement to table.

### 4.1 `tenants` and `users`

`tenants` holds the MSP: `name`, globally unique `slug` (lowercase, 3–48 characters), `status` (`provisioning`, `active`, `suspended`, `cancelled`), billing contact, address object, IANA `timezone`, and ISO `currency_code`.

`users` holds one login. `email` is globally unique so authentication does not ask for a tenant. `password_hash` must be at least 50 characters, which rejects a raw password. `token_version` increments to revoke access tokens. `role` is the enum from the PRD matrix. `customer_id` is required for `client_viewer` and forbidden for every other role; `users_customer_scope_check` enforces both the presence rule and same-tenant membership.

`refresh_tokens` stores the SHA-256 of the refresh token, a `family_id` for reuse detection, `expires_at`, `revoked_at`, and `replaced_by`.

### 4.2 Status lifecycles

`status_definitions` is unique on `(tenant_id, entity_type, key)`. A partial unique index allows one live initial status per entity. `pauses_sla` may be true only for `crm_ticket`.

`status_transitions` references both ends of that unique key. `status_transition_terminal_check` rejects an outbound transition from a terminal status unless the entity is `crm_ticket` and the destination is `in_progress` (reopen). `client_allowed` marks the two default reopen transitions.

`provision_tenant` inserts the default statuses and transitions from FR-CRM-01, FR-CRM-03, FR-CRM-04, and FR-CRM-07.

### 4.3 Dynamic configuration

`custom_entity_definitions` is capped at 20 live entities per tenant. The key is immutable in practice because a new key is a new entity; archiving frees the partial unique index so the key can be reused.

`custom_field_definitions` stores the metadata compiled by the dynamic engine:

| Column | Rule |
| --- | --- |
| `target_entity` | `crm_customer`, `crm_contact`, `crm_opportunity`, `crm_order`, `crm_order_line`, `crm_ticket`, `monitored_node`, `custom_record` |
| `custom_entity_id` | Required when the target is `custom_record`, otherwise null |
| `key` | `^[a-z][a-z0-9_]{0,39}$`. Immutable. |
| `data_type` | `text`, `number`, `boolean`, `enum`, `date`, `currency`. Immutable. |
| `required`, `exposed_to_client` | Mutable booleans. Client exposure defaults to false. |
| `enum_options` | JSON array. Length 1–100 for `enum`, otherwise empty. |
| `validation` | JSON object. The compiler interprets it. The database checks the shape. |
| `layout` | Object with non-empty `section` and `width` of `half` or `full`. |
| `sort_order` | Ascending form order inside a section. |

Active keys are unique per target. Archived rows stay for history and drop out of the partial unique index. A trigger rejects a 51st active field on the same target. Another trigger rejects a change of key, type, target, or entity.

`entity_schema_revisions` is the cache generation. Field changes bump `crm_customer` or `custom_record:<uuid>`. Status changes bump `status:<entity>`. Alert-rule changes bump `alert_rules`. Custom-entity changes bump `custom_entities`. The API cache key is `(tenant_id, entity_key, revision)`.

`dashboard_layouts` is either a role layout (`user_id` null) or a personal layout (`role` null), never both. At most 8 widgets. Unique among live role layouts and among personal layouts.

`escalation_policies.steps` is a JSON array of 1 to 10 steps. The notifications module validates each step. The database keeps it an array.

### 4.4 CRM

`crm_customers` carries the relational account columns from FR-CRM-01 plus `custom_attributes` and a status key. Slug uniqueness is partial on live rows.

`crm_contacts` enforces one live primary contact per customer and one live email per tenant.

`sla_contracts` stores clock mode, timezone, `business_hours`, `holidays`, and per-priority `targets`. `business_hours_valid` requires weekday keys, non-overlapping half-open `HH:MM` windows in order. `sla_targets_valid` requires all four priorities, integer minutes, and a resolution target at least as long as the response target. One live default per customer, and one live tenant default where `customer_id` is null.

`crm_opportunities` stores pipeline amount as `amount_minor`.

`crm_orders` stores `billing_interval`, term dates, `block_hours_purchased`, `block_hours_consumed`, and `recurring_amount_minor`. Recurring amount is allowed only for `monthly`, `quarterly`, and `annual`. A deferred constraint trigger requires a `block_hours` order to have exactly one line at commit, so the service can insert the order and the line in one transaction.

`crm_order_lines` rejects a currency that differs from the order, a `block_hours` line on any other interval, and a procurement status that does not match the line kind. Hardware and license lines start at a real procurement status. Service and block-hour lines stay `not_required`.

`crm_tickets` holds priority, status, time spent, the optional node and order line, and the SLA clock columns:

| Column | Running clock | Paused clock | No SLA |
| --- | --- | --- | --- |
| `response_due_at`, `resolution_due_at` | set | null | null |
| `response_remaining_seconds`, `resolution_remaining_seconds` | null | remaining whole seconds | null |
| `sla_paused_at` | null | set | null |
| `first_responded_at`, `resolved_at` | set when the event happens | unchanged | unused |
| `response_breached`, `resolution_breached` | sticky flags | sticky flags | false |

`crm_tickets_refs_check` requires the contact, node, order line, and customer-scoped contract to belong to the ticket's customer and tenant. A tenant-default contract (`customer_id` null) may be referenced by any ticket in the tenant.

`ticket_comments` is append-only at the API. Visibility is `internal` or `client`.

### 4.5 Monitoring

`monitored_nodes` stores kind, check type, target, interval (15–86400 seconds), missed-heartbeat threshold (default 3), status, `next_check_at`, `last_seen_at`, `stale_claimed_until`, denormalized `ssl_expires_at`, probe `metadata` (object, max 8 KiB), and `custom_attributes`. `metadata` is operational configuration. API responses include it for `tenant_admin` and `technician` only.

`ingest_credentials` stores the SHA-256 of the bearer token. A null `node_id` is a tenant collector. `revoked_at` hides the credential from `lookup_ingest_credential`.

`telemetry_metrics` is the sample table. The primary key is `(tenant_id, node_id, metric_name, recorded_at)`, which is also the access path for windowed alert queries and the `date_trunc` fallback. There is **no foreign key** to `monitored_nodes` or `tenants`. A foreign key would make every insert take a lock check on the parent, and a Timescale unique constraint must include the partition column anyway. The ingest service resolves the node under RLS before inserting. Percent metrics are constrained to 0–100. NaN and infinities are rejected.

`ingest_receipts` is the idempotency key `(tenant_id, idempotency_key)` with `received_at`. `purge_ingest_receipts` deletes rows older than the supplied interval, which must be at least one hour. The job uses 48 hours.

`alert_rules` scopes by optional `node_id`, `customer_id`, and `node_kind`. A null scope matches every node of that metric in the tenant. The seeded SSL rules set `node_kind = ssl_certificate`.

`alert_incidents` uses partial unique indexes so only one unresolved incident exists per source key:

| Index | Source key |
| --- | --- |
| `alert_incidents_open_rule` | `(tenant_id, rule_id, node_id)` |
| `alert_incidents_open_heartbeat` | `(tenant_id, node_id)` where source is `heartbeat` |
| `alert_incidents_open_check` | `(tenant_id, node_id)` where source is `check` |
| `alert_incidents_open_sla` | `(tenant_id, ticket_id, breach_kind)` |
| `alert_incidents_open_block` | `(tenant_id, order_id, threshold_name)` |

`notification_intents` records one row per incident step. The unique key `(incident_id, step_index)` is what makes two replicas safe.

`audit_logs` is append-only for the runtime role. State columns are `before_state` and `after_state`.

## 5. Index catalog

Operational indexes beyond primary keys and foreign-key indexes:

| Index | Why it exists |
| --- | --- |
| `crm_customers_tenant_status_idx` | Live accounts by lifecycle |
| `crm_customers_slug_uniq` | Reusable slug among live rows |
| `crm_contacts_email_uniq`, `crm_contacts_one_primary` | Contact rules in FR-CRM-02 |
| `crm_order_lines_procurement_idx` | The procurement queue (`to_order`, `ordered`) |
| `crm_tickets_open_idx` | The working queue |
| `crm_tickets_response_due_idx`, `crm_tickets_resolution_due_idx` | SLA scanner. Partial, so paused and already-breached tickets are absent |
| `monitored_nodes_due_idx` | Pull scheduler, ordered by `next_check_at` |
| `monitored_nodes_heartbeat_seen_idx` | Stale heartbeat scan |
| `monitored_nodes_ssl_expiry_idx` | Expiring-certificate widget |
| `monitored_nodes_status_idx` | Node health counts |
| `alert_incidents_queue_idx` | Open incidents by time |
| `audit_logs_tenant_time_idx`, `audit_logs_entity_idx` | Admin audit browser |
| `telemetry_metrics_pk` | `(tenant_id, node_id, metric_name, recorded_at)` serves series and window aggregates |
| `*_custom_attributes_gin` | `jsonb_ops` GIN on every `custom_attributes` column |

`jsonb_ops` is the default GIN opclass. It supports containment (`@>`) and existence (`?`, `?|`, `?&`). `jsonb_path_ops` is smaller and supports only containment. These columns are on low-write CRM rows, and the filter API uses both operator families, so the fuller opclass is the one that is built. `telemetry_metrics.attributes` is not GIN-indexed. Those labels are low-cardinality (`mount`, `service`) and are constrained inside an already-selective time range.

Range predicates on an extracted number, such as `(custom_attributes ->> 'seat_count')::numeric >= 50`, do not use the GIN index. The dynamic-engine document shows the expression index a tenant adds when a specific key becomes a hot filter. The base schema does not guess those keys.

Hot update tables use `fillfactor = 80`: `monitored_nodes`, `crm_tickets`, `alert_incidents`. `telemetry_metrics` is insert-only (`fillfactor = 100`) with a lower autovacuum scale factor so high ingest does not wait for the default 20 percent of dead tuples.

## 6. Row-level security

Every public table that has `tenant_id` receives the policy `tenant_isolation`:

```sql
USING (
  current_setting('app.tenant_id', true) IS NOT NULL
  AND tenant_id = current_setting('app.tenant_id', true)::uuid
)
WITH CHECK (
  current_setting('app.tenant_id', true) IS NOT NULL
  AND tenant_id = current_setting('app.tenant_id', true)::uuid
)
```

RLS is enabled and forced. The runtime role is not the owner and does not have `BYPASSRLS`, so the policy always applies to the application. A missing setting yields no rows and rejects writes. That is the fail-closed behavior from NFR-01.

The application still sets `tenant_id` from server context and still adds `tenant_id = $1` in SQL. The explicit predicate keeps the tenant-leading indexes obvious in `EXPLAIN`. RLS is the backstop when a statement forgets it.

Client scope is not an RLS policy. Repositories add `customer_id` for `client_viewer`, as specified in the architecture.

## 7. Privileged function allowlist

These functions are `SECURITY DEFINER`, owned by `dynamic_crm_migrator`, with `search_path = pg_catalog, public`. They are the only cross-tenant reads.

| Function | Granted to runtime | Effect |
| --- | --- | --- |
| `lookup_user_by_email(citext)` | yes | One user row for login, including password hash, lockout state, MFA flags, and tenant status |
| `load_session(uuid)` | yes | User status, `token_version`, `roles_revision`, `role_ids`, `team_ids`, tenant status, `customer_id` |
| `lookup_refresh_token(text)` | yes | Resolves refresh token row by SHA-256 hash before `withTenant` rotation |
| `lookup_auth_token(text, auth_token_purpose)` | yes | Resolves reset/verify/invite token row by SHA-256 hash before `withTenant` consumption |
| `lookup_active_tenant_by_slug(citext)` | yes | Resolves active tenant id from slug for public web-to-lead |
| `is_email_suppressed(citext)` | yes | Checks global bounce/complaint suppression before sending email |
| `lookup_api_key(text)` | yes | Resolves active public/personal API key by SHA-256 hash (`api_keys`) |
| `lookup_ingest_credential(text)` | yes | Live credential by SHA-256. Revoked tokens return no row |
| `claim_due_probes(integer)` | yes | `SKIP LOCKED` claim of due pull nodes for `active` tenants with `monitoring` module enabled |
| `claim_stale_heartbeats(integer)` | yes | Claim of stale push nodes for `active` tenants with `monitoring` module enabled |
| `list_active_tenant_ids()` | yes | Ids of tenants in `active` status (optionally filtered by module key) |
| `purge_ingest_receipts(interval)` | yes | Deletes old idempotency keys. Returns a count |
| `purge_rate_limit_buckets()` | yes | Cleans expired rows from `rate_limit_buckets` |
| `lookup_platform_admin(citext)` | yes | Resolves platform operator login row (`platform_admins`) |
| `verify_support_access_grant(uuid, uuid)` | yes | Verifies active non-expired, non-revoked `support_access_grants` row |
| `provision_tenant(...)` | **no** | Creates a tenant, defaults, RBAC starter roles, module flags, and Owner user. Migrator/ops or controlled signup service wrapper only |
| `read_metric_buckets(...)` | yes (if `002` applied) | Reads `telemetry_1m` only when `app.tenant_id` matches the argument |

`EXECUTE` on existing public functions is granted to runtime, then revoked for `provision_tenant`. `EXECUTE` is revoked from `PUBLIC` on every public function. Future functions do not inherit a grant to runtime; a new migration that adds a function writes its own `GRANT` and, if it is `SECURITY DEFINER`, adds a row to this table in the same change.

Trigger functions are not security definer. They run as the current user, so RLS applies when the runtime role writes.

## 8. Time-series physical design

**Primary Production Path (AWS Lightsail Managed PostgreSQL 17):**
AWS Lightsail Managed PostgreSQL does not package TimescaleDB. Production uses `003_native_partition.sql` (monthly declarative partitioning on `recorded_at`), replacing the unpartitioned `telemetry_metrics` table from `001_core.sql` before data is loaded. A `pg-boss` monthly job invokes `ensure_telemetry_month` on the 1st of each month, and metric bucket reads use the `date_trunc('minute', recorded_at)` aggregate query on `telemetry_metrics` (protected by RLS).

**Optional Self-Hosted TimescaleDB Path (`002_timescale.sql`):**
When deploying on self-hosted PostgreSQL with TimescaleDB 2.17+, `002_timescale.sql` converts `telemetry_metrics` into a hypertable (1-day chunks, 7-day compression, 400-day retention, and `telemetry_1m` continuous aggregate queried via `read_metric_buckets`). Do not combine `002_timescale.sql` and `003_native_partition.sql`.

## 9. `provision_tenant`

```text
provision_tenant(name, slug, admin_email, admin_name, password_hash, timezone, currency) → tenant id
```

The function inserts the tenant, the default lifecycles, the admin user, an escalation policy (immediate technician step, tenant-admin step at 15 minutes), the tenant-default business-hours SLA in the tenant timezone, the two SSL alert rules, and the four role dashboard layouts. The password hash is computed by the caller with Argon2id. The function does not hash.

Suspended and cancelled tenants drop out of `claim_due_probes`, `claim_stale_heartbeats`, and `list_active_tenant_ids` because those functions join `tenants.status = 'active'`.

## 10. Executable DDL

The SQL files in [sql/](sql/) are the migration source. They are reproduced below so this document stands alone. A change to a statement updates the file and this section together.

### 10.1 `000_roles.sql`

```sql
-- script: 000_roles.sql
-- Dynamic CRM database roles.
-- Run with psql against the PostgreSQL cluster, outside an explicit transaction.
-- PostgreSQL rejects CREATE ROLE inside a transaction block.
-- Forward-only: run once per cluster. Passwords are applied in the deployment
-- runbook (see docs/03_DATABASE_SCHEMA.md), never in this file.

CREATE ROLE dynamic_crm_migrator NOLOGIN BYPASSRLS;
CREATE ROLE dynamic_crm_runtime NOLOGIN NOBYPASSRLS;
```

### 10.2 `001_core.sql`

```sql
-- script: 001_core.sql
-- Dynamic CRM relational core. PostgreSQL 17.
-- Run as a superuser after 000_roles.sql, against the database named dynamic_crm.
-- The whole file is one transaction. TimescaleDB is applied later by 002_timescale.sql.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE schema_migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

CREATE TYPE tenant_status AS ENUM ('provisioning', 'active', 'suspended', 'cancelled');
CREATE TYPE user_role AS ENUM ('tenant_admin', 'technician', 'account_manager', 'client_viewer');
CREATE TYPE user_status AS ENUM ('invited', 'active', 'disabled');
CREATE TYPE custom_field_type AS ENUM ('text', 'number', 'boolean', 'enum', 'date', 'currency');
CREATE TYPE billing_interval AS ENUM ('one_time', 'monthly', 'quarterly', 'annual', 'block_hours');
CREATE TYPE order_line_kind AS ENUM ('service', 'hardware', 'license', 'block_hours');
CREATE TYPE procurement_status AS ENUM ('not_required', 'to_order', 'ordered', 'received', 'deployed');
CREATE TYPE node_kind AS ENUM (
  'server', 'network_switch', 'website', 'api_endpoint',
  'ssl_certificate', 'cloud_instance', 'application'
);
CREATE TYPE check_type AS ENUM ('heartbeat', 'ping', 'http', 'tcp', 'ssl', 'resource');
CREATE TYPE node_status AS ENUM ('unknown', 'up', 'degraded', 'down', 'maintenance');
CREATE TYPE ticket_priority AS ENUM ('low', 'normal', 'high', 'urgent');
CREATE TYPE comment_visibility AS ENUM ('internal', 'client');
CREATE TYPE alert_comparator AS ENUM ('gt', 'gte', 'lt', 'lte', 'eq', 'neq');
CREATE TYPE alert_aggregation AS ENUM ('last', 'avg', 'min', 'max');
CREATE TYPE alert_severity AS ENUM ('info', 'warning', 'critical');
CREATE TYPE incident_source AS ENUM ('rule', 'heartbeat', 'check', 'sla', 'block_hours');
CREATE TYPE incident_status AS ENUM ('open', 'acknowledged', 'resolved');
CREATE TYPE breach_kind AS ENUM ('response', 'resolution');
CREATE TYPE clock_mode AS ENUM ('24x7', 'business_hours');

-- ---------------------------------------------------------------------------
-- Validation helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION sla_targets_valid(targets jsonb) RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT targets IS NOT NULL
    AND targets ?& ARRAY['urgent', 'high', 'normal', 'low']
    AND (
      SELECT bool_and(
        jsonb_typeof(targets -> p -> 'response_minutes') = 'number'
        AND jsonb_typeof(targets -> p -> 'resolution_minutes') = 'number'
        AND (targets -> p ->> 'response_minutes') ~ '^[0-9]+$'
        AND (targets -> p ->> 'resolution_minutes') ~ '^[0-9]+$'
        AND (targets -> p ->> 'response_minutes')::integer > 0
        AND (targets -> p ->> 'resolution_minutes')::integer
            >= (targets -> p ->> 'response_minutes')::integer
      )
      FROM unnest(ARRAY['urgent', 'high', 'normal', 'low']) AS p
    );
$$;

CREATE OR REPLACE FUNCTION business_hours_valid(hours jsonb) RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  day_key text;
  span jsonb;
  start_m integer;
  end_m integer;
  prev_end integer;
BEGIN
  IF hours IS NULL OR jsonb_typeof(hours) <> 'object' THEN
    RETURN false;
  END IF;

  FOR day_key IN SELECT jsonb_object_keys(hours)
  LOOP
    IF day_key <> ALL (ARRAY['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(hours -> day_key) <> 'array' THEN
      RETURN false;
    END IF;

    prev_end := -1;
    FOR span IN SELECT jsonb_array_elements(hours -> day_key)
    LOOP
      IF jsonb_typeof(span) <> 'array' OR jsonb_array_length(span) <> 2 THEN
        RETURN false;
      END IF;
      IF (span ->> 0) !~ '^[0-2][0-9]:[0-5][0-9]$'
         OR (span ->> 1) !~ '^[0-2][0-9]:[0-5][0-9]$' THEN
        RETURN false;
      END IF;
      start_m := split_part(span ->> 0, ':', 1)::integer * 60
        + split_part(span ->> 0, ':', 2)::integer;
      end_m := split_part(span ->> 1, ':', 1)::integer * 60
        + split_part(span ->> 1, ':', 2)::integer;
      IF start_m < 0 OR end_m > 1440 OR start_m >= end_m OR start_m < prev_end THEN
        RETURN false;
      END IF;
      prev_end := end_m;
    END LOOP;
  END LOOP;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION holiday_list_valid(days jsonb) RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT days IS NOT NULL
    AND jsonb_typeof(days) = 'array'
    AND (
      SELECT coalesce(bool_and(value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'), true)
      FROM jsonb_array_elements_text(days) AS value
    );
$$;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION reject_tenant_id_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'tenant_id is immutable';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Tenants and users
-- ---------------------------------------------------------------------------

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  legal_name text,
  slug citext NOT NULL,
  status tenant_status NOT NULL DEFAULT 'active',
  billing_email citext,
  phone text,
  address jsonb NOT NULL DEFAULT '{}'::jsonb,
  timezone text NOT NULL DEFAULT 'UTC',
  currency_code char(3) NOT NULL DEFAULT 'USD',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_uniq UNIQUE (slug),
  CONSTRAINT tenants_slug_chk CHECK (
    (slug::text) ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND char_length(slug::text) BETWEEN 3 AND 48
  ),
  CONSTRAINT tenants_name_chk CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT tenants_currency_chk CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT tenants_address_obj CHECK (jsonb_typeof(address) = 'object'),
  CONSTRAINT tenants_timezone_chk CHECK (char_length(timezone) BETWEEN 1 AND 64)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid,
  email citext NOT NULL,
  full_name text NOT NULL,
  password_hash text NOT NULL,
  role user_role NOT NULL,
  status user_status NOT NULL DEFAULT 'active',
  token_version integer NOT NULL DEFAULT 1 CHECK (token_version > 0),
  timezone text NOT NULL DEFAULT 'UTC',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_uniq UNIQUE (email),
  CONSTRAINT users_email_chk CHECK (
    char_length(email::text) BETWEEN 3 AND 320
    AND position('@' IN (email::text)) > 1
  ),
  CONSTRAINT users_name_chk CHECK (char_length(full_name) BETWEEN 1 AND 200),
  CONSTRAINT users_password_hash_chk CHECK (char_length(password_hash) >= 50),
  CONSTRAINT users_timezone_chk CHECK (char_length(timezone) BETWEEN 1 AND 64)
);

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refresh_tokens_hash_uniq UNIQUE (token_hash)
);

ALTER TABLE refresh_tokens
  ADD CONSTRAINT refresh_tokens_replaced_by_fk
  FOREIGN KEY (replaced_by) REFERENCES refresh_tokens (id) ON DELETE SET NULL;

CREATE TABLE entity_schema_revisions (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, entity_key)
);

-- ---------------------------------------------------------------------------
-- Status lifecycles
-- ---------------------------------------------------------------------------

CREATE TABLE status_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  key text NOT NULL,
  label text NOT NULL,
  sort_order integer NOT NULL,
  category text NOT NULL,
  is_initial boolean NOT NULL DEFAULT false,
  is_terminal boolean NOT NULL DEFAULT false,
  pauses_sla boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT status_definitions_entity_chk CHECK (
    entity_type IN ('crm_customer', 'crm_opportunity', 'crm_order', 'crm_ticket')
  ),
  CONSTRAINT status_definitions_key_chk CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT status_definitions_category_chk CHECK (category IN ('open', 'pending', 'closed')),
  CONSTRAINT status_definitions_pause_chk CHECK (pauses_sla = false OR entity_type = 'crm_ticket'),
  CONSTRAINT status_definitions_label_chk CHECK (char_length(label) BETWEEN 1 AND 80),
  CONSTRAINT status_definitions_unique_key UNIQUE (tenant_id, entity_type, key)
);

CREATE UNIQUE INDEX status_definitions_one_initial
  ON status_definitions (tenant_id, entity_type)
  WHERE is_initial AND archived_at IS NULL;

CREATE TABLE status_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  from_key text NOT NULL,
  to_key text NOT NULL,
  client_allowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT status_transitions_distinct_chk CHECK (from_key <> to_key),
  CONSTRAINT status_transitions_unique UNIQUE (tenant_id, entity_type, from_key, to_key),
  CONSTRAINT status_transitions_from_fk
    FOREIGN KEY (tenant_id, entity_type, from_key)
    REFERENCES status_definitions (tenant_id, entity_type, key),
  CONSTRAINT status_transitions_to_fk
    FOREIGN KEY (tenant_id, entity_type, to_key)
    REFERENCES status_definitions (tenant_id, entity_type, key)
);

-- ---------------------------------------------------------------------------
-- Dynamic configuration
-- ---------------------------------------------------------------------------

CREATE TABLE escalation_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  steps jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT escalation_policies_name_chk CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT escalation_policies_steps_chk CHECK (
    jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 10
  )
);

CREATE TABLE custom_entity_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  key text NOT NULL,
  label text NOT NULL,
  plural_label text NOT NULL,
  description text,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT custom_entity_key_chk CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT custom_entity_label_chk CHECK (
    char_length(label) BETWEEN 1 AND 80
    AND char_length(plural_label) BETWEEN 1 AND 80
  )
);

CREATE UNIQUE INDEX custom_entity_key_uniq
  ON custom_entity_definitions (tenant_id, key)
  WHERE archived_at IS NULL;

CREATE TABLE custom_field_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  target_entity text NOT NULL,
  custom_entity_id uuid REFERENCES custom_entity_definitions (id) ON DELETE RESTRICT,
  key text NOT NULL,
  label text NOT NULL,
  data_type custom_field_type NOT NULL,
  required boolean NOT NULL DEFAULT false,
  exposed_to_client boolean NOT NULL DEFAULT false,
  help_text text,
  enum_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  layout jsonb NOT NULL DEFAULT '{"section":"Details","width":"half"}'::jsonb,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT custom_fields_target_chk CHECK (
    target_entity IN (
      'crm_customer', 'crm_contact', 'crm_opportunity', 'crm_order',
      'crm_order_line', 'crm_ticket', 'monitored_node', 'custom_record'
    )
  ),
  CONSTRAINT custom_fields_entity_link_chk CHECK (
    (target_entity = 'custom_record' AND custom_entity_id IS NOT NULL)
    OR (target_entity <> 'custom_record' AND custom_entity_id IS NULL)
  ),
  CONSTRAINT custom_fields_key_chk CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT custom_fields_label_chk CHECK (char_length(label) BETWEEN 1 AND 120),
  CONSTRAINT custom_fields_enum_chk CHECK (
    (
      data_type = 'enum'
      AND jsonb_typeof(enum_options) = 'array'
      AND jsonb_array_length(enum_options) BETWEEN 1 AND 100
    )
    OR (
      data_type <> 'enum'
      AND jsonb_typeof(enum_options) = 'array'
      AND jsonb_array_length(enum_options) = 0
    )
  ),
  CONSTRAINT custom_fields_validation_chk CHECK (jsonb_typeof(validation) = 'object'),
  CONSTRAINT custom_fields_layout_chk CHECK (
    jsonb_typeof(layout) = 'object'
    AND layout ->> 'width' IN ('half', 'full')
    AND coalesce(layout ->> 'section', '') <> ''
  )
);

CREATE UNIQUE INDEX custom_fields_core_key_uniq
  ON custom_field_definitions (tenant_id, target_entity, key)
  WHERE custom_entity_id IS NULL AND archived_at IS NULL;

CREATE UNIQUE INDEX custom_fields_custom_entity_key_uniq
  ON custom_field_definitions (tenant_id, custom_entity_id, key)
  WHERE custom_entity_id IS NOT NULL AND archived_at IS NULL;

-- ---------------------------------------------------------------------------
-- CRM
-- ---------------------------------------------------------------------------

CREATE TABLE crm_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  legal_name text,
  slug text,
  entity_type text NOT NULL DEFAULT 'crm_customer',
  status_key text NOT NULL,
  account_owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  billing_email citext,
  currency_code char(3) NOT NULL DEFAULT 'USD',
  timezone text NOT NULL DEFAULT 'UTC',
  notes text,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_customers_entity_type_chk CHECK (entity_type = 'crm_customer'),
  CONSTRAINT crm_customers_name_chk CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT crm_customers_currency_chk CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT crm_customers_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_customers_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384),
  CONSTRAINT crm_customers_status_fk
    FOREIGN KEY (tenant_id, entity_type, status_key)
    REFERENCES status_definitions (tenant_id, entity_type, key)
);

CREATE UNIQUE INDEX crm_customers_slug_uniq
  ON crm_customers (tenant_id, slug)
  WHERE slug IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE users
  ADD CONSTRAINT users_customer_id_fk
  FOREIGN KEY (customer_id) REFERENCES crm_customers (id) ON DELETE RESTRICT;

CREATE TABLE crm_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  full_name text NOT NULL,
  email citext,
  phone text,
  job_title text,
  is_primary boolean NOT NULL DEFAULT false,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_contacts_name_chk CHECK (char_length(full_name) BETWEEN 1 AND 200),
  CONSTRAINT crm_contacts_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_contacts_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384)
);

CREATE UNIQUE INDEX crm_contacts_one_primary
  ON crm_contacts (tenant_id, customer_id)
  WHERE is_primary AND deleted_at IS NULL;

CREATE UNIQUE INDEX crm_contacts_email_uniq
  ON crm_contacts (tenant_id, email)
  WHERE deleted_at IS NULL AND email IS NOT NULL;

CREATE TABLE sla_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE RESTRICT,
  escalation_policy_id uuid NOT NULL REFERENCES escalation_policies (id) ON DELETE RESTRICT,
  name text NOT NULL,
  clock_mode clock_mode NOT NULL,
  timezone text NOT NULL,
  business_hours jsonb NOT NULL,
  holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
  targets jsonb NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT sla_contracts_name_chk CHECK (char_length(name) BETWEEN 1 AND 160),
  CONSTRAINT sla_contracts_timezone_chk CHECK (char_length(timezone) BETWEEN 1 AND 64),
  CONSTRAINT sla_contracts_hours_chk CHECK (business_hours_valid(business_hours)),
  CONSTRAINT sla_contracts_holidays_chk CHECK (holiday_list_valid(holidays)),
  CONSTRAINT sla_contracts_targets_chk CHECK (sla_targets_valid(targets))
);

CREATE UNIQUE INDEX sla_contracts_customer_default_uniq
  ON sla_contracts (tenant_id, customer_id)
  WHERE is_default AND deleted_at IS NULL AND customer_id IS NOT NULL;

CREATE UNIQUE INDEX sla_contracts_tenant_default_uniq
  ON sla_contracts (tenant_id)
  WHERE is_default AND deleted_at IS NULL AND customer_id IS NULL;

CREATE TABLE crm_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  name text NOT NULL,
  entity_type text NOT NULL DEFAULT 'crm_opportunity',
  status_key text NOT NULL,
  amount_minor bigint,
  currency_code char(3) NOT NULL,
  expected_close_on date,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_opportunities_entity_type_chk CHECK (entity_type = 'crm_opportunity'),
  CONSTRAINT crm_opportunities_name_chk CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT crm_opportunities_amount_chk CHECK (amount_minor IS NULL OR amount_minor >= 0),
  CONSTRAINT crm_opportunities_currency_chk CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT crm_opportunities_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_opportunities_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384),
  CONSTRAINT crm_opportunities_status_fk
    FOREIGN KEY (tenant_id, entity_type, status_key)
    REFERENCES status_definitions (tenant_id, entity_type, key)
);

CREATE TABLE crm_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  opportunity_id uuid REFERENCES crm_opportunities (id) ON DELETE RESTRICT,
  entity_type text NOT NULL DEFAULT 'crm_order',
  status_key text NOT NULL,
  billing_interval billing_interval NOT NULL,
  currency_code char(3) NOT NULL,
  term_starts_on date,
  term_ends_on date,
  block_hours_purchased numeric(10, 2),
  block_hours_consumed numeric(10, 2) NOT NULL DEFAULT 0,
  recurring_amount_minor bigint,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_orders_entity_type_chk CHECK (entity_type = 'crm_order'),
  CONSTRAINT crm_orders_currency_chk CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT crm_orders_term_chk CHECK (
    term_starts_on IS NULL OR term_ends_on IS NULL OR term_ends_on >= term_starts_on
  ),
  CONSTRAINT crm_orders_block_purchased_chk CHECK (
    billing_interval <> 'block_hours'
    OR (block_hours_purchased IS NOT NULL AND block_hours_purchased > 0)
  ),
  CONSTRAINT crm_orders_block_consumed_chk CHECK (block_hours_consumed >= 0),
  CONSTRAINT crm_orders_recurring_chk CHECK (
    recurring_amount_minor IS NULL
    OR (
      billing_interval IN ('monthly', 'quarterly', 'annual')
      AND recurring_amount_minor >= 0
    )
  ),
  CONSTRAINT crm_orders_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_orders_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384),
  CONSTRAINT crm_orders_status_fk
    FOREIGN KEY (tenant_id, entity_type, status_key)
    REFERENCES status_definitions (tenant_id, entity_type, key)
);

CREATE TABLE crm_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES crm_orders (id) ON DELETE CASCADE,
  kind order_line_kind NOT NULL,
  sku text,
  description text NOT NULL,
  quantity numeric(12, 2) NOT NULL,
  unit_amount_minor bigint NOT NULL,
  currency_code char(3) NOT NULL,
  procurement_status procurement_status NOT NULL DEFAULT 'not_required',
  vendor text,
  serial_or_license_ref text,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_order_lines_desc_chk CHECK (char_length(description) BETWEEN 1 AND 300),
  CONSTRAINT crm_order_lines_qty_chk CHECK (quantity > 0),
  CONSTRAINT crm_order_lines_amount_chk CHECK (unit_amount_minor >= 0),
  CONSTRAINT crm_order_lines_currency_chk CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT crm_order_lines_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_order_lines_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384)
);

-- ---------------------------------------------------------------------------
-- Monitoring
-- ---------------------------------------------------------------------------

CREATE TABLE monitored_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE RESTRICT,
  name text NOT NULL,
  kind node_kind NOT NULL,
  check_type check_type NOT NULL,
  target text NOT NULL,
  check_interval_seconds integer NOT NULL,
  missed_heartbeat_threshold integer NOT NULL DEFAULT 3,
  status node_status NOT NULL DEFAULT 'unknown',
  next_check_at timestamptz,
  last_checked_at timestamptz,
  last_seen_at timestamptz,
  stale_claimed_until timestamptz,
  ssl_expires_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT monitored_nodes_name_chk CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT monitored_nodes_target_chk CHECK (char_length(target) BETWEEN 1 AND 500),
  CONSTRAINT monitored_nodes_interval_chk CHECK (check_interval_seconds BETWEEN 15 AND 86400),
  CONSTRAINT monitored_nodes_threshold_chk CHECK (missed_heartbeat_threshold BETWEEN 1 AND 20),
  CONSTRAINT monitored_nodes_metadata_obj CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT monitored_nodes_metadata_size CHECK (octet_length(metadata::text) <= 8192),
  CONSTRAINT monitored_nodes_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT monitored_nodes_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384)
);

CREATE TABLE ingest_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  node_id uuid REFERENCES monitored_nodes (id) ON DELETE RESTRICT,
  name text NOT NULL,
  token_hash text NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingest_credentials_name_chk CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT ingest_credentials_hash_uniq UNIQUE (token_hash)
);

CREATE TABLE crm_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  contact_id uuid REFERENCES crm_contacts (id) ON DELETE SET NULL,
  node_id uuid REFERENCES monitored_nodes (id) ON DELETE SET NULL,
  order_line_id uuid REFERENCES crm_order_lines (id) ON DELETE SET NULL,
  sla_contract_id uuid REFERENCES sla_contracts (id) ON DELETE SET NULL,
  assignee_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  entity_type text NOT NULL DEFAULT 'crm_ticket',
  status_key text NOT NULL,
  priority ticket_priority NOT NULL DEFAULT 'normal',
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  time_spent_hours numeric(8, 2) NOT NULL DEFAULT 0,
  response_due_at timestamptz,
  resolution_due_at timestamptz,
  first_responded_at timestamptz,
  resolved_at timestamptz,
  sla_paused_at timestamptz,
  response_remaining_seconds integer,
  resolution_remaining_seconds integer,
  response_breached boolean NOT NULL DEFAULT false,
  resolution_breached boolean NOT NULL DEFAULT false,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_tickets_entity_type_chk CHECK (entity_type = 'crm_ticket'),
  CONSTRAINT crm_tickets_title_chk CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT crm_tickets_time_chk CHECK (time_spent_hours >= 0),
  CONSTRAINT crm_tickets_remaining_chk CHECK (
    (response_remaining_seconds IS NULL OR response_remaining_seconds >= 0)
    AND (resolution_remaining_seconds IS NULL OR resolution_remaining_seconds >= 0)
  ),
  CONSTRAINT crm_tickets_sla_pause_chk CHECK (
    (
      sla_paused_at IS NULL
      AND response_remaining_seconds IS NULL
      AND resolution_remaining_seconds IS NULL
    )
    OR (
      sla_paused_at IS NOT NULL
      AND response_due_at IS NULL
      AND resolution_due_at IS NULL
    )
  ),
  CONSTRAINT crm_tickets_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_tickets_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384),
  CONSTRAINT crm_tickets_status_fk
    FOREIGN KEY (tenant_id, entity_type, status_key)
    REFERENCES status_definitions (tenant_id, entity_type, key)
);

CREATE TABLE ticket_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  ticket_id uuid NOT NULL REFERENCES crm_tickets (id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  visibility comment_visibility NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_comments_body_chk CHECK (char_length(body) BETWEEN 1 AND 20000)
);

CREATE TABLE custom_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_id uuid NOT NULL REFERENCES custom_entity_definitions (id) ON DELETE RESTRICT,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE RESTRICT,
  title text NOT NULL,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT custom_records_title_chk CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT custom_records_custom_attributes_object_chk CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT custom_records_custom_attributes_size_chk CHECK (octet_length(custom_attributes::text) <= 16384)
);

CREATE TABLE dashboard_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  role user_role,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  widgets jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dashboard_layouts_name_chk CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT dashboard_layouts_widgets_array CHECK (jsonb_typeof(widgets) = 'array'),
  CONSTRAINT dashboard_layouts_widget_count CHECK (jsonb_array_length(widgets) <= 8),
  CONSTRAINT dashboard_layouts_owner_chk CHECK (
    (user_id IS NULL AND role IS NOT NULL)
    OR (user_id IS NOT NULL AND role IS NULL)
  )
);

CREATE UNIQUE INDEX dashboard_layouts_role_uniq
  ON dashboard_layouts (tenant_id, role)
  WHERE user_id IS NULL;

CREATE UNIQUE INDEX dashboard_layouts_user_uniq
  ON dashboard_layouts (tenant_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE TABLE alert_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  node_id uuid REFERENCES monitored_nodes (id) ON DELETE RESTRICT,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE RESTRICT,
  node_kind node_kind,
  escalation_policy_id uuid REFERENCES escalation_policies (id) ON DELETE RESTRICT,
  name text NOT NULL,
  metric_name text NOT NULL,
  comparator alert_comparator NOT NULL,
  threshold double precision NOT NULL,
  window_seconds integer NOT NULL DEFAULT 0,
  aggregation alert_aggregation NOT NULL DEFAULT 'last',
  severity alert_severity NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  cooldown_seconds integer NOT NULL DEFAULT 300,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alert_rules_name_chk CHECK (char_length(name) BETWEEN 1 AND 160),
  CONSTRAINT alert_rules_metric_chk CHECK (metric_name ~ '^[a-z][a-z0-9_.]{0,63}$'),
  CONSTRAINT alert_rules_window_chk CHECK (window_seconds BETWEEN 0 AND 86400),
  CONSTRAINT alert_rules_cooldown_chk CHECK (cooldown_seconds BETWEEN 0 AND 86400),
  CONSTRAINT alert_rules_threshold_chk CHECK (
    threshold = threshold
    AND threshold <> 'NaN'::double precision
    AND threshold <> 'Infinity'::double precision
    AND threshold <> '-Infinity'::double precision
  )
);

CREATE TABLE alert_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  source incident_source NOT NULL,
  rule_id uuid REFERENCES alert_rules (id) ON DELETE RESTRICT,
  node_id uuid REFERENCES monitored_nodes (id) ON DELETE RESTRICT,
  ticket_id uuid REFERENCES crm_tickets (id) ON DELETE RESTRICT,
  order_id uuid REFERENCES crm_orders (id) ON DELETE RESTRICT,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE RESTRICT,
  breach_kind breach_kind,
  threshold_name text,
  status incident_status NOT NULL DEFAULT 'open',
  severity alert_severity NOT NULL,
  summary text NOT NULL,
  last_value double precision,
  opened_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  last_escalation_step integer NOT NULL DEFAULT -1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alert_incidents_summary_chk CHECK (char_length(summary) BETWEEN 1 AND 500),
  CONSTRAINT alert_incidents_step_chk CHECK (last_escalation_step >= -1)
);

CREATE UNIQUE INDEX alert_incidents_open_rule
  ON alert_incidents (tenant_id, rule_id, node_id)
  WHERE status <> 'resolved' AND source = 'rule' AND rule_id IS NOT NULL AND node_id IS NOT NULL;

CREATE UNIQUE INDEX alert_incidents_open_heartbeat
  ON alert_incidents (tenant_id, node_id)
  WHERE status <> 'resolved' AND source = 'heartbeat' AND node_id IS NOT NULL;

CREATE UNIQUE INDEX alert_incidents_open_check
  ON alert_incidents (tenant_id, node_id)
  WHERE status <> 'resolved' AND source = 'check' AND node_id IS NOT NULL;

CREATE UNIQUE INDEX alert_incidents_open_sla
  ON alert_incidents (tenant_id, ticket_id, breach_kind)
  WHERE status <> 'resolved' AND source = 'sla' AND ticket_id IS NOT NULL AND breach_kind IS NOT NULL;

CREATE UNIQUE INDEX alert_incidents_open_block
  ON alert_incidents (tenant_id, order_id, threshold_name)
  WHERE status <> 'resolved' AND source = 'block_hours' AND order_id IS NOT NULL AND threshold_name IS NOT NULL;

CREATE TABLE notification_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  incident_id uuid NOT NULL REFERENCES alert_incidents (id) ON DELETE CASCADE,
  step_index integer NOT NULL CHECK (step_index >= 0),
  target jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_intents_target_obj CHECK (jsonb_typeof(target) = 'object'),
  CONSTRAINT notification_intents_step_uniq UNIQUE (incident_id, step_index)
);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  before_state jsonb,
  after_state jsonb,
  ip inet,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_logs_action_chk CHECK (action ~ '^[a-z0-9_.]+$'),
  CONSTRAINT audit_logs_entity_chk CHECK (char_length(entity_type) BETWEEN 1 AND 80)
);

CREATE TABLE ingest_receipts (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key),
  CONSTRAINT ingest_receipts_key_chk CHECK (char_length(idempotency_key) BETWEEN 8 AND 200)
);

-- High-velocity samples. No foreign keys: a hypertable insert must not take
-- a lock on the parent node row, and Timescale unique constraints must include
-- recorded_at. The ingest service checks that node_id belongs to the credential's
-- tenant before inserting. A nightly reconciliation reports orphan node ids.
CREATE TABLE telemetry_metrics (
  tenant_id uuid NOT NULL,
  node_id uuid NOT NULL,
  metric_name text NOT NULL,
  recorded_at timestamptz NOT NULL,
  value double precision NOT NULL,
  unit text,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT telemetry_metrics_pk PRIMARY KEY (tenant_id, node_id, metric_name, recorded_at),
  CONSTRAINT telemetry_metrics_metric_chk CHECK (metric_name ~ '^[a-z][a-z0-9_.]{0,63}$'),
  CONSTRAINT telemetry_metrics_value_chk CHECK (
    value <> 'NaN'::double precision
    AND value <> 'Infinity'::double precision
    AND value <> '-Infinity'::double precision
  ),
  CONSTRAINT telemetry_metrics_pct_chk CHECK (
    metric_name NOT LIKE '%.util_pct' OR (value >= 0 AND value <= 100)
  ),
  CONSTRAINT telemetry_metrics_attributes_obj CHECK (jsonb_typeof(attributes) = 'object')
);

ALTER TABLE monitored_nodes SET (fillfactor = 80);
ALTER TABLE alert_incidents SET (fillfactor = 80);
ALTER TABLE crm_tickets SET (fillfactor = 80);
ALTER TABLE telemetry_metrics SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.01,
  fillfactor = 100
);

-- ---------------------------------------------------------------------------
-- Secondary indexes
-- Foreign keys are not auto-indexed. Leading tenant_id supports the RLS
-- predicate together with the application predicate.
-- ---------------------------------------------------------------------------

CREATE INDEX users_tenant_id_idx ON users (tenant_id);
CREATE INDEX users_customer_id_idx ON users (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX users_tenant_role_idx ON users (tenant_id, role);

CREATE INDEX refresh_tokens_tenant_id_idx ON refresh_tokens (tenant_id);
CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens (family_id);

CREATE INDEX status_definitions_tenant_idx ON status_definitions (tenant_id, entity_type);
CREATE INDEX status_transitions_tenant_idx ON status_transitions (tenant_id, entity_type);

CREATE INDEX escalation_policies_tenant_idx ON escalation_policies (tenant_id);
CREATE INDEX custom_entity_definitions_tenant_idx ON custom_entity_definitions (tenant_id);
CREATE INDEX custom_field_definitions_target_idx
  ON custom_field_definitions (tenant_id, target_entity)
  WHERE archived_at IS NULL;

CREATE INDEX crm_customers_tenant_status_idx
  ON crm_customers (tenant_id, status_key)
  WHERE deleted_at IS NULL;
CREATE INDEX crm_customers_owner_idx
  ON crm_customers (tenant_id, account_owner_user_id)
  WHERE deleted_at IS NULL AND account_owner_user_id IS NOT NULL;

CREATE INDEX crm_contacts_customer_idx
  ON crm_contacts (tenant_id, customer_id)
  WHERE deleted_at IS NULL;

CREATE INDEX sla_contracts_customer_idx ON sla_contracts (tenant_id, customer_id) WHERE deleted_at IS NULL;
CREATE INDEX sla_contracts_policy_idx ON sla_contracts (escalation_policy_id);

CREATE INDEX crm_opportunities_customer_idx
  ON crm_opportunities (tenant_id, customer_id)
  WHERE deleted_at IS NULL;
CREATE INDEX crm_opportunities_status_idx
  ON crm_opportunities (tenant_id, status_key)
  WHERE deleted_at IS NULL;

CREATE INDEX crm_orders_customer_idx
  ON crm_orders (tenant_id, customer_id)
  WHERE deleted_at IS NULL;
CREATE INDEX crm_orders_opportunity_idx ON crm_orders (opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX crm_order_lines_order_idx ON crm_order_lines (tenant_id, order_id);
CREATE INDEX crm_order_lines_procurement_idx
  ON crm_order_lines (tenant_id, procurement_status)
  WHERE procurement_status IN ('to_order', 'ordered');

CREATE INDEX monitored_nodes_customer_idx
  ON monitored_nodes (tenant_id, customer_id)
  WHERE deleted_at IS NULL;
CREATE INDEX monitored_nodes_status_idx
  ON monitored_nodes (tenant_id, status)
  WHERE deleted_at IS NULL;
CREATE INDEX monitored_nodes_ssl_expiry_idx
  ON monitored_nodes (tenant_id, ssl_expires_at)
  WHERE deleted_at IS NULL AND ssl_expires_at IS NOT NULL;
CREATE INDEX monitored_nodes_due_idx
  ON monitored_nodes (next_check_at)
  WHERE deleted_at IS NULL AND check_type IN ('http', 'tcp', 'ssl', 'ping');
CREATE INDEX monitored_nodes_heartbeat_seen_idx
  ON monitored_nodes (last_seen_at)
  WHERE deleted_at IS NULL AND check_type IN ('heartbeat', 'resource');

CREATE INDEX ingest_credentials_tenant_idx ON ingest_credentials (tenant_id) WHERE revoked_at IS NULL;
CREATE INDEX ingest_credentials_node_idx ON ingest_credentials (node_id) WHERE node_id IS NOT NULL;

CREATE INDEX crm_tickets_customer_idx
  ON crm_tickets (tenant_id, customer_id)
  WHERE deleted_at IS NULL;
CREATE INDEX crm_tickets_open_idx
  ON crm_tickets (tenant_id, updated_at DESC)
  WHERE deleted_at IS NULL AND resolved_at IS NULL;
CREATE INDEX crm_tickets_response_due_idx
  ON crm_tickets (tenant_id, response_due_at)
  WHERE response_breached = false
    AND first_responded_at IS NULL
    AND response_due_at IS NOT NULL
    AND deleted_at IS NULL;
CREATE INDEX crm_tickets_resolution_due_idx
  ON crm_tickets (tenant_id, resolution_due_at)
  WHERE resolution_breached = false
    AND resolved_at IS NULL
    AND resolution_due_at IS NOT NULL
    AND deleted_at IS NULL;
CREATE INDEX crm_tickets_node_idx ON crm_tickets (node_id) WHERE node_id IS NOT NULL;
CREATE INDEX crm_tickets_order_line_idx ON crm_tickets (order_line_id) WHERE order_line_id IS NOT NULL;
CREATE INDEX ticket_comments_ticket_idx ON ticket_comments (tenant_id, ticket_id, created_at);

CREATE INDEX custom_records_entity_idx
  ON custom_records (tenant_id, entity_id)
  WHERE deleted_at IS NULL;
CREATE INDEX custom_records_customer_idx
  ON custom_records (tenant_id, customer_id)
  WHERE deleted_at IS NULL AND customer_id IS NOT NULL;

CREATE INDEX alert_rules_tenant_idx ON alert_rules (tenant_id, metric_name) WHERE enabled;
CREATE INDEX alert_rules_node_idx ON alert_rules (node_id) WHERE node_id IS NOT NULL;
CREATE INDEX alert_incidents_queue_idx
  ON alert_incidents (tenant_id, status, opened_at DESC);
CREATE INDEX alert_incidents_node_idx ON alert_incidents (tenant_id, node_id) WHERE node_id IS NOT NULL;
CREATE INDEX alert_incidents_ticket_idx ON alert_incidents (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;
CREATE INDEX notification_intents_incident_idx ON notification_intents (incident_id);

CREATE INDEX audit_logs_tenant_time_idx ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs (tenant_id, entity_type, entity_id, created_at DESC);
CREATE INDEX ingest_receipts_received_idx ON ingest_receipts (received_at);

-- Default opclass jsonb_ops supports containment (@>) and key existence (?, ?|, ?&).
-- jsonb_path_ops is smaller and serves only @>. The dynamic filter API uses both
-- families, and these tables are low-write, so the fuller opclass is the one we build.
CREATE INDEX crm_customers_custom_attributes_gin
  ON crm_customers USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_contacts_custom_attributes_gin
  ON crm_contacts USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_opportunities_custom_attributes_gin
  ON crm_opportunities USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_orders_custom_attributes_gin
  ON crm_orders USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_order_lines_custom_attributes_gin
  ON crm_order_lines USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_tickets_custom_attributes_gin
  ON crm_tickets USING GIN (custom_attributes jsonb_ops);
CREATE INDEX monitored_nodes_custom_attributes_gin
  ON monitored_nodes USING GIN (custom_attributes jsonb_ops);
CREATE INDEX custom_records_custom_attributes_gin
  ON custom_records USING GIN (custom_attributes jsonb_ops);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION status_transition_terminal_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  from_terminal boolean;
BEGIN
  SELECT is_terminal INTO from_terminal
  FROM status_definitions
  WHERE tenant_id = NEW.tenant_id
    AND entity_type = NEW.entity_type
    AND key = NEW.from_key;

  IF from_terminal AND NOT (NEW.entity_type = 'crm_ticket' AND NEW.to_key = 'in_progress') THEN
    RAISE EXCEPTION 'terminal status has no outbound transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER status_transitions_terminal
  BEFORE INSERT OR UPDATE ON status_transitions
  FOR EACH ROW EXECUTE FUNCTION status_transition_terminal_check();

CREATE OR REPLACE FUNCTION users_customer_scope_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
BEGIN
  IF NEW.role = 'client_viewer' AND NEW.customer_id IS NULL THEN
    RAISE EXCEPTION 'client_viewer requires customer_id';
  END IF;
  IF NEW.role <> 'client_viewer' AND NEW.customer_id IS NOT NULL THEN
    RAISE EXCEPTION 'customer_id is only valid for client_viewer';
  END IF;
  IF NEW.customer_id IS NOT NULL THEN
    SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
    IF customer_tenant IS NULL OR customer_tenant <> NEW.tenant_id THEN
      RAISE EXCEPTION 'customer must belong to the user tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER users_customer_scope
  BEFORE INSERT OR UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_customer_scope_check();

CREATE OR REPLACE FUNCTION custom_fields_immutable() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.key <> OLD.key
     OR NEW.data_type <> OLD.data_type
     OR NEW.target_entity <> OLD.target_entity
     OR NEW.custom_entity_id IS DISTINCT FROM OLD.custom_entity_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'custom field key, data_type, and target are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_field_definitions_immutable
  BEFORE UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION custom_fields_immutable();

CREATE OR REPLACE FUNCTION enforce_custom_field_cap() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  field_count integer;
BEGIN
  IF NEW.archived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO field_count
  FROM custom_field_definitions
  WHERE tenant_id = NEW.tenant_id
    AND target_entity = NEW.target_entity
    AND custom_entity_id IS NOT DISTINCT FROM NEW.custom_entity_id
    AND archived_at IS NULL
    AND id <> NEW.id;
  IF field_count >= 50 THEN
    RAISE EXCEPTION 'custom field cap exceeded';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_field_definitions_cap
  BEFORE INSERT OR UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION enforce_custom_field_cap();

CREATE OR REPLACE FUNCTION enforce_custom_entity_cap() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  entity_count integer;
BEGIN
  IF NEW.archived_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO entity_count
  FROM custom_entity_definitions
  WHERE tenant_id = NEW.tenant_id
    AND archived_at IS NULL
    AND id <> NEW.id;
  IF entity_count >= 20 THEN
    RAISE EXCEPTION 'custom entity cap exceeded';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_entity_definitions_cap
  BEFORE INSERT OR UPDATE ON custom_entity_definitions
  FOR EACH ROW EXECUTE FUNCTION enforce_custom_entity_cap();

CREATE OR REPLACE FUNCTION custom_fields_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  entity_tenant uuid;
BEGIN
  IF NEW.custom_entity_id IS NOT NULL THEN
    SELECT tenant_id INTO entity_tenant
    FROM custom_entity_definitions
    WHERE id = NEW.custom_entity_id;
    IF entity_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'custom entity must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_field_definitions_same_tenant
  BEFORE INSERT OR UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION custom_fields_same_tenant();

CREATE OR REPLACE FUNCTION bump_named_revision() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tenant uuid;
  v_key text;
BEGIN
  v_tenant := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_key := TG_ARGV[0];
  INSERT INTO entity_schema_revisions (tenant_id, entity_key, revision)
  VALUES (v_tenant, v_key, 1)
  ON CONFLICT (tenant_id, entity_key)
  DO UPDATE SET revision = entity_schema_revisions.revision + 1;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION bump_custom_field_revision() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tenant uuid;
  v_key text;
BEGIN
  v_tenant := COALESCE(NEW.tenant_id, OLD.tenant_id);
  IF COALESCE(NEW.target_entity, OLD.target_entity) = 'custom_record' THEN
    v_key := 'custom_record:' || COALESCE(NEW.custom_entity_id, OLD.custom_entity_id)::text;
  ELSE
    v_key := COALESCE(NEW.target_entity, OLD.target_entity);
  END IF;
  INSERT INTO entity_schema_revisions (tenant_id, entity_key, revision)
  VALUES (v_tenant, v_key, 1)
  ON CONFLICT (tenant_id, entity_key)
  DO UPDATE SET revision = entity_schema_revisions.revision + 1;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION bump_status_revision() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tenant uuid;
  v_entity text;
BEGIN
  v_tenant := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_entity := COALESCE(NEW.entity_type, OLD.entity_type);
  INSERT INTO entity_schema_revisions (tenant_id, entity_key, revision)
  VALUES (v_tenant, 'status:' || v_entity, 1)
  ON CONFLICT (tenant_id, entity_key)
  DO UPDATE SET revision = entity_schema_revisions.revision + 1;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER custom_field_definitions_revision
  AFTER INSERT OR UPDATE OR DELETE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION bump_custom_field_revision();

CREATE TRIGGER custom_entity_definitions_revision
  AFTER INSERT OR UPDATE OR DELETE ON custom_entity_definitions
  FOR EACH ROW EXECUTE FUNCTION bump_named_revision('custom_entities');

CREATE TRIGGER status_definitions_revision
  AFTER INSERT OR UPDATE OR DELETE ON status_definitions
  FOR EACH ROW EXECUTE FUNCTION bump_status_revision();

CREATE TRIGGER status_transitions_revision
  AFTER INSERT OR UPDATE OR DELETE ON status_transitions
  FOR EACH ROW EXECUTE FUNCTION bump_status_revision();

CREATE TRIGGER alert_rules_revision
  AFTER INSERT OR UPDATE OR DELETE ON alert_rules
  FOR EACH ROW EXECUTE FUNCTION bump_named_revision('alert_rules');

CREATE OR REPLACE FUNCTION sla_contracts_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
  policy_tenant uuid;
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
    IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'sla customer must belong to the tenant';
    END IF;
  END IF;
  SELECT tenant_id INTO policy_tenant FROM escalation_policies WHERE id = NEW.escalation_policy_id;
  IF policy_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'escalation policy must belong to the tenant';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sla_contracts_same_tenant
  BEFORE INSERT OR UPDATE ON sla_contracts
  FOR EACH ROW EXECUTE FUNCTION sla_contracts_same_tenant();

CREATE OR REPLACE FUNCTION crm_orders_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
  opportunity_customer uuid;
  opportunity_tenant uuid;
BEGIN
  SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
  IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'order customer must belong to the tenant';
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.currency_code IS DISTINCT FROM OLD.currency_code
     AND EXISTS (SELECT 1 FROM crm_order_lines WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'cannot change order currency while lines exist';
  END IF;
  IF NEW.opportunity_id IS NOT NULL THEN
    SELECT tenant_id, customer_id INTO opportunity_tenant, opportunity_customer
    FROM crm_opportunities WHERE id = NEW.opportunity_id;
    IF opportunity_tenant IS DISTINCT FROM NEW.tenant_id
       OR opportunity_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'order opportunity must belong to the order customer';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_orders_same_tenant
  BEFORE INSERT OR UPDATE ON crm_orders
  FOR EACH ROW EXECUTE FUNCTION crm_orders_same_tenant();

CREATE OR REPLACE FUNCTION crm_order_lines_match_order() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  order_currency char(3);
  order_interval billing_interval;
  order_tenant uuid;
BEGIN
  SELECT tenant_id, currency_code, billing_interval
    INTO order_tenant, order_currency, order_interval
  FROM crm_orders
  WHERE id = NEW.order_id;

  IF order_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'order line must belong to the order tenant';
  END IF;
  IF NEW.currency_code <> order_currency THEN
    RAISE EXCEPTION 'line currency must match order currency';
  END IF;
  IF NEW.kind = 'block_hours' AND order_interval <> 'block_hours' THEN
    RAISE EXCEPTION 'block_hours lines require a block_hours order';
  END IF;
  IF NEW.kind <> 'block_hours' AND order_interval = 'block_hours' THEN
    RAISE EXCEPTION 'block_hours orders only accept block_hours lines';
  END IF;
  IF NEW.kind IN ('hardware', 'license') AND NEW.procurement_status = 'not_required' THEN
    RAISE EXCEPTION 'hardware and license lines require procurement status';
  END IF;
  IF NEW.kind NOT IN ('hardware', 'license') AND NEW.procurement_status <> 'not_required' THEN
    RAISE EXCEPTION 'procurement status is only for hardware and license lines';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_order_lines_match_order
  BEFORE INSERT OR UPDATE ON crm_order_lines
  FOR EACH ROW EXECUTE FUNCTION crm_order_lines_match_order();

CREATE OR REPLACE FUNCTION assert_block_order_lines(p_tenant uuid, p_order uuid) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  interval_kind billing_interval;
  alive boolean;
  line_count integer;
BEGIN
  SELECT billing_interval, deleted_at IS NULL
    INTO interval_kind, alive
  FROM crm_orders
  WHERE id = p_order AND tenant_id = p_tenant;

  IF interval_kind IS DISTINCT FROM 'block_hours' OR NOT coalesce(alive, false) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO line_count
  FROM crm_order_lines
  WHERE order_id = p_order AND tenant_id = p_tenant;

  IF line_count <> 1 THEN
    RAISE EXCEPTION 'block_hours orders require exactly one line';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION assert_order_block_line() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM assert_block_order_lines(NEW.tenant_id, NEW.id);
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER crm_orders_block_hours_line
  AFTER INSERT OR UPDATE OF billing_interval, deleted_at, block_hours_purchased ON crm_orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_order_block_line();

CREATE OR REPLACE FUNCTION assert_line_block_counts() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.order_id IS DISTINCT FROM NEW.order_id THEN
    PERFORM assert_block_order_lines(OLD.tenant_id, OLD.order_id);
  END IF;
  IF TG_OP = 'DELETE' THEN
    PERFORM assert_block_order_lines(OLD.tenant_id, OLD.order_id);
  ELSE
    PERFORM assert_block_order_lines(NEW.tenant_id, NEW.order_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER crm_order_lines_block_hours_count
  AFTER INSERT OR UPDATE OR DELETE ON crm_order_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_line_block_counts();

CREATE OR REPLACE FUNCTION crm_contacts_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
BEGIN
  SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
  IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'contact customer must belong to the tenant';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_contacts_same_tenant
  BEFORE INSERT OR UPDATE ON crm_contacts
  FOR EACH ROW EXECUTE FUNCTION crm_contacts_same_tenant();

CREATE OR REPLACE FUNCTION crm_opportunities_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
BEGIN
  SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
  IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'opportunity customer must belong to the tenant';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_opportunities_same_tenant
  BEFORE INSERT OR UPDATE ON crm_opportunities
  FOR EACH ROW EXECUTE FUNCTION crm_opportunities_same_tenant();

CREATE OR REPLACE FUNCTION crm_tickets_refs_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
  node_tenant uuid;
  node_customer uuid;
  contact_tenant uuid;
  contact_customer uuid;
  line_tenant uuid;
  line_customer uuid;
  contract_tenant uuid;
  contract_customer uuid;
BEGIN
  SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
  IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'ticket customer must belong to the tenant';
  END IF;

  IF NEW.contact_id IS NOT NULL THEN
    SELECT tenant_id, customer_id INTO contact_tenant, contact_customer
    FROM crm_contacts WHERE id = NEW.contact_id;
    IF contact_tenant IS DISTINCT FROM NEW.tenant_id
       OR contact_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'ticket contact must belong to the ticket customer';
    END IF;
  END IF;

  IF NEW.node_id IS NOT NULL THEN
    SELECT tenant_id, customer_id INTO node_tenant, node_customer
    FROM monitored_nodes WHERE id = NEW.node_id;
    IF node_tenant IS DISTINCT FROM NEW.tenant_id OR node_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'ticket node must belong to the ticket customer';
    END IF;
  END IF;

  IF NEW.order_line_id IS NOT NULL THEN
    SELECT l.tenant_id, o.customer_id INTO line_tenant, line_customer
    FROM crm_order_lines AS l
    JOIN crm_orders AS o ON o.id = l.order_id
    WHERE l.id = NEW.order_line_id;
    IF line_tenant IS DISTINCT FROM NEW.tenant_id OR line_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'ticket order line must belong to the ticket customer';
    END IF;
  END IF;

  IF NEW.sla_contract_id IS NOT NULL THEN
    SELECT tenant_id, customer_id INTO contract_tenant, contract_customer
    FROM sla_contracts WHERE id = NEW.sla_contract_id;
    IF contract_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'ticket sla contract must belong to the tenant';
    END IF;
    IF contract_customer IS NOT NULL AND contract_customer IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'ticket sla contract must belong to the ticket customer';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_tickets_refs_check
  BEFORE INSERT OR UPDATE ON crm_tickets
  FOR EACH ROW EXECUTE FUNCTION crm_tickets_refs_check();

CREATE OR REPLACE FUNCTION monitored_nodes_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_tenant uuid;
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
    IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'node customer must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER monitored_nodes_same_tenant
  BEFORE INSERT OR UPDATE ON monitored_nodes
  FOR EACH ROW EXECUTE FUNCTION monitored_nodes_same_tenant();

CREATE OR REPLACE FUNCTION ingest_credentials_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  node_tenant uuid;
BEGIN
  IF NEW.node_id IS NOT NULL THEN
    SELECT tenant_id INTO node_tenant FROM monitored_nodes WHERE id = NEW.node_id;
    IF node_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'ingest credential node must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ingest_credentials_same_tenant
  BEFORE INSERT OR UPDATE ON ingest_credentials
  FOR EACH ROW EXECUTE FUNCTION ingest_credentials_same_tenant();

CREATE OR REPLACE FUNCTION alert_rules_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  node_tenant uuid;
  customer_tenant uuid;
  policy_tenant uuid;
BEGIN
  IF NEW.node_id IS NOT NULL THEN
    SELECT tenant_id INTO node_tenant FROM monitored_nodes WHERE id = NEW.node_id;
    IF node_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'alert rule node must belong to the tenant';
    END IF;
  END IF;
  IF NEW.customer_id IS NOT NULL THEN
    SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
    IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'alert rule customer must belong to the tenant';
    END IF;
  END IF;
  IF NEW.escalation_policy_id IS NOT NULL THEN
    SELECT tenant_id INTO policy_tenant FROM escalation_policies WHERE id = NEW.escalation_policy_id;
    IF policy_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'escalation policy must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER alert_rules_same_tenant
  BEFORE INSERT OR UPDATE ON alert_rules
  FOR EACH ROW EXECUTE FUNCTION alert_rules_same_tenant();

CREATE OR REPLACE FUNCTION custom_records_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  entity_tenant uuid;
  customer_tenant uuid;
BEGIN
  SELECT tenant_id INTO entity_tenant FROM custom_entity_definitions WHERE id = NEW.entity_id;
  IF entity_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'custom record entity must belong to the tenant';
  END IF;
  IF NEW.customer_id IS NOT NULL THEN
    SELECT tenant_id INTO customer_tenant FROM crm_customers WHERE id = NEW.customer_id;
    IF customer_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'custom record customer must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_records_same_tenant
  BEFORE INSERT OR UPDATE ON custom_records
  FOR EACH ROW EXECUTE FUNCTION custom_records_same_tenant();

CREATE OR REPLACE FUNCTION ticket_comments_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ticket_tenant uuid;
BEGIN
  SELECT tenant_id INTO ticket_tenant FROM crm_tickets WHERE id = NEW.ticket_id;
  IF ticket_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'comment ticket must belong to the tenant';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_comments_same_tenant
  BEFORE INSERT OR UPDATE ON ticket_comments
  FOR EACH ROW EXECUTE FUNCTION ticket_comments_same_tenant();

CREATE OR REPLACE FUNCTION dashboard_layouts_same_tenant() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  user_tenant uuid;
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    SELECT tenant_id INTO user_tenant FROM users WHERE id = NEW.user_id;
    IF user_tenant IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'dashboard user must belong to the tenant';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER dashboard_layouts_same_tenant
  BEFORE INSERT OR UPDATE ON dashboard_layouts
  FOR EACH ROW EXECUTE FUNCTION dashboard_layouts_same_tenant();

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tenants', 'users', 'status_definitions', 'escalation_policies',
    'custom_entity_definitions', 'custom_field_definitions', 'crm_customers',
    'crm_contacts', 'sla_contracts', 'crm_opportunities', 'crm_orders',
    'crm_order_lines', 'monitored_nodes', 'crm_tickets', 'custom_records',
    'dashboard_layouts', 'alert_rules', 'alert_incidents'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      table_name || '_set_updated_at',
      table_name
    );
    IF table_name <> 'tenants' THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()',
        table_name || '_reject_tenant_change',
        table_name
      );
    END IF;
  END LOOP;
END;
$$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'refresh_tokens', 'status_transitions', 'ingest_credentials',
    'ticket_comments', 'notification_intents', 'audit_logs', 'ingest_receipts'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()',
      table_name || '_reject_tenant_change',
      table_name
    );
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- Missing app.tenant_id fails closed: the comparison is unknown and no row matches.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname AS table_name
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attname = 'tenant_id'
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (
           current_setting(''app.tenant_id'', true) IS NOT NULL
           AND tenant_id = current_setting(''app.tenant_id'', true)::uuid
         )
         WITH CHECK (
           current_setting(''app.tenant_id'', true) IS NOT NULL
           AND tenant_id = current_setting(''app.tenant_id'', true)::uuid
         )',
      r.table_name
    );
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Privileged functions. Allowlist is documented in docs/03_DATABASE_SCHEMA.md.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION lookup_user_by_email(p_email citext)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  customer_id uuid,
  password_hash text,
  role user_role,
  status user_status,
  full_name text,
  token_version integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT u.id, u.tenant_id, u.customer_id, u.password_hash, u.role, u.status, u.full_name, u.token_version
  FROM public.users AS u
  WHERE u.email = p_email
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION load_session(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  customer_id uuid,
  role user_role,
  status user_status,
  token_version integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT u.id, u.tenant_id, u.customer_id, u.role, u.status, u.token_version
  FROM public.users AS u
  WHERE u.id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION lookup_ingest_credential(p_token_hash text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  node_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT c.id, c.tenant_id, c.node_id
  FROM public.ingest_credentials AS c
  WHERE c.token_hash = p_token_hash
    AND c.revoked_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION claim_due_probes(p_limit integer)
RETURNS SETOF monitored_nodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim limit out of range';
  END IF;

  RETURN QUERY
  UPDATE public.monitored_nodes AS n
  SET next_check_at = now() + make_interval(secs => n.check_interval_seconds),
      last_checked_at = now()
  FROM (
    SELECT m.id
    FROM public.monitored_nodes AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id
    WHERE m.next_check_at <= now()
      AND m.deleted_at IS NULL
      AND m.check_type IN ('http', 'tcp', 'ssl', 'ping')
      AND t.status = 'active'
    ORDER BY m.next_check_at
    FOR UPDATE OF m SKIP LOCKED
    LIMIT p_limit
  ) AS claimed
  WHERE n.id = claimed.id
  RETURNING n.*;
END;
$$;

CREATE OR REPLACE FUNCTION claim_stale_heartbeats(p_limit integer)
RETURNS SETOF monitored_nodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim limit out of range';
  END IF;

  RETURN QUERY
  UPDATE public.monitored_nodes AS n
  SET stale_claimed_until = now() + INTERVAL '1 minute'
  FROM (
    SELECT m.id
    FROM public.monitored_nodes AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id
    WHERE m.deleted_at IS NULL
      AND m.check_type IN ('heartbeat', 'resource')
      AND m.status <> 'maintenance'
      AND t.status = 'active'
      AND (m.stale_claimed_until IS NULL OR m.stale_claimed_until < now())
      AND (
        (
          m.last_seen_at IS NULL
          AND m.created_at <= now() - make_interval(secs => m.check_interval_seconds * m.missed_heartbeat_threshold)
        )
        OR m.last_seen_at <= now() - make_interval(secs => m.check_interval_seconds * m.missed_heartbeat_threshold)
      )
    ORDER BY m.created_at
    FOR UPDATE OF m SKIP LOCKED
    LIMIT p_limit
  ) AS claimed
  WHERE n.id = claimed.id
  RETURNING n.*;
END;
$$;

CREATE OR REPLACE FUNCTION list_active_tenant_ids()
RETURNS TABLE (id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT t.id
  FROM public.tenants AS t
  WHERE t.status = 'active'
  ORDER BY t.id;
END;
$$;

CREATE OR REPLACE FUNCTION purge_ingest_receipts(p_older_than interval)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted_count bigint;
BEGIN
  IF p_older_than < INTERVAL '1 hour' THEN
    RAISE EXCEPTION 'retention interval is too short';
  END IF;
  DELETE FROM public.ingest_receipts WHERE received_at < now() - p_older_than;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

CREATE OR REPLACE FUNCTION provision_tenant(
  p_name text,
  p_slug text,
  p_admin_email citext,
  p_admin_name text,
  p_password_hash text,
  p_timezone text DEFAULT 'UTC',
  p_currency char(3) DEFAULT 'USD'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_tenant uuid;
  v_policy uuid;
  v_hours jsonb := '{
    "mon": [["09:00", "17:00"]],
    "tue": [["09:00", "17:00"]],
    "wed": [["09:00", "17:00"]],
    "thu": [["09:00", "17:00"]],
    "fri": [["09:00", "17:00"]]
  }'::jsonb;
  v_targets jsonb := '{
    "urgent": {"response_minutes": 15, "resolution_minutes": 240},
    "high": {"response_minutes": 60, "resolution_minutes": 480},
    "normal": {"response_minutes": 240, "resolution_minutes": 1440},
    "low": {"response_minutes": 480, "resolution_minutes": 4320}
  }'::jsonb;
  v_steps jsonb := '[
    {"after_seconds": 0, "notify": [{"type": "role", "role": "technician"}]},
    {"after_seconds": 900, "notify": [{"type": "role", "role": "tenant_admin"}]}
  ]'::jsonb;
BEGIN
  INSERT INTO tenants (name, slug, timezone, currency_code, status)
  VALUES (p_name, p_slug, p_timezone, p_currency, 'active')
  RETURNING id INTO v_tenant;

  INSERT INTO status_definitions (
    tenant_id, entity_type, key, label, sort_order, category, is_initial, is_terminal, pauses_sla
  ) VALUES
    (v_tenant, 'crm_customer', 'prospect', 'Prospect', 10, 'open', true, false, false),
    (v_tenant, 'crm_customer', 'active', 'Active', 20, 'open', false, false, false),
    (v_tenant, 'crm_customer', 'paused', 'Paused', 30, 'pending', false, false, false),
    (v_tenant, 'crm_customer', 'former', 'Former', 40, 'closed', false, false, false),
    (v_tenant, 'crm_opportunity', 'lead', 'Lead', 10, 'open', true, false, false),
    (v_tenant, 'crm_opportunity', 'qualified', 'Qualified', 20, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'proposal', 'Proposal', 30, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'Negotiation', 40, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'won', 'Won', 50, 'closed', false, true, false),
    (v_tenant, 'crm_opportunity', 'lost', 'Lost', 60, 'closed', false, true, false),
    (v_tenant, 'crm_order', 'draft', 'Draft', 10, 'open', true, false, false),
    (v_tenant, 'crm_order', 'quoted', 'Quoted', 20, 'open', false, false, false),
    (v_tenant, 'crm_order', 'approved', 'Approved', 30, 'open', false, false, false),
    (v_tenant, 'crm_order', 'active', 'Active', 40, 'open', false, false, false),
    (v_tenant, 'crm_order', 'expired', 'Expired', 50, 'closed', false, true, false),
    (v_tenant, 'crm_order', 'cancelled', 'Cancelled', 60, 'closed', false, true, false),
    (v_tenant, 'crm_ticket', 'new', 'New', 10, 'open', true, false, false),
    (v_tenant, 'crm_ticket', 'triaged', 'Triaged', 20, 'open', false, false, false),
    (v_tenant, 'crm_ticket', 'in_progress', 'In progress', 30, 'open', false, false, false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'Waiting on customer', 40, 'pending', false, false, true),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'Waiting on vendor', 50, 'pending', false, false, true),
    (v_tenant, 'crm_ticket', 'resolved', 'Resolved', 60, 'closed', false, false, false),
    (v_tenant, 'crm_ticket', 'closed', 'Closed', 70, 'closed', false, true, false);

  INSERT INTO status_transitions (tenant_id, entity_type, from_key, to_key, client_allowed) VALUES
    (v_tenant, 'crm_customer', 'prospect', 'active', false),
    (v_tenant, 'crm_customer', 'prospect', 'former', false),
    (v_tenant, 'crm_customer', 'active', 'paused', false),
    (v_tenant, 'crm_customer', 'active', 'former', false),
    (v_tenant, 'crm_customer', 'paused', 'active', false),
    (v_tenant, 'crm_customer', 'paused', 'former', false),
    (v_tenant, 'crm_customer', 'former', 'active', false),
    (v_tenant, 'crm_opportunity', 'lead', 'qualified', false),
    (v_tenant, 'crm_opportunity', 'lead', 'lost', false),
    (v_tenant, 'crm_opportunity', 'qualified', 'proposal', false),
    (v_tenant, 'crm_opportunity', 'qualified', 'lost', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'negotiation', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'won', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'lost', false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'won', false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'lost', false),
    (v_tenant, 'crm_order', 'draft', 'quoted', false),
    (v_tenant, 'crm_order', 'draft', 'cancelled', false),
    (v_tenant, 'crm_order', 'quoted', 'approved', false),
    (v_tenant, 'crm_order', 'quoted', 'draft', false),
    (v_tenant, 'crm_order', 'quoted', 'cancelled', false),
    (v_tenant, 'crm_order', 'approved', 'active', false),
    (v_tenant, 'crm_order', 'approved', 'cancelled', false),
    (v_tenant, 'crm_order', 'active', 'expired', false),
    (v_tenant, 'crm_order', 'active', 'cancelled', false),
    (v_tenant, 'crm_ticket', 'new', 'triaged', false),
    (v_tenant, 'crm_ticket', 'new', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'new', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'new', 'resolved', false),
    (v_tenant, 'crm_ticket', 'triaged', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'triaged', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'triaged', 'waiting_on_vendor', false),
    (v_tenant, 'crm_ticket', 'triaged', 'resolved', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'waiting_on_vendor', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'resolved', false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'resolved', false),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'resolved', false),
    (v_tenant, 'crm_ticket', 'resolved', 'closed', false),
    (v_tenant, 'crm_ticket', 'resolved', 'in_progress', true),
    (v_tenant, 'crm_ticket', 'closed', 'in_progress', true);

  INSERT INTO users (tenant_id, email, full_name, password_hash, role, status, timezone)
  VALUES (v_tenant, p_admin_email, p_admin_name, p_password_hash, 'tenant_admin', 'active', p_timezone);

  INSERT INTO escalation_policies (tenant_id, name, steps)
  VALUES (v_tenant, 'Default escalation', v_steps)
  RETURNING id INTO v_policy;

  INSERT INTO sla_contracts (
    tenant_id, customer_id, escalation_policy_id, name, clock_mode, timezone,
    business_hours, holidays, targets, is_default
  ) VALUES (
    v_tenant, NULL, v_policy, 'Standard business hours', 'business_hours', p_timezone,
    v_hours, '[]'::jsonb, v_targets, true
  );

  INSERT INTO alert_rules (
    tenant_id, node_kind, escalation_policy_id, name, metric_name,
    comparator, threshold, window_seconds, aggregation, severity, cooldown_seconds
  ) VALUES
    (v_tenant, 'ssl_certificate', v_policy, 'SSL certificate under 30 days', 'ssl.days_remaining',
      'lt', 30, 0, 'last', 'warning', 86400),
    (v_tenant, 'ssl_certificate', v_policy, 'SSL certificate under 7 days', 'ssl.days_remaining',
      'lt', 7, 0, 'last', 'critical', 86400);

  INSERT INTO dashboard_layouts (tenant_id, role, name, widgets) VALUES
    (v_tenant, 'tenant_admin', 'Owner', $json$[
      {"id":"node-health","type":"node_health","title":"Node health","grid":{"x":0,"y":0,"w":4,"h":3},"config":{}},
      {"id":"incidents","type":"open_incidents","title":"Open incidents","grid":{"x":4,"y":0,"w":8,"h":3},"config":{}},
      {"id":"sla","type":"sla_risk","title":"SLA risk","grid":{"x":0,"y":3,"w":6,"h":4},"config":{}},
      {"id":"queue","type":"ticket_queue","title":"Ticket queue","grid":{"x":6,"y":3,"w":6,"h":4},"config":{}},
      {"id":"pipeline","type":"pipeline_value","title":"Pipeline","grid":{"x":0,"y":7,"w":4,"h":3},"config":{}},
      {"id":"hours","type":"block_hours","title":"Block hours","grid":{"x":4,"y":7,"w":4,"h":3},"config":{}},
      {"id":"ssl","type":"expiring_ssl","title":"Expiring certificates","grid":{"x":8,"y":7,"w":4,"h":3},"config":{}},
      {"id":"procurement","type":"procurement","title":"Procurement","grid":{"x":0,"y":10,"w":12,"h":3},"config":{}}
    ]$json$::jsonb),
    (v_tenant, 'technician', 'Technician', $json$[
      {"id":"node-health","type":"node_health","title":"Node health","grid":{"x":0,"y":0,"w":4,"h":3},"config":{}},
      {"id":"incidents","type":"open_incidents","title":"Open incidents","grid":{"x":4,"y":0,"w":8,"h":3},"config":{}},
      {"id":"sla","type":"sla_risk","title":"SLA risk","grid":{"x":0,"y":3,"w":6,"h":4},"config":{}},
      {"id":"queue","type":"ticket_queue","title":"Ticket queue","grid":{"x":6,"y":3,"w":6,"h":4},"config":{}},
      {"id":"ssl","type":"expiring_ssl","title":"Expiring certificates","grid":{"x":0,"y":7,"w":12,"h":3},"config":{}}
    ]$json$::jsonb),
    (v_tenant, 'account_manager', 'Account manager', $json$[
      {"id":"pipeline","type":"pipeline_value","title":"Pipeline","grid":{"x":0,"y":0,"w":6,"h":4},"config":{}},
      {"id":"procurement","type":"procurement","title":"Procurement","grid":{"x":6,"y":0,"w":6,"h":4},"config":{}},
      {"id":"hours","type":"block_hours","title":"Block hours","grid":{"x":0,"y":4,"w":6,"h":4},"config":{}},
      {"id":"sla","type":"sla_risk","title":"SLA risk","grid":{"x":6,"y":4,"w":6,"h":4},"config":{}}
    ]$json$::jsonb),
    (v_tenant, 'client_viewer', 'Client', $json$[
      {"id":"queue","type":"ticket_queue","title":"Your tickets","grid":{"x":0,"y":0,"w":7,"h":5},"config":{}},
      {"id":"node-health","type":"node_health","title":"Your sites","grid":{"x":7,"y":0,"w":5,"h":5},"config":{}},
      {"id":"ssl","type":"expiring_ssl","title":"Certificates","grid":{"x":0,"y":5,"w":12,"h":3},"config":{}}
    ]$json$::jsonb);

  RETURN v_tenant;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Grants and ownership
-- ---------------------------------------------------------------------------

GRANT CONNECT ON DATABASE dynamic_crm TO dynamic_crm_runtime;
GRANT CONNECT ON DATABASE dynamic_crm TO dynamic_crm_migrator;
GRANT USAGE ON SCHEMA public TO dynamic_crm_runtime;
GRANT USAGE ON SCHEMA public TO dynamic_crm_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dynamic_crm_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dynamic_crm_runtime;

REVOKE UPDATE, DELETE ON audit_logs FROM dynamic_crm_runtime;
REVOKE UPDATE, DELETE ON ingest_receipts FROM dynamic_crm_runtime;
REVOKE ALL ON schema_migrations FROM dynamic_crm_runtime;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
  END LOOP;
END;
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO dynamic_crm_runtime;
REVOKE EXECUTE ON FUNCTION provision_tenant(text, text, citext, text, text, text, char) FROM dynamic_crm_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE dynamic_crm_migrator IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;

  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dynamic_crm_migrator', r.sig);
  END LOOP;

  FOR r IN
    SELECT t.typname
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd')
  LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO dynamic_crm_migrator', r.typname);
  END LOOP;
END;
$$;

INSERT INTO schema_migrations (filename) VALUES ('000_roles.sql'), ('001_core.sql');

COMMIT;
```

### 10.3 `002_timescale.sql`

```sql
-- script: 002_timescale.sql
-- Production telemetry physical design. Run after 001_core.sql as a superuser
-- on a server where TimescaleDB is installed. Do not run 003_native_partition.sql
-- if this script has been applied.
--
-- Some Timescale procedures commit on their own. Keep this file out of a
-- surrounding transaction.

CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Classic signature, still supported alongside by_range() on TimescaleDB 2.17.
SELECT create_hypertable(
  'telemetry_metrics',
  'recorded_at',
  chunk_time_interval => INTERVAL '1 day',
  if_not_exists => true,
  migrate_data => true
);

ALTER TABLE telemetry_metrics SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'tenant_id, node_id, metric_name',
  timescaledb.compress_orderby = 'recorded_at DESC'
);

SELECT add_compression_policy(
  'telemetry_metrics',
  INTERVAL '7 days',
  if_not_exists => true
);

SELECT add_retention_policy(
  'telemetry_metrics',
  INTERVAL '400 days',
  if_not_exists => true
);

CREATE MATERIALIZED VIEW telemetry_1m
WITH (timescaledb.continuous) AS
SELECT
  time_bucket(INTERVAL '1 minute', recorded_at) AS bucket,
  tenant_id,
  node_id,
  metric_name,
  avg(value) AS avg_value,
  min(value) AS min_value,
  max(value) AS max_value,
  count(*) AS sample_count
FROM telemetry_metrics
GROUP BY
  time_bucket(INTERVAL '1 minute', recorded_at),
  tenant_id,
  node_id,
  metric_name
WITH NO DATA;

SELECT add_continuous_aggregate_policy(
  'telemetry_1m',
  start_offset => INTERVAL '2 hours',
  end_offset => INTERVAL '1 minute',
  schedule_interval => INTERVAL '1 minute',
  if_not_exists => true
);

-- Continuous aggregates cannot carry row-level security. The runtime role
-- reaches buckets only through this function, which requires the transaction
-- tenant setting to match the requested tenant.
CREATE OR REPLACE FUNCTION read_metric_buckets(
  p_tenant_id uuid,
  p_node_id uuid,
  p_metric_name text,
  p_from timestamptz,
  p_to timestamptz
) RETURNS TABLE (
  bucket timestamptz,
  avg_value double precision,
  min_value double precision,
  max_value double precision,
  sample_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_setting('app.tenant_id', true) IS NULL
     OR current_setting('app.tenant_id', true)::uuid IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant context mismatch';
  END IF;

  RETURN QUERY
  SELECT
    t.bucket,
    t.avg_value,
    t.min_value,
    t.max_value,
    t.sample_count
  FROM public.telemetry_1m AS t
  WHERE t.tenant_id = p_tenant_id
    AND t.node_id = p_node_id
    AND t.metric_name = p_metric_name
    AND t.bucket >= p_from
    AND t.bucket < p_to
  ORDER BY t.bucket;
END;
$$;

REVOKE ALL ON FUNCTION read_metric_buckets(uuid, uuid, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_metric_buckets(uuid, uuid, text, timestamptz, timestamptz) TO dynamic_crm_runtime;
REVOKE ALL ON TABLE telemetry_1m FROM dynamic_crm_runtime;

ALTER FUNCTION read_metric_buckets(uuid, uuid, text, timestamptz, timestamptz)
  OWNER TO dynamic_crm_migrator;
```

### 10.4 `003_native_partition.sql`

```sql
-- script: 003_native_partition.sql
-- ALTERNATIVE physical design for telemetry_metrics when TimescaleDB cannot
-- be installed. Do not run this on a database where 001_core.sql already
-- created telemetry_metrics, and do not combine it with 002_timescale.sql.
--
-- Replace the telemetry_metrics section of 001_core.sql with this definition
-- BEFORE any metric rows are loaded. The application read path uses
-- date_trunc on telemetry_metrics when telemetry_1m does not exist.

CREATE TABLE telemetry_metrics (
  tenant_id uuid NOT NULL,
  node_id uuid NOT NULL,
  metric_name text NOT NULL,
  recorded_at timestamptz NOT NULL,
  value double precision NOT NULL,
  unit text,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT telemetry_metrics_pk PRIMARY KEY (tenant_id, node_id, metric_name, recorded_at),
  CONSTRAINT telemetry_metrics_metric_chk CHECK (metric_name ~ '^[a-z][a-z0-9_.]{0,63}$'),
  CONSTRAINT telemetry_metrics_value_chk CHECK (
    value <> 'NaN'::double precision
    AND value <> 'Infinity'::double precision
    AND value <> '-Infinity'::double precision
  ),
  CONSTRAINT telemetry_metrics_pct_chk CHECK (
    metric_name NOT LIKE '%.util_pct' OR (value >= 0 AND value <= 100)
  ),
  CONSTRAINT telemetry_metrics_attributes_obj CHECK (jsonb_typeof(attributes) = 'object')
) PARTITION BY RANGE (recorded_at);

CREATE TABLE telemetry_metrics_default PARTITION OF telemetry_metrics DEFAULT;

CREATE OR REPLACE FUNCTION ensure_telemetry_month(p_month date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_name text;
BEGIN
  v_start := date_trunc('month', p_month::timestamptz);
  v_end := v_start + INTERVAL '1 month';
  v_name := 'telemetry_metrics_' || to_char(v_start, 'YYYY_MM');
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF telemetry_metrics FOR VALUES FROM (%L) TO (%L)',
    v_name, v_start, v_end
  );
END;
$$;

SELECT ensure_telemetry_month((date_trunc('month', now()))::date);
SELECT ensure_telemetry_month((date_trunc('month', now()) + INTERVAL '1 month')::date);
SELECT ensure_telemetry_month((date_trunc('month', now()) + INTERVAL '2 months')::date);

CREATE INDEX telemetry_metrics_node_metric_time_idx
  ON telemetry_metrics (tenant_id, node_id, metric_name, recorded_at DESC);
```

---

## 11. v1.1 Phase Migrations (Executable DDL)

Every tenant-owned table below has `tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the `tenant_isolation` policy, `reject_tenant_id_change` trigger, `set_updated_at` (for mutable tables), and indexes leading with `tenant_id`.

Migration order:
1. `004_phase1_rbac_auth.sql` (RBAC, teams, auth tokens, MFA, rate limits, `pg-boss` schema, email suppression)
2. `005_phase2_crm_metadata.sql` (dynamic engine v1.1, leads, activities, attachments, saved views, search)
3. `006_phase3_orders_inventory.sql` (products, price books, quotes, invoices, payments, GST, warehouses, stock ledger, POs)
4. `007_phase4_platform_billing.sql` (plans, modules, subscriptions, billing webhooks, super-admin, support grants, export/delete)
5. `008_phase5_automation_webhooks.sql` (workflows, approvals, outbound webhooks, public API keys, notifications)
6. `009_phase6_reporting.sql` (custom report definitions & schedules)

### 11.1 `004_phase1_rbac_auth.sql` (Phase 1)

| Table | Purpose | FR IDs |
| --- | --- | --- |
| `roles` | Tenant-customizable roles (`Owner`, `Admin`, custom), `revision` for cache invalidation | `FR-RBAC-01`, `FR-RBAC-05` |
| `role_permissions` | `{resource}.{action}` permission grants + scope (`none`, `own`, `team`, `all`, `linked_customer`) | `FR-RBAC-02` |
| `field_permissions` | Per-role, per-entity field access (`hidden`, `read`, `write`) | `FR-RBAC-03` |
| `user_roles` | Many-to-many user ↔ role assignments | `FR-RBAC-01`, `FR-RBAC-02` |
| `teams`, `team_members` | Operational teams feeding `team` permission scope | `FR-RBAC-02`, `FR-CRM-08` |
| `auth_tokens` | Single-use SHA-256 hashed tokens (`email_verify`, `password_reset`, `invite`) | `FR-AUTH-03` |
| `mfa_recovery_codes` | Single-use SHA-256 hashed TOTP recovery codes | `FR-AUTH-04` |
| `email_suppressions` | Bounce/complaint suppression list | `FR-NOTIF-01` |
| `rate_limit_buckets` | Shared Postgres rate-limit store across API replicas | `NFR-06` |

```sql
BEGIN;

CREATE TYPE rbac_scope AS ENUM ('none', 'own', 'team', 'all', 'linked_customer');
CREATE TYPE field_access AS ENUM ('hidden', 'read', 'write');
CREATE TYPE auth_token_purpose AS ENUM ('email_verify', 'password_reset', 'invite');

-- Tenant extensions on tenants & users
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS mfa_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS state_code char(2),
  ADD COLUMN IF NOT EXISTS allow_negative_stock boolean NOT NULL DEFAULT false;

ALTER TABLE users
  ALTER COLUMN role DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_secret_encrypted text,
  ADD COLUMN IF NOT EXISTS failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS locale text NOT NULL DEFAULT 'en-IN';

-- Drop rigid single-role customer trigger; replaced by user_roles + linked_customer scope rules
DROP TRIGGER IF EXISTS users_customer_scope ON users;

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  key text NOT NULL,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  is_owner boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_key_chk CHECK (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  CONSTRAINT roles_name_chk CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT roles_key_uniq UNIQUE (tenant_id, key)
);

CREATE UNIQUE INDEX roles_one_owner_uniq ON roles (tenant_id) WHERE is_owner;

CREATE TABLE role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_key text NOT NULL,
  scope rbac_scope NOT NULL DEFAULT 'none',
  require_recent_mfa boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_permissions_key_chk CHECK (permission_key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  CONSTRAINT role_permissions_uniq UNIQUE (tenant_id, role_id, permission_key)
);

CREATE TABLE field_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  entity_key text NOT NULL,
  field_key text NOT NULL,
  access field_access NOT NULL DEFAULT 'read',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_permissions_uniq UNIQUE (tenant_id, role_id, entity_key, field_key)
);

CREATE TABLE user_roles (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, role_id)
);

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT teams_name_uniq UNIQUE (tenant_id, name)
);

CREATE TABLE team_members (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  team_id uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, team_id, user_id)
);

-- Update dashboard_layouts to support role_id (nullable role enum kept only during transition)
ALTER TABLE dashboard_layouts
  ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES roles (id) ON DELETE CASCADE;

ALTER TABLE dashboard_layouts DROP CONSTRAINT IF EXISTS dashboard_layouts_owner_chk;
ALTER TABLE dashboard_layouts ADD CONSTRAINT dashboard_layouts_owner_v11_chk CHECK (
  (user_id IS NOT NULL AND role_id IS NULL AND role IS NULL)
  OR (user_id IS NULL AND (role_id IS NOT NULL OR role IS NOT NULL))
);

CREATE UNIQUE INDEX dashboard_layouts_role_id_uniq
  ON dashboard_layouts (tenant_id, role_id)
  WHERE role_id IS NOT NULL AND user_id IS NULL;

CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose auth_token_purpose NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'complaint', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hit_count integer NOT NULL CHECK (hit_count >= 0),
  expires_at timestamptz NOT NULL
);

-- Indexes leading with tenant_id
CREATE INDEX roles_tenant_idx ON roles (tenant_id);
CREATE INDEX role_permissions_tenant_role_idx ON role_permissions (tenant_id, role_id);
CREATE INDEX field_permissions_tenant_role_entity_idx ON field_permissions (tenant_id, role_id, entity_key);
CREATE INDEX user_roles_tenant_user_idx ON user_roles (tenant_id, user_id);
CREATE INDEX user_roles_tenant_role_idx ON user_roles (tenant_id, role_id);
CREATE INDEX teams_tenant_idx ON teams (tenant_id);
CREATE INDEX team_members_tenant_user_idx ON team_members (tenant_id, user_id);
CREATE INDEX auth_tokens_tenant_user_idx ON auth_tokens (tenant_id, user_id, purpose);
CREATE INDEX mfa_recovery_codes_tenant_user_idx ON mfa_recovery_codes (tenant_id, user_id) WHERE used_at IS NULL;
CREATE INDEX rate_limit_buckets_expires_idx ON rate_limit_buckets (expires_at);

-- Last-owner protection & RBAC revision bump triggers
CREATE OR REPLACE FUNCTION prevent_last_owner_removal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_is_owner boolean;
  v_remaining integer;
BEGIN
  SELECT is_owner INTO v_is_owner FROM roles WHERE id = OLD.role_id;
  IF coalesce(v_is_owner, false) THEN
    SELECT count(*) INTO v_remaining
    FROM user_roles AS ur
    JOIN users AS u ON u.id = ur.user_id
    WHERE ur.tenant_id = OLD.tenant_id
      AND ur.role_id = OLD.role_id
      AND ur.user_id <> OLD.user_id
      AND u.status = 'active';
    IF v_remaining = 0 THEN
      RAISE EXCEPTION 'cannot remove the last active owner';
    END IF;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER user_roles_last_owner_guard
  BEFORE DELETE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION prevent_last_owner_removal();

CREATE OR REPLACE FUNCTION bump_role_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_role uuid;
BEGIN
  v_role := COALESCE(NEW.role_id, OLD.role_id);
  UPDATE roles SET revision = revision + 1 WHERE id = v_role;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER role_permissions_bump_rev
  AFTER INSERT OR UPDATE OR DELETE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION bump_role_revision();

CREATE TRIGGER field_permissions_bump_rev
  AFTER INSERT OR UPDATE OR DELETE ON field_permissions
  FOR EACH ROW EXECUTE FUNCTION bump_role_revision();

-- Apply updated_at, reject_tenant_id_change, and FORCE RLS across new tenant tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'role_permissions', 'field_permissions', 'teams']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['roles', 'role_permissions', 'field_permissions', 'user_roles', 'teams', 'team_members', 'auth_tokens', 'mfa_recovery_codes']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('004_phase1_rbac_auth.sql');
COMMIT;
```

### 11.2 `005_phase2_crm_metadata.sql` (Phase 2)

| Table | Purpose | FR IDs |
| --- | --- | --- |
| `custom_field_definitions` (alter) | Add `is_filterable` (max 20/entity trigger), `formula_spec`, `lookup_target`, `conditional_rules` | `FR-DYN-06`..`09` |
| `entity_record_links` | Many-to-many generic record links | `FR-DYN-07` |
| `saved_views` | Named filters, sort, and column configurations | `FR-SRCH-01` |
| `crm_leads` | Leads + conversion links (`converted_customer_id`, etc.) | `FR-CRM-04` |
| `crm_activities` | Unified notes, tasks, reminders, call/meeting logs (`timeline`) | `FR-CRM-05` |
| `attachments` | S3-compatible file metadata + scan status | `FR-CRM-06` |
| `import_jobs`, `export_jobs` | Async CSV import/export job tracking | `FR-IMP-01`, `FR-IMP-02` |

```sql
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE custom_field_definitions
  ADD COLUMN IF NOT EXISTS is_filterable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS formula_spec jsonb,
  ADD COLUMN IF NOT EXISTS lookup_target text,
  ADD COLUMN IF NOT EXISTS conditional_rules jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION enforce_filterable_field_cap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE cnt integer;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NOT NEW.is_filterable THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO cnt FROM custom_field_definitions
  WHERE tenant_id = NEW.tenant_id
    AND target_entity = NEW.target_entity
    AND custom_entity_id IS NOT DISTINCT FROM NEW.custom_entity_id
    AND archived_at IS NULL AND is_filterable = true AND id <> NEW.id;
  IF cnt >= 20 THEN
    RAISE EXCEPTION 'filterable custom field cap (20) exceeded';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_field_definitions_filter_cap
  BEFORE INSERT OR UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION enforce_filterable_field_cap();

-- Expand crm_customers for India GST & search
ALTER TABLE crm_customers
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS state_code char(2);

CREATE TABLE entity_record_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  relation_key text NOT NULL,
  source_entity text NOT NULL,
  source_id uuid NOT NULL,
  target_entity text NOT NULL,
  target_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entity_record_links_uniq UNIQUE (tenant_id, relation_key, source_id, target_id)
);

CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  owner_user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('personal', 'tenant')),
  filters jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort jsonb NOT NULL DEFAULT '{}'::jsonb,
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crm_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  team_id uuid REFERENCES teams (id) ON DELETE SET NULL,
  full_name text NOT NULL,
  company_name text,
  email citext,
  phone text,
  source text NOT NULL DEFAULT 'manual',
  status_key text NOT NULL DEFAULT 'new',
  converted_at timestamptz,
  converted_customer_id uuid REFERENCES crm_customers (id) ON DELETE SET NULL,
  converted_contact_id uuid REFERENCES crm_contacts (id) ON DELETE SET NULL,
  converted_opportunity_id uuid REFERENCES crm_opportunities (id) ON DELETE SET NULL,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_leads_custom_attr_obj CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_leads_custom_attr_size CHECK (octet_length(custom_attributes::text) <= 16384)
);

CREATE TABLE crm_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE CASCADE,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('note', 'task', 'reminder', 'call', 'meeting')),
  subject text NOT NULL,
  body text NOT NULL DEFAULT '',
  due_at timestamptz,
  completed_at timestamptz,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'blocked')),
  uploaded_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('queued', 'dry_run_ready', 'running', 'completed', 'failed')),
  dry_run boolean NOT NULL DEFAULT true,
  total_rows integer NOT NULL DEFAULT 0,
  succeeded_rows integer NOT NULL DEFAULT 0,
  failed_rows integer NOT NULL DEFAULT 0,
  source_object_key text NOT NULL,
  error_report_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  format text NOT NULL CHECK (format IN ('csv', 'json')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  row_count integer NOT NULL DEFAULT 0,
  output_object_key text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes leading with tenant_id + FTS/trigram search
CREATE INDEX entity_record_links_src_idx ON entity_record_links (tenant_id, source_entity, source_id);
CREATE INDEX entity_record_links_tgt_idx ON entity_record_links (tenant_id, target_entity, target_id);
CREATE INDEX saved_views_tenant_entity_idx ON saved_views (tenant_id, entity_key);
CREATE INDEX crm_leads_tenant_status_idx ON crm_leads (tenant_id, status_key) WHERE deleted_at IS NULL;
CREATE INDEX crm_leads_gin_idx ON crm_leads USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_customers_name_trgm_idx ON crm_customers USING GIN (name gin_trgm_ops);
CREATE INDEX crm_activities_entity_idx ON crm_activities (tenant_id, entity_type, entity_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX attachments_entity_idx ON attachments (tenant_id, entity_type, entity_id);
CREATE INDEX import_jobs_tenant_idx ON import_jobs (tenant_id, created_at DESC);
CREATE INDEX export_jobs_tenant_idx ON export_jobs (tenant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saved_views', 'crm_leads', 'crm_activities', 'import_jobs', 'export_jobs']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['entity_record_links', 'saved_views', 'crm_leads', 'crm_activities', 'attachments', 'import_jobs', 'export_jobs']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('005_phase2_crm_metadata.sql');
COMMIT;
```

### 11.3 `006_phase3_orders_inventory.sql` (Phase 3)

| Table | Purpose | FR IDs |
| --- | --- | --- |
| `products`, `price_books`, `price_book_entries` | SKU, HSN/SAC, tax rate bps, UOM, pricing | `FR-ORD-01`, `FR-INV-01` |
| `crm_quotes`, `crm_quote_lines` | Quotations with GST & discount snapshot | `FR-ORD-02`, `FR-ORD-04` |
| `crm_invoices`, `crm_invoice_lines`, `invoice_payments` | GST invoices & manual payment ledger | `FR-ORD-04`..`06` |
| `warehouses`, `warehouse_locations`, `suppliers` | Inventory locations & vendors | `FR-INV-01` |
| `stock_levels`, `stock_movements` | Derived level (`SELECT ... FOR UPDATE`) + append-only ledger | `FR-INV-02`, `FR-INV-03`, `FR-INV-07` |
| `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `goods_receipt_lines` | Inbound procurement & weighted-avg cost | `FR-INV-04` |
| `stock_transfers`, `stock_adjustments`, `stock_counts`, `reorder_rules` | Transfers, counts & low-stock rules | `FR-INV-05`, `FR-INV-06` |

```sql
BEGIN;

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  sku text NOT NULL,
  name text NOT NULL,
  description text,
  kind order_line_kind NOT NULL DEFAULT 'service',
  hsn_sac_code text,
  tax_rate_bps integer NOT NULL DEFAULT 1800 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  unit_of_measure text NOT NULL DEFAULT 'unit',
  track_inventory boolean NOT NULL DEFAULT false,
  tracking_mode text NOT NULL DEFAULT 'none' CHECK (tracking_mode IN ('none', 'batch', 'serial')),
  default_unit_price_minor bigint NOT NULL DEFAULT 0 CHECK (default_unit_price_minor >= 0),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  avg_cost_minor bigint NOT NULL DEFAULT 0 CHECK (avg_cost_minor >= 0),
  active boolean NOT NULL DEFAULT true,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX products_sku_uniq ON products (tenant_id, sku) WHERE deleted_at IS NULL;

CREATE TABLE price_books (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  currency_code char(3) NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE price_book_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  price_book_id uuid NOT NULL REFERENCES price_books (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT price_book_entries_uniq UNIQUE (tenant_id, price_book_id, product_id)
);

CREATE TABLE crm_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  opportunity_id uuid REFERENCES crm_opportunities (id) ON DELETE SET NULL,
  quote_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'converted')),
  currency_code char(3) NOT NULL,
  exchange_rate_micros bigint NOT NULL DEFAULT 1000000 CHECK (exchange_rate_micros > 0),
  place_of_supply_state char(2),
  discount_type text CHECK (discount_type IN ('none', 'percent_bps', 'fixed_minor')),
  discount_value bigint NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  subtotal_minor bigint NOT NULL DEFAULT 0,
  tax_total_minor bigint NOT NULL DEFAULT 0,
  grand_total_minor bigint NOT NULL DEFAULT 0,
  valid_until date,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_quotes_number_uniq UNIQUE (tenant_id, quote_number)
);

CREATE TABLE crm_quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  quote_id uuid NOT NULL REFERENCES crm_quotes (id) ON DELETE CASCADE,
  product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  description text NOT NULL,
  hsn_sac_code text,
  quantity numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  line_discount_minor bigint NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  cgst_minor bigint NOT NULL DEFAULT 0,
  sgst_minor bigint NOT NULL DEFAULT 0,
  igst_minor bigint NOT NULL DEFAULT 0,
  line_total_minor bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE crm_orders
  ADD COLUMN IF NOT EXISTS quote_id uuid REFERENCES crm_quotes (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS exchange_rate_micros bigint NOT NULL DEFAULT 1000000,
  ADD COLUMN IF NOT EXISTS place_of_supply_state char(2),
  ADD COLUMN IF NOT EXISTS discount_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subtotal_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_total_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS grand_total_minor bigint NOT NULL DEFAULT 0;

ALTER TABLE crm_order_lines
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tax_rate_bps integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS line_discount_minor bigint NOT NULL DEFAULT 0;

CREATE TABLE crm_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES crm_customers (id) ON DELETE RESTRICT,
  order_id uuid REFERENCES crm_orders (id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'void')),
  issue_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date NOT NULL DEFAULT CURRENT_DATE,
  currency_code char(3) NOT NULL,
  exchange_rate_micros bigint NOT NULL DEFAULT 1000000 CHECK (exchange_rate_micros > 0),
  seller_gstin text,
  seller_state_code char(2),
  buyer_gstin text,
  place_of_supply_state char(2),
  subtotal_minor bigint NOT NULL DEFAULT 0,
  discount_total_minor bigint NOT NULL DEFAULT 0,
  cgst_total_minor bigint NOT NULL DEFAULT 0,
  sgst_total_minor bigint NOT NULL DEFAULT 0,
  igst_total_minor bigint NOT NULL DEFAULT 0,
  rounding_minor bigint NOT NULL DEFAULT 0,
  grand_total_minor bigint NOT NULL DEFAULT 0,
  amount_paid_minor bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_invoices_num_uniq UNIQUE (tenant_id, invoice_number)
);

CREATE TABLE crm_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES crm_invoices (id) ON DELETE CASCADE,
  product_id uuid REFERENCES products (id) ON DELETE SET NULL,
  description text NOT NULL,
  hsn_sac_code text,
  quantity numeric(18, 4) NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  taxable_value_minor bigint NOT NULL CHECK (taxable_value_minor >= 0),
  tax_rate_bps integer NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  cgst_minor bigint NOT NULL DEFAULT 0,
  sgst_minor bigint NOT NULL DEFAULT 0,
  igst_minor bigint NOT NULL DEFAULT 0,
  line_total_minor bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES crm_invoices (id) ON DELETE RESTRICT,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  method text NOT NULL CHECK (method IN ('bank_transfer', 'upi', 'cheque', 'cash', 'other')),
  reference text,
  paid_on date NOT NULL DEFAULT CURRENT_DATE,
  recorded_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Inventory tables
CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  state_code char(2),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warehouses_code_uniq UNIQUE (tenant_id, code)
);

CREATE TABLE warehouse_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warehouse_locations_code_uniq UNIQUE (tenant_id, warehouse_id, code)
);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  email citext,
  phone text,
  gstin text,
  state_code char(2),
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE stock_levels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  on_hand numeric(18, 4) NOT NULL DEFAULT 0,
  reserved numeric(18, 4) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_levels_uniq UNIQUE (tenant_id, product_id, location_id)
);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_delta numeric(18, 4) NOT NULL CHECK (qty_delta <> 0),
  unit_cost_minor bigint NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  reason text NOT NULL CHECK (reason IN ('goods_receipt', 'sales_issue', 'transfer_out', 'transfer_in', 'adjustment', 'stock_count', 'reversal')),
  source_entity text NOT NULL,
  source_id uuid NOT NULL,
  batch_or_serial text,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  po_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'partially_received', 'received', 'cancelled')),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  total_minor bigint NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_num_uniq UNIQUE (tenant_id, po_number)
);

CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  qty_ordered numeric(18, 4) NOT NULL CHECK (qty_ordered > 0),
  qty_received numeric(18, 4) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders (id) ON DELETE RESTRICT,
  receipt_number text NOT NULL,
  received_by uuid REFERENCES users (id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goods_receipts_num_uniq UNIQUE (tenant_id, receipt_number)
);

CREATE TABLE goods_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  goods_receipt_id uuid NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_lines (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_received numeric(18, 4) NOT NULL CHECK (qty_received > 0),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  order_line_id uuid NOT NULL REFERENCES crm_order_lines (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_reserved numeric(18, 4) NOT NULL CHECK (qty_reserved > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fulfilled', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  from_location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  to_location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty numeric(18, 4) NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('draft', 'completed', 'cancelled')),
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
  qty_delta numeric(18, 4) NOT NULL CHECK (qty_delta <> 0),
  reason_note text NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'cancelled')),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reorder_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  warehouse_id uuid NOT NULL REFERENCES warehouses (id) ON DELETE CASCADE,
  reorder_point numeric(18, 4) NOT NULL CHECK (reorder_point >= 0),
  reorder_qty numeric(18, 4) NOT NULL CHECK (reorder_qty > 0),
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT reorder_rules_uniq UNIQUE (tenant_id, product_id, warehouse_id)
);

-- Allow low_stock on alert_incidents (shared incident table)
ALTER TYPE incident_source ADD VALUE IF NOT EXISTS 'low_stock';
ALTER TABLE alert_incidents
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES products (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS warehouse_id uuid REFERENCES warehouses (id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX alert_incidents_open_low_stock
  ON alert_incidents (tenant_id, product_id, warehouse_id)
  WHERE status <> 'resolved' AND source = 'low_stock';

-- Indexes leading with tenant_id
CREATE INDEX products_tenant_idx ON products (tenant_id) WHERE deleted_at IS NULL;
CREATE INDEX crm_quotes_tenant_cust_idx ON crm_quotes (tenant_id, customer_id) WHERE deleted_at IS NULL;
CREATE INDEX crm_invoices_tenant_cust_idx ON crm_invoices (tenant_id, customer_id);
CREATE INDEX stock_levels_tenant_prod_idx ON stock_levels (tenant_id, product_id);
CREATE INDEX stock_movements_tenant_prod_idx ON stock_movements (tenant_id, product_id, created_at DESC);
CREATE INDEX stock_reservations_tenant_line_idx ON stock_reservations (tenant_id, order_line_id) WHERE status = 'active';
CREATE INDEX purchase_orders_tenant_idx ON purchase_orders (tenant_id, status);

-- Append-only stock_movements for runtime role
REVOKE UPDATE, DELETE ON stock_movements FROM dynamic_crm_runtime;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'price_books', 'price_book_entries', 'crm_quotes', 'crm_invoices', 'warehouses', 'suppliers', 'stock_levels', 'purchase_orders', 'stock_reservations']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'products', 'price_books', 'price_book_entries', 'crm_quotes', 'crm_quote_lines',
    'crm_invoices', 'crm_invoice_lines', 'invoice_payments', 'warehouses', 'warehouse_locations',
    'suppliers', 'stock_levels', 'stock_movements', 'purchase_orders', 'purchase_order_lines',
    'goods_receipts', 'goods_receipt_lines', 'stock_reservations', 'stock_transfers',
    'stock_adjustments', 'stock_counts', 'reorder_rules'
  ]
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('006_phase3_orders_inventory.sql');
COMMIT;
```

### 11.4 `007_phase4_platform_billing.sql` (Phase 4)

| Table | Purpose | FR IDs |
| --- | --- | --- |
| `plans` | SaaS tiers, limits JSON, default modules | `FR-PLAT-04` |
| `tenant_modules` | Per-tenant enabled/disabled modules (`monitoring`, `inventory`, etc.) | `FR-PLAT-04`, `FR-MON-01` |
| `tenant_subscriptions`, `billing_webhook_events`, `platform_invoices` | Razorpay/Stripe subscriptions, idempotency, SaaS GST invoices | `FR-PLAT-05` |
| `platform_admins` | Separate super-admin realm | `FR-PLAT-01` |
| `support_access_grants` | Time-limited audited operator access | `FR-PLAT-02` |
| `tenant_export_requests` | Tenant export & deletion lifecycle | `FR-PLAT-06` |

```sql
BEGIN;

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  price_per_user_minor bigint NOT NULL CHECK (price_per_user_minor >= 0),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  limits jsonb NOT NULL,
  included_modules text[] NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES plans (id),
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'trialing' CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'suspended', 'cancelled')),
  ADD COLUMN IF NOT EXISTS deletion_scheduled_at timestamptz;

CREATE TABLE tenant_modules (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  module_key text NOT NULL CHECK (module_key IN ('core', 'crm', 'orders_billing', 'inventory', 'service_desk', 'monitoring', 'automation_reporting')),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, module_key)
);

CREATE TABLE tenant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  plan_id uuid NOT NULL REFERENCES plans (id),
  gateway text NOT NULL CHECK (gateway IN ('razorpay', 'stripe')),
  gateway_customer_id text,
  gateway_subscription_id text UNIQUE,
  seat_count integer NOT NULL DEFAULT 1 CHECK (seat_count >= 1),
  status text NOT NULL,
  current_period_end timestamptz,
  grace_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_webhook_events_uniq UNIQUE (gateway, event_id)
);

CREATE TABLE platform_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  invoice_number text NOT NULL UNIQUE,
  gateway_payment_id text,
  currency_code char(3) NOT NULL DEFAULT 'INR',
  subtotal_minor bigint NOT NULL,
  cgst_minor bigint NOT NULL DEFAULT 0,
  sgst_minor bigint NOT NULL DEFAULT 0,
  igst_minor bigint NOT NULL DEFAULT 0,
  total_minor bigint NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  full_name text NOT NULL,
  password_hash text NOT NULL,
  mfa_secret_encrypted text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  granted_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  platform_admin_id uuid REFERENCES platform_admins (id) ON DELETE SET NULL,
  reason text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_export_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  requested_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('export', 'delete')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'ready', 'completed', 'failed')),
  object_key text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tenant_modules_tenant_idx ON tenant_modules (tenant_id);
CREATE INDEX support_access_grants_tenant_idx ON support_access_grants (tenant_id, expires_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_modules', 'tenant_subscriptions', 'platform_invoices', 'support_access_grants', 'tenant_export_requests']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('007_phase4_platform_billing.sql');
COMMIT;
```

### 11.5 `008_phase5_automation_webhooks.sql` & `009_phase6_reporting.sql` (Phases 5–6)

| Table | Purpose | FR IDs |
| --- | --- | --- |
| `workflow_rules`, `workflow_runs` | Declarative trigger/condition/action workflows & execution logs | `FR-AUTO-01`, `FR-AUTO-02` |
| `webhook_endpoints`, `webhook_deliveries` | Outbound signed webhooks, SSRF guard, backoff deliveries & replay | `FR-WHK-01` |
| `api_keys` | Public/personal API keys (SHA-256) with scopes & rate budgets | `FR-API-01`, `FR-AUTH-06` |
| `notifications`, `notification_preferences` | In-app notification feed & per-user channel preferences | `FR-NOTIF-02` |
| `report_definitions`, `report_schedules` | Custom report builder definitions & scheduled deliveries | `FR-RPT-01`, `FR-RPT-02` |

```sql
BEGIN;

CREATE TABLE workflow_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  entity_key text NOT NULL,
  trigger_event text NOT NULL CHECK (trigger_event IN ('record.created', 'record.updated', 'status.changed', 'schedule')),
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  rule_id uuid NOT NULL REFERENCES workflow_rules (id) ON DELETE CASCADE,
  entity_id uuid NOT NULL,
  depth integer NOT NULL DEFAULT 1 CHECK (depth BETWEEN 1 AND 3),
  status text NOT NULL CHECK (status IN ('queued', 'succeeded', 'failed', 'halted_loop')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  url text NOT NULL,
  secret_encrypted text NOT NULL,
  events text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0,
  last_http_status integer,
  last_error text,
  next_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  rate_limit_rpm integer NOT NULL DEFAULT 120 CHECK (rate_limit_rpm BETWEEN 10 AND 6000),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  link_path text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_preferences (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_kind text NOT NULL,
  in_app boolean NOT NULL DEFAULT true,
  email boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, user_id, event_kind)
);

CREATE TABLE report_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  name text NOT NULL,
  entity_key text NOT NULL,
  spec jsonb NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('personal', 'tenant')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  report_id uuid NOT NULL REFERENCES report_definitions (id) ON DELETE CASCADE,
  cron_expr text NOT NULL,
  recipient_emails citext[] NOT NULL,
  format text NOT NULL CHECK (format IN ('csv', 'pdf')),
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX workflow_rules_tenant_idx ON workflow_rules (tenant_id, entity_key) WHERE enabled;
CREATE INDEX workflow_runs_tenant_idx ON workflow_runs (tenant_id, created_at DESC);
CREATE INDEX webhook_deliveries_tenant_idx ON webhook_deliveries (tenant_id, endpoint_id, created_at DESC);
CREATE INDEX api_keys_tenant_idx ON api_keys (tenant_id) WHERE revoked_at IS NULL;
CREATE INDEX notifications_tenant_user_idx ON notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX report_definitions_tenant_idx ON report_definitions (tenant_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflow_rules', 'webhook_endpoints', 'report_definitions', 'report_schedules']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'workflow_rules', 'workflow_runs', 'webhook_endpoints', 'webhook_deliveries',
    'api_keys', 'notifications', 'notification_preferences', 'report_definitions', 'report_schedules'
  ]
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('008_phase5_automation_webhooks.sql'), ('009_phase6_reporting.sql');
COMMIT;
```

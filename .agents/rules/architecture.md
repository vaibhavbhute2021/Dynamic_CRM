# Architecture rules

These rules bind every task. Cursor, Antigravity, and any other agent follow them instead of a default stack or a new design. If a request conflicts with this file or with `docs/01_PRD.md` through `docs/12_TRACEABILITY.md`, follow the documents. Do not invent a parallel approach.

## Authority

Before changing behavior, read the matching spec:

- Product behavior: `docs/01_PRD.md`
- Process, hosting, tenancy, modules, API: `docs/02_ARCHITECTURE.md`
- Tables, indexes, RLS: `docs/03_DATABASE_SCHEMA.md` and `docs/sql/`
- Custom fields, formulas, views, `/records/:entity`: `docs/04_DYNAMIC_ENGINE.md`
- Color, shell, and screens: `docs/05_DESIGN_SYSTEM.md`
- Build plan & phase order: `docs/06_BUILD_PLAN.md` and `docs/12_TRACEABILITY.md`
- Domain specs: `docs/07_RBAC.md`, `docs/08_INVENTORY.md`, `docs/09_ORDERS_TAX.md`, `docs/10_PLATFORM_BILLING.md`, `docs/11_SECURITY_COMPLIANCE.md`

A column, route, permission key, metric name, or widget type that the spec does not list is not added in passing. Update the spec in the same change, or do not add it.

## Stack & Hosting

Use only this stack:

- Frontend: Angular 20+ standalone components, signals, reactive forms, Tailwind CSS 4, Angular CDK, Chart.js, Apache ECharts — deployed on **Cloudflare Pages**.
- Backend: Node.js 22, Express 5, TypeScript strict, Zod 3.24, `pg-boss` in-process Postgres queue — deployed on **AWS Lightsail**.
- Database: **AWS Lightsail Managed PostgreSQL 17**, shared schema, `tenant_id` on every tenant row, forced row-level security, `003_native_partition.sql` for `telemetry_metrics` (`002_timescale.sql` optional only on self-hosted TimescaleDB).
- Realtime: Socket.io fed by PostgreSQL `LISTEN/NOTIFY` over a direct unpooled connection.
- Monorepo: npm workspaces, `packages/backend`, `packages/frontend`, `packages/shared-types`.

Do not add React, Vue, Next.js, NestJS, Prisma, TypeORM, Drizzle, GraphQL, tRPC, NgRx, Redux, Kafka, Redis, a second database, MongoDB, or a CSS framework other than Tailwind. Do not add a UI kit.

## Tenancy, RBAC, and data

- Take `tenantId` from request context. Never from the JSON body or the query string.
- Open tenant SQL only inside `withTenant`. Repositories accept the `PoolClient` they are given and do not open transactions or call `pool.query`.
- `set_config('app.tenant_id', value, true)` — the third argument stays `true`.
- Repositories append `scopePredicate(ctx, entity, alias, action)` on every read, update, and delete (`none`, `own`, `team`, `all`, `linked_customer`), in addition to RLS.
- Every output channel (REST, list, export, search, reports, webhooks, realtime, PDFs, email templates) MUST pass rows through `filterFields(ctx, entity, row)`.
- The only cross-tenant SQL is a `SECURITY DEFINER` function already on the allowlist in `docs/03_DATABASE_SCHEMA.md`. A new one is added to that allowlist in the same change.
- Parameterized SQL only. Do not concatenate values into SQL.
- Money on relational columns is `bigint` integer minor units. Inventory quantities are `numeric(18,4)`. Custom currency fields are decimal strings. Never use floats for money or inventory.
- Status values are tenant status keys from `status_definitions`, not new PostgreSQL enums.
- Custom attributes are validated with `compileCustomAttributesSchema` on the merged object from `docs/04_DYNAMIC_ENGINE.md`. Formulas run in the sandboxed AST evaluator — never `eval` or `new Function`.
- Mutating services write `audit_logs` in the same transaction. Secrets are redacted.
- Do not add a column the schema document does not describe.

## API and modules

- Throw `AppError` with a stable code from `@dynamic-crm/shared-types`. Responses never include stacks, SQL, or constraint names.
- Request bodies use Zod `.strict()`.
- Permission checks declare a catalog key from `@dynamic-crm/shared-types` and evaluate tenant RBAC (`roles`, `role_permissions`, `field_permissions`) per `docs/07_RBAC.md`. A new route updates the permission catalog and `docs/12_TRACEABILITY.md` together.
- Optional module routes enforce `moduleGuard` (`404` when disabled for the tenant).
- Each backend module owns its routes, core Zod schemas, repository, and service. CRM calls the dynamic engine and RBAC helpers; it does not reimplement field types or field filtering.
- The access token stays in memory. It is not written to `localStorage`. Refresh cookies use `HttpOnly; Secure; SameSite=Strict` on same-apex subdomains (`app.<domain>`, `api.<domain>`).
- Ingest routes accept ingest credentials, not user access tokens. Platform super-admin routes use the separate `platform_admins` realm and require an active `support_access_grants` row before calling `withTenant`.

## Frontend structure

- `bootstrapApplication`, standalone components, `ChangeDetectionStrategy.OnPush` on every component.
- Signals for session (`SessionStore`), permissions (`PermissionStore`), server snapshots, and live maps (`RealtimeStore`). Reactive forms for input. Do not introduce another global state library.
- The dynamic form factory is the only renderer for custom fields.
- Route guards use `canMatch` and `PermissionStore`. UI strings use typed i18n keys (`$localize`).
- Lists that can exceed 100 rows use the CDK scrolling viewport.

## Scope

Stay inside the v1.1 PRD. Do not build end-customer card charging inside the CRM (manual payments only in P0), SNMP, SSH collection, a per-tenant database, native mobile apps, customer-uploaded server plugins, SCIM, WhatsApp/SMS, or FIFO valuation while doing another phase.

Build phases in `docs/06_BUILD_PLAN.md` and `docs/12_TRACEABILITY.md` are the sequence. Do not skip the RLS isolation or RBAC test suites to start a feature.

## Changing these rules

Do not weaken this file to finish a task. An edit to the rule text is made in `docs/agent-rules/` and copied to `AGENTS.md`, `.cursorrules`, `.cursor/rules/`, and `.agents/rules/` in the same change.

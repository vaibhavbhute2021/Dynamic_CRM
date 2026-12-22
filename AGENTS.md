# Dynamic CRM — binding agent rules

These rules are always on for Cursor, Google Antigravity, and any other coding agent working in this repository. Follow them on every task. Do not substitute a different stack, palette, module layout, or state library.

The same text is installed in:

- `.cursor/rules/` for Cursor (`alwaysApply: true`)
- `.agents/rules/` for Antigravity (`trigger: always_on`)
- `AGENTS.md` and `.cursorrules` for agents that load a root rules file

Edit `docs/agent-rules/` and copy the result into those locations in the same change. Do not weaken the rules to finish a task.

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

# Design-system rules

Every visual change uses `docs/05_DESIGN_SYSTEM.md` and nothing else. Do not pick a new palette, a new shell, or a new component library for a single screen.

## Theme

The product is a light operations console.

- Canvas `#f8fafc` (`bg-slate-50`). Surfaces `#ffffff` (`bg-white`). Muted wells `#f1f5f9` (`bg-slate-100`).
- Text `#0f172a` (`text-slate-900`), secondary `text-slate-800` or `text-slate-700`, muted `text-slate-600`, subtle `text-slate-500`.
- Borders `border-slate-200` and `border-slate-300`.
- Primary action `#0369a1` (`bg-sky-700 text-white hover:bg-sky-800`). Links `text-sky-700`. Focus `focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30`.
- Success `text-emerald-700` on `bg-emerald-50`. Warning `text-amber-700` on `bg-amber-50`. Danger `text-red-700` on `bg-red-50`. Unknown and maintenance `text-slate-600` on `bg-slate-100`.
- Status color is always paired with a word or an icon.

Allowed backgrounds are `bg-white`, `bg-slate-50`, `bg-slate-100`, `bg-sky-50`, `bg-sky-700`, `bg-sky-800`, `bg-emerald-50`, `bg-amber-50`, `bg-red-50`, and `bg-red-700` only on a danger-confirm button. `hover:bg-red-800` is allowed only on that button.

Do not use purple, indigo, pink, orange, lime, fuchsia, teal, or rose utilities on chrome. Do not use arbitrary hex in templates. Do not add gradients, glass, or a dark theme. Do not add `dark:` classes.

## Charts

Series colors, in order: `#0369a1`, `#0f766e`, `#b45309`, `#334155`, `#be123c`, `#047857`. Chart.js and ECharts use this list. `#0f766e` and `#be123c` stay inside charts. Grid lines `#e2e8f0`. Axis labels `#475569`. Tooltip surface white, border `#cbd5e1`, text `#0f172a`.

## Shell and controls

- Font is Tailwind's default sans. No webfont. Metric values, money amounts, SKUs, and ids use `font-mono text-sm`.
- Controls are `rounded-md`. Cards and dialogs are `rounded-lg shadow-sm`. `rounded-full` is only a status dot or an avatar.
- Shell: left nav `w-60 border-r border-slate-200 bg-white`; top bar `h-14 border-b border-slate-200 bg-white`; main `bg-slate-50 p-6`.
- Active nav item `bg-sky-50 text-sky-800`. Inactive `text-slate-700 hover:bg-slate-50`.
- Page title `text-xl font-semibold text-slate-900`. Section title `text-sm font-semibold text-slate-900`.
- Cards `rounded-lg border border-slate-200 bg-white p-4 shadow-sm`.
- Inputs match `docs/04_DYNAMIC_ENGINE.md`: `border-slate-300`, sky focus ring, `text-sm`. Errors `text-sm text-red-700`. Help `text-sm text-slate-600`.
- Primary, secondary, and danger button class strings are copied from `docs/05_DESIGN_SYSTEM.md`. Do not invent a fourth button style.
- Role editor, view builder, workflow builder, report builder, onboarding checklist, and billing screens follow `docs/05_DESIGN_SYSTEM.md` Section 5.

When creating `packages/frontend/src/styles.css`, paste the `:root` token block from `docs/05_DESIGN_SYSTEM.md` unchanged. Do not add color variables.

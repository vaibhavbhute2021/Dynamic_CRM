# Dynamic CRM — System Architecture (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Audience | Engineering and AI implementation agents |
| Governs | Process shape, hosting topology, tenancy, pipelines, modules, and build order |

Behavior is defined in [01_PRD.md](01_PRD.md). DDL and RLS are defined in [03_DATABASE_SCHEMA.md](03_DATABASE_SCHEMA.md). Custom fields, formulas, and generic records are defined in [04_DYNAMIC_ENGINE.md](04_DYNAMIC_ENGINE.md). RBAC is defined in [07_RBAC.md](07_RBAC.md).

---

## 1. Architecture & Deployment Topology

Dynamic CRM is a **modular monolith** deployed across a split cloud topology:

- **Frontend (`packages/frontend`):** Angular 20+ standalone SPA built statically and hosted on **Cloudflare Pages** at `https://app.<domain>`.
- **Backend (`packages/backend`):** One Node.js 22 deployable process serving the Express 5 REST API, Socket.io `/realtime` gateway, `pg-boss` background worker, and optional monitoring pull/breach scanners on **AWS Lightsail** (`https://api.<domain>`, behind Lightsail TLS proxy / LB).
- **Database:** **AWS Lightsail Managed PostgreSQL 17** (`ap-south-1` Mumbai primary) using shared schema, `tenant_id` on every tenant row, forced RLS, and native monthly partitions ([003_native_partition.sql](sql/003_native_partition.sql)) for `telemetry_metrics`.

```text
                ┌──────────────────────────────────────────────┐
                │  Cloudflare Pages (app.<domain>)             │
                │  Angular 20+ standalone SPA, signals, CDK    │
                └──────────────────────┬───────────────────────┘
                                       │ HTTPS + WSS (same apex site)
                                       ▼
                ┌──────────────────────────────────────────────┐
                │  AWS Lightsail TLS / LB (api.<domain>)       │
                │  trust proxy, HSTS, sticky WS / WS transport │
                └──────────────────────┬───────────────────────┘
                                       │
                                       ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Node.js 22 Process (Express 5, TS strict, pg-boss, Socket.io)       │
│                                                                      │
│  requestId → helmet → cors → bodyLimit → pg rateLimit → accessLog   │
│    → auth (EdDSA kid / API key / ingest / super-admin)               │
│    → loadSession (token_version + roles.revision + tenant status)    │
│    → moduleGuard (404 if disabled) → authorize(permissionKey)        │
│    → controller → service (plan limits + filterFields) → withTenant()│
│                                                                      │
│  In-process pg-boss workers (emails, webhooks, imports, workflows)   │
│  Dedicated direct PG connection for LISTEN/NOTIFY (dynamic_crm_events)│
└──────────────┬───────────────────────────────────┬───────────────────┘
               │ SQL (dynamic_crm_runtime, RLS)    │ NOTIFY / pg-boss
               ▼                                   ▼
┌──────────────────────────────────────────────────────────────────────┐
│  AWS Lightsail Managed PostgreSQL 17                                 │
│  relational core │ JSONB + expr indexes │ stock ledger │ partitions  │
└──────────────────────────────────────────────────────────────────────┘
```

### 1.1 Split Hosting Rules (Cloudflare Pages + AWS Lightsail)

1. **Same Apex Domain:** `app.<domain>` (Cloudflare Pages) and `api.<domain>` (Lightsail) share one apex eTLD+1 so `HttpOnly; Secure; SameSite=Strict; path=/api/v1/auth` refresh cookies are accepted on `fetch(..., { credentials: 'include' })` without weakening `SameSite` to `None`.
2. **Explicit API Origin & CORS:** Because Cloudflare Pages serves static files without an `/api` proxy, the Angular app configures `apiBaseUrl` and `wsUrl` (`https://api.<domain>`). Express CORS sets `credentials: true` and matches `CORS_ORIGINS` strictly (no reflected origin).
3. **SPA Routing Fallback:** Cloudflare Pages build output MUST NOT emit `404.html`, allowing Cloudflare Pages to serve `index.html` (`200`) for deep client routes.
4. **Proxy Trust:** Express sets `app.set('trust proxy', env.TRUST_PROXY_HOPS)` (default `1` behind Lightsail Nginx/Caddy/LB; `2` if Cloudflare orange-cloud proxies `api.<domain>`) so rate limiting and audit IP logging record the real client IP.
5. **WebSocket Multi-Replica Safety:** Socket.io client uses `transports: ['websocket']` when scaling beyond 1 Lightsail instance (avoiding cross-replica HTTP long-polling splits), and LB health checks hit `GET /healthz`.

---

## 2. Decision Log (v1.1)

| Decision | Choice | Why it fits v1.1 |
| --- | --- | --- |
| Tenancy | Shared schema, `tenant_id`, forced RLS + `scopePredicate` | Supports 200–400 tenants cleanly; tenant export/import/delete handles single-tenant portability. |
| RBAC | Static permission catalog in `@dynamic-crm/shared-types`; roles, grants, scopes & field permissions in DB (`roles.revision`) | Tenants customize roles/fields without deploys while keeping code enforcement authoritative. |
| Optional Modules | `tenant_modules` table + `moduleGuard` middleware | Non-IT buyers disable `monitoring` or `service_desk` cleanly (`404` + zero scanner load). |
| Generic + Dedicated APIs | `/api/v1/records/:entity` for metadata entities + dedicated services for orders, stock ledger, SLA tickets, billing | Rapid entity customization without losing ACID guarantees on money, GST, or stock. |
| Job Queue | `pg-boss` inside the Node.js monolith | Durable retries, dead letters, and backoff for email, webhooks, CSV imports, workflows, and reports without Redis/Kafka. |
| Rate Limiting | PostgreSQL-backed `rate_limit_buckets` | Shared budgets across API replicas without adding Redis. |
| Key Rotation | JWT `kid` header + `JWT_ED25519_KEYS` JSON map | Zero-downtime rotation of Ed25519 signing keys. |
| Telemetry Storage | Lightsail Managed PostgreSQL 17 + `003_native_partition.sql` + `date_trunc('minute', ...)` | Compatible with AWS Lightsail Managed PostgreSQL (no TimescaleDB required); `002_timescale.sql` remains optional for self-hosted clusters. |
| `LISTEN/NOTIFY` | Direct unpooled PostgreSQL connection (`DIRECT_DATABASE_URL` fallback `DATABASE_URL`) | Transaction-mode connection poolers break `LISTEN`; direct connection keeps realtime reliable. |
| Money & Quantities | `bigint` integer minor units for money; `numeric(18,4)` for inventory quantities; decimal strings for custom currency | Exact arithmetic across GST, multi-currency, and stock ledgers. |

---

## 3. Monorepo & Package Layout

Package manager: **npm workspaces**. TypeScript `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. Node.js 22 LTS.

```text
dynamic-crm/
├── AGENTS.md
├── .cursorrules / .cursor/rules/ / .agents/rules/
├── package.json                        # workspaces: ["packages/*"]
├── tsconfig.base.json
├── docker-compose.yml                  # local postgres 17, backend, frontend
├── Dockerfile.backend                  # AWS Lightsail backend image
├── Dockerfile.frontend                 # local dev/container parity
├── docs/
└── packages/
    ├── shared-types/                   # @dynamic-crm/shared-types
    │   └── src/
    │       ├── index.ts
    │       ├── permission-catalog.ts   # static {resource}.{action} keys & scope options
    │       ├── modules.ts              # ModuleKey union & metadata
    │       ├── custom-fields.ts        # Field DTOs, formula AST types, view DTOs
    │       ├── metrics.ts              # Monitoring metric catalog & units
    │       ├── money.ts                # ISO 4217 exponents & minor-unit math
    │       ├── gst.ts                  # India GST types & state codes
    │       └── api-error.ts            # AppError codes union
    ├── backend/                        # @dynamic-crm/backend
    │   └── src/
    │       ├── main.ts                 # boot, role assertion, pg-boss start, listen
    │       ├── app.ts                  # Express 5 app factory
    │       ├── config/env.ts           # Zod-parsed env (Lightsail/DB/keys/S3/Razorpay/SES)
    │       ├── context/als.ts          # AsyncLocalStorage RequestContext
    │       ├── db/
    │       │   ├── pool.ts
    │       │   ├── with-tenant.ts      # set_config('app.tenant_id', $1, true)
    │       │   ├── privileged.ts       # ONLY file calling SECURITY DEFINER functions
    │       │   └── sql.ts              # parameterized SQL helper
    │       ├── middleware/
    │       │   ├── request-id.ts
    │       │   ├── authenticate.ts     # EdDSA JWT (kid), API key, support grant
    │       │   ├── superadmin-auth.ts  # Separate platform_admins realm
    │       │   ├── ingest-auth.ts      # Monitoring ingest credential
    │       │   ├── module-guard.ts     # 404 when tenant module disabled
    │       │   ├── authorize.ts        # Evaluates permission key + effective RBAC
    │       │   ├── rate-limit.ts       # Postgres rate_limit_buckets
    │       │   └── error-handler.ts
    │       ├── modules/
    │       │   ├── auth/               # Login, refresh, MFA, reset, verify, invite, SSO
    │       │   ├── rbac/               # Roles, grants, field_permissions, teams, filterFields, scopePredicate
    │       │   ├── platform/           # Super-admin, signup/templates, plans, billing webhooks, export/delete
    │       │   ├── dynamic-engine/     # Fields, entities, layouts, statuses, formulas, generic /records/:entity
    │       │   ├── crm/                # Customers, contacts, leads, opportunities, activities, attachments
    │       │   ├── orders-billing/     # Products, price books, quotes, orders, invoices, GST, PDF, payments
    │       │   ├── inventory/          # Warehouses, POs, receipts, stock_movements, reservations, reconciliation
    │       │   ├── service-desk/       # Tickets, comments, pure sla-clock.ts
    │       │   ├── monitoring/         # Optional: nodes, ingest, probes, metrics
    │       │   ├── alerts/             # Shared alert_incidents + monitoring alert_rules
    │       │   ├── automation/         # Workflow engine + loop guard
    │       │   ├── webhooks/           # Outbound signed webhooks + SSRF guard
    │       │   ├── reports/            # Saved views, report builder, scheduled reports
    │       │   ├── search/             # Global FTS + trigram search
    │       │   ├── import-export/      # Queued CSV import + formula-safe export
    │       │   ├── dashboards/         # Role/personal dashboard layouts + summary
    │       │   ├── notifications/      # Notifier port (SES/Postmark/Resend), in-app, intents
    │       │   └── audit/              # Transactional audit_logs + redaction
    │       ├── realtime/
    │       │   ├── gateway.ts          # Socket.io /realtime
    │       │   └── notify-listener.ts  # Direct PG LISTEN dynamic_crm_events
    │       └── jobs/                   # pg-boss handlers & optional scanners
    └── frontend/                       # @dynamic-crm/frontend (Cloudflare Pages)
        └── src/
            ├── environments/           # apiBaseUrl & wsUrl for local vs Cloudflare Pages
            └── app/
                ├── core/
                │   ├── auth/           # SessionStore, PermissionStore, *can directive, canMatch
                │   ├── i18n/           # Typed translation keys & Intl formatters
                │   ├── realtime/       # Socket.io -> signals
                │   └── http/           # Auth/refresh/422 error interceptor
                ├── shared/ui/          # dynamic-form, virtual-table, timeline, attachments
                └── features/           # crm, records, orders, inventory, tickets, monitoring, reports, settings, platform
```

### 3.1 Runtime Versions & Approved Dependencies

| Piece | Version / Library |
| --- | --- |
| Node.js | 22 LTS |
| TypeScript | 5.6+, strict |
| Express / Zod | Express 5, Zod 3.24 |
| Queue | `pg-boss` (PostgreSQL-backed, MIT) |
| Frontend | Angular 20+ standalone, Tailwind CSS 4, Angular CDK, Chart.js, Apache ECharts |
| Realtime | Socket.io 4 |
| Database | PostgreSQL 17 (Lightsail Managed PostgreSQL + `003_native_partition.sql`) |
| Password / MFA | `argon2` (Argon2id), `otplib` / RFC 6238 TOTP |
| Storage & Email | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, `@aws-sdk/client-sesv2` (or Resend/Postmark adapter) |
| PDF | `pdfkit` or deterministic server-side HTML/PDF renderer (MIT/Apache-2.0 only; no GPL/AGPL) |

### 3.2 Environment Variables

| Variable | Consumer | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | API | Runtime connection (`dynamic_crm_runtime`, `NOBYPASSRLS`) |
| `DIRECT_DATABASE_URL` | API | Unpooled direct PG URL for `LISTEN/NOTIFY` (defaults to `DATABASE_URL` if unpooled) |
| `DATABASE_MIGRATION_URL` | Migration job | Migrator role (`dynamic_crm_migrator`) |
| `JWT_ED25519_ACTIVE_KID` | API | Active signing `kid` |
| `JWT_ED25519_KEYS` | API | JSON map `{ "<kid>": { "privateKey"?: "...", "publicKey": "..." } }` |
| `PLATFORM_JWT_KEYS` | API | Separate Ed25519 key map for `platform_admins` realm |
| `CORS_ORIGINS` | API | Exact frontend origins (e.g., `https://app.yourdomain.com`) |
| `TRUST_PROXY_HOPS` | API | Reverse proxy hops (`1` on Lightsail) |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | API | Attachments & tenant exports |
| `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_PROVIDER_KEY` | API | `ses` / `postmark` / `resend` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | API | SaaS subscription billing |
| `TURNSTILE_SECRET_KEY` | API | Public web-to-lead & signup verification |
| `API_BASE_URL`, `WS_URL` | Frontend build | `https://api.yourdomain.com` for Cloudflare Pages |

Boot assertion (mandatory): API exits non-zero if `DATABASE_URL` connects as superuser or `rolbypassrls = true`.

---

## 4. Request, RBAC & Data Pipeline

### 4.1 Middleware Order

```text
1.  requestId          ensure x-request-id
2.  security headers   helmet (HSTS in production)
3.  cors               strict CORS_ORIGINS, credentials: true
4.  json body          64 KiB CRM, 256 KiB /ingest, raw-body capture for webhook HMAC
5.  rate limit         Postgres rate_limit_buckets (login, reset, signup, web-to-lead, api-key, ingest, default)
6.  access log         JSON log, auth/ingest bodies omitted
7.  route match
8.  authenticate       EdDSA JWT (kid lookup) OR personal/public API key OR ingest OR superadmin
9.  load_session       verify token_version, status = active, roles.revision, tenant.status = active
10. moduleGuard        404 NOT_FOUND when required module is disabled for tenant
11. authorize          check permissionCatalog key in user's effective permissions (and recent MFA if dangerous)
12. controller         reads ALS context via requireContext() — never body/query tenantId
```

### 4.2 RequestContext & `withTenant`

```ts
export interface RequestContext {
  requestId: string;
  tenantId: string;
  userId: string | null;
  roleIds: readonly string[];
  rolesRevision: number;
  customerId: string | null;          // linked_customer scope
  teamIds: readonly string[];         // team scope
  effectivePermissions: EffectivePermissions | null;
  ingestNodeId: string | null;
  supportGrantId: string | null;      // set only during audited platform support access
  ip: string;
}
```

- `withTenant(tenantId, run)` executes `BEGIN`, `SELECT set_config('app.tenant_id', $1, true)`, `run(client)`, `COMMIT` (or `ROLLBACK`).
- Repositories accept `PoolClient` and MUST NEVER import `pool`.
- Repositories apply `scopePredicate(ctx, entity, tableAlias)` on every `SELECT`, `UPDATE`, and `DELETE` (`all`, `team`, `own`, `linked_customer`, `none`).
- Every output channel (REST JSON, list responses, CSV/JSON export, global search, report builder, outbound webhooks, Socket.io events, PDFs, email templates) passes serialized entities through `filterFields(ctx, entity, row)`.

### 4.3 HTTP API Surface (Summary)

All routes under `/api/v1` (unless marked `/public` or `/platform`):
- **Auth:** `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/verify-email`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/invitations/accept`, `/auth/mfa/enroll`, `/auth/mfa/verify`, `GET/DELETE /auth/sessions`, `GET/POST/DELETE /auth/api-tokens`.
- **RBAC:** `GET/POST/PATCH/DELETE /roles`, `PUT /roles/:id/permissions`, `PUT /roles/:id/field-permissions`, `GET/POST/PATCH /users`, `GET/POST/PATCH /teams`.
- **Metadata & Generic Records:** `GET/POST/PATCH /custom-entities`, `GET/POST/PATCH /custom-fields`, `POST /custom-fields/:id/archive`, `GET/PUT /status-lifecycles/:entity`, `GET/POST/PATCH/DELETE /records/:entity`, `POST /records/:entity/bulk`, `GET/POST/PATCH/DELETE /saved-views`.
- **CRM:** `/customers`, `/customers/:id/contacts`, `/leads`, `/leads/:id/convert`, `/opportunities`, `/activities`, `/attachments/presign`, `/attachments/:id/download`.
- **Public:** `POST /public/signup`, `POST /public/web-to-lead/:tenantSlug`, `POST /public/webhooks/razorpay` (and `/stripe`).
- **Orders & Inventory:** `/products`, `/price-books`, `/quotes`, `/quotes/:id/convert`, `/orders`, `/orders/:id/lines`, `/procurement`, `/invoices`, `/invoices/:id/payments`, `/invoices/:id/pdf`, `/warehouses`, `/suppliers`, `/purchase-orders`, `/goods-receipts`, `/stock-levels`, `/stock-movements`, `/stock-transfers`, `/stock-adjustments`, `/stock-counts`.
- **Service Desk (`service_desk`):** `/tickets`, `/tickets/:id/comments`, `/sla-contracts`.
- **Monitoring (`monitoring`):** `/nodes`, `/nodes/:id/metrics`, `/alert-rules`, `/ingest/credentials`, `/ingest/metrics`, `/ingest/heartbeats`.
- **Shared Alerts, Automation, Reporting:** `/incidents`, `/workflows`, `/webhooks`, `/api-keys`, `/reports`, `/dashboard`, `/notifications`, `/import-jobs`, `/export-jobs`, `/search`, `/audit-logs`, `/tenant/export`, `/openapi.json`.
- **Platform Realm (`/platform/v1`):** `/platform/auth/login`, `/platform/tenants`, `/platform/tenants/:id/suspend`, `/platform/tenants/:id/support-session`.

---

## 5. Background Jobs (`pg-boss`), Realtime & Monitoring

- **`pg-boss` queues:** `email.send`, `webhook.deliver`, `import.csv`, `export.tenant`, `workflow.execute`, `report.scheduled`, `inventory.reconcile`, `telemetry.partition_ensure`, `ingest.purge_receipts`. Per-tenant concurrency limits prevent one tenant from starving the queue.
- **`LISTEN/NOTIFY`:** Channel `dynamic_crm_events` (`< 7000` bytes JSON). Events: `rbac.invalidated`, `schema.invalidated`, `alerts.invalidated`, `notification.created`, `metric.sample`, `node.status`, `incident.opened`, `incident.updated`. Custom-field values are stripped from realtime payloads.
- **Monitoring scanners (Phase 7):** `claim_due_probes` and `claim_stale_heartbeats` join `tenants` (`status = 'active'`) and `tenant_modules` (`module_key = 'monitoring' AND enabled = true`) so disabled tenants incur zero probe or scanner queries.
- **Metric buckets (`003_native_partition.sql`):** Primary path aggregates `telemetry_metrics` via `date_trunc('minute', recorded_at)`; `read_metric_buckets()` is used only when optional `telemetry_1m` exists.

---

## 6. Build Order (Phases 1–8)

1. **Phase 1 — Foundation:** Monorepo (`npm workspaces`), Lightsail/Cloudflare env configs, `000`/`001`/`003` migrations, boot role assertion, RLS isolation tests, DB RBAC (`roles`, `role_permissions`, `field_permissions`, `user_roles`, `teams`), `scopePredicate`, `filterFields`, `pg-boss`, email `Notifier`, auth (reset, verify, invite, lockout, TOTP MFA, `kid` rotation).
2. **Phase 2 — Metadata & CRM Core:** Dynamic engine v1.1 (20-field filter cap + promoted indexes, relationships/formulas/conditional rules P1), generic `/records/:entity`, saved views, global search, CSV import/export, S3 attachments, customers, contacts, leads + web-to-lead, opportunities, activities, audit.
3. **Phase 3 — Orders & Inventory:** Products, price books, quotes, orders, invoices, manual payments, PDF, India GST (`09_ORDERS_TAX.md`), multi-currency, block hours; warehouses, POs, receipts, `stock_movements` ledger, `FOR UPDATE` reservation, low-stock alerts, nightly reconciliation.
4. **Phase 4 — Platform & Billing:** Super-admin realm, audited support grants, signup + templates, plans/quotas/module flags, Razorpay webhooks + dunning, fail-closed suspension, tenant export/import/delete.
5. **Phase 5 — Service Desk & Automation:** Tickets, comments, `sla-clock.ts`, SLA scanners, workflow rules + loop guard, approvals (P1), signed outbound webhooks + SSRF guard, public API keys + OpenAPI, notification preferences.
6. **Phase 6 — Reporting & Dashboards:** Custom report builder, scheduled reports, widget builder, `1500 ms` statement timeouts & row caps.
7. **Phase 7 — Monitoring Module:** Optional `monitoring` flag, nodes, ingest, pull probes, `003_native_partition.sql` metric reads, alert rules, incidents, Socket.io realtime.
8. **Phase 8 — Hardening & Beta:** Security CI gates, SSRF/upload/CSV-injection tests, Lightsail backup/PITR & restore drills, 400-tenant load test, Playwright E2E, DPDP/GDPR legal review, runbooks.

---

## 7. Verification Requirements

All v1.0 tests (`AC-01`..`AC-15`, boot assertion, `date_trunc` fallback) PLUS:
- RBAC test suite (`docs/07_RBAC.md` §6): privilege escalation, last-owner protection, ID-guessing scope checks, `filterFields` across all 9 output channels, multi-role union, `rbac.invalidated` cache flush, cross-tenant role isolation.
- Auth abuse tests: identical known/unknown email responses, lockout after 5 failures, MFA enforcement, `kid` rotation & expired `kid` rejection.
- Inventory concurrency & ledger tests: simultaneous last-unit reservation race (`FOR UPDATE`), ledger sum reconciliation.
- GST calculation tests: exact minor-unit verification of all 6 worked examples in `docs/09_ORDERS_TAX.md`.
- Platform & billing tests: webhook signature + idempotency, plan limit enforcement, suspended tenant fail-closed, support grant expiry/audit, single-tenant export/restore drill.
- Automation & security tests: workflow loop guard (`depth = 3`), webhook SSRF IP/redirect blocklist, CSV formula-injection neutralization, disabled `monitoring` module returning `404` and zero scanner work.

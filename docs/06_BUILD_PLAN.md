# Dynamic CRM — Build Plan and Gap Decisions (v1.1)

| | |
| --- | --- |
| Status | Approved Phase 0 baseline |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Origin | Gap review & build plan promoted to formal Phase 0 governance |

This document records the product and infrastructure decisions that expand Dynamic CRM from the v1.0 MSP-focused blueprint into a commercially sellable, multi-tenant configurable SaaS platform for IT service firms, operations teams, inventory, and order management.

Where this document conflicts with v1.0 specifications, v1.1 specifications reconciled against this document govern.

---

## 1. Architectural & Hosting Decisions (Locked)

| Decision | Choice | Rationale |
| --- | --- | --- |
| Sale model | SaaS only at launch (self-hosted licence deferred) | Preserves recurring SaaS revenue and avoids multi-environment support overhead during Phases 1–8. |
| First market | IT service firms for launch messaging; generic configurable platform under the hood | Monitoring + service desk differentiates for IT firms while optional modules let ops/inventory buyers run without monitoring noise. |
| Pricing | Per-user per-month with three module tiers; 14-day trial, no free plan at launch | Aligns revenue with seats and module footprint; limits enforced in service layer. |
| Frontend hosting | **Cloudflare Pages** (Angular 20+ static SPA) | Global edge CDN for static assets; `app.<domain>` shares apex domain with API so `HttpOnly; Secure; SameSite=Strict` refresh cookies work across subdomain API calls. |
| Backend hosting | **AWS Lightsail** (Node.js 22 modular monolith behind TLS reverse proxy / LB, Mumbai `ap-south-1` primary) | Predictable fixed monthly cost, single-region low latency for India/global launch, compatible with container or systemd deployment. |
| Database engine | **AWS Lightsail Managed PostgreSQL 17 + `003_native_partition.sql`** | Lightsail Managed PostgreSQL does not ship TimescaleDB. Native monthly declarative partitioning + `date_trunc('minute', ...)` aggregate query is the primary supported path. `002_timescale.sql` remains documented as an optional self-hosted upgrade path. |
| Payments | **Razorpay** (INR primary at launch); **Stripe** interface ready for international expansion | Matches India launch + GST invoicing requirements; gateway-agnostic webhook idempotency table supports both. |
| Tax scope | India GST (CGST + SGST intra-state, IGST inter-state, HSN/SAC, rounding) | Required for first commercial launch in India. |
| Multi-role conflict policy | **Union** (most permissive scope and field access wins across assigned roles) | Predictable for admins; documented in role editor UI and `docs/07_RBAC.md`. |
| Custom-field filtering | Capped at **20 filterable custom fields per entity** with promoted partial expression indexes | Prevents unbounded JSONB full scans and index bloat. |
| Languages | English copy at launch, **i18n framework (`$localize` / typed i18n keys) from day one**, per-user timezone and locale | Prevents expensive string extraction retrofits later. |
| Brand & domain | Keep `dynamic-crm` internal package/identifier namespace; commercial product brand configurable via tenant/platform config | Avoids churn in package names (`@dynamic-crm/*`) while supporting a commercial brand domain. |

---

## 2. Changes Applied to v1.0 Architecture

| v1.0 Reference | v1.0 Design | v1.1 Change |
| --- | --- | --- |
| `02_ARCHITECTURE.md` §3.1 `roles.ts`, `permissions.ts` | Static 4-role union & hardcoded matrix | Static **permission catalog** (`{resource}.{action}`) remains in `@dynamic-crm/shared-types`. Roles, role permissions, scopes, and field permissions live in DB per tenant (`07_RBAC.md`). |
| `02_ARCHITECTURE.md` §4.5 route table | Routes name hardcoded roles (`admin`, `technician`) | Every route declares a permission key (e.g., `tickets.update`). `authorize` evaluates effective permissions. |
| `02_ARCHITECTURE.md` §4.3 `scopeCustomer` | Hardcoded `client_viewer` check | Generalized `scopePredicate(ctx, entity)` supporting `none`, `own`, `team`, `all`, and `linked_customer`. |
| `02_ARCHITECTURE.md` §6.3 `token_version` | Bumped only per user | Added `roles.revision`. `load_session` returns max/combined revision or user role revision; role edits bump `roles.revision` and emit `rbac.invalidated`. |
| `02_ARCHITECTURE.md` §1, §7 | Monitoring baked into core | Monitoring is an optional per-tenant module (`tenant_modules`). Disabled modules return `404` and skip scanner loops. Core uses neutral terms (`assignee`, `record`, `owner`). |
| `02_ARCHITECTURE.md` §3.1 module endpoints | Separate module routes per entity | Added generic `/api/v1/records/:entity` API + metadata-driven list/detail/form UI. Dedicated services retained where integrity matters (orders, stock ledger, tickets/SLA, billing). |
| `02_ARCHITECTURE.md` §4.1 rate limit | Store unspecified (in-process) | Shared PostgreSQL-backed rate limit store (`rate_limit_buckets`) so multiple replicas share budgets. |
| `02_ARCHITECTURE.md` §5.3, §5.5 `setImmediate` / scanners | In-process `setImmediate` without retry | Added Postgres-backed queue (**`pg-boss`**) inside the same Node.js process for email, webhooks, CSV imports, workflows, and scheduled reports. |
| `02_ARCHITECTURE.md` §6.2 one signing key | Single Ed25519 key pair | Added JWT `kid` header and dual-key verification (`JWT_ED25519_KEYS` / primary + previous public key) for zero-downtime key rotation. |
| `02_ARCHITECTURE.md` §2 tenancy | Shared schema without per-tenant portability | Added self-serve/admin tenant export, import validation, and tenant deletion lifecycle. |
| `02_ARCHITECTURE.md` §3.3 TimescaleDB | Required `timescale/timescaledb` | Primary deployment targets **Lightsail Managed PostgreSQL 17 + `003_native_partition.sql`** (`date_trunc` fallback). `002_timescale.sql` is optional for self-hosted monitoring-heavy clusters. |
| `02_ARCHITECTURE.md` §5.6 `LISTEN/NOTIFY` | Unspecified pooling note | Dedicated direct PostgreSQL connection (`DIRECT_DATABASE_URL` fallback to `DATABASE_URL` when unpooled) bypassing any transaction pooler. |
| `02_ARCHITECTURE.md` §3.1, §3.3 deployment | Combined Nginx/Docker frontend + backend | Split hosting: Angular SPA on **Cloudflare Pages**, Node.js API/Socket.io on **AWS Lightsail**, same-apex subdomains (`app.<domain>`, `api.<domain>`). |

---

## 3. Product Shape: Core + Optional Modules

| Module Key | Contents | Availability |
| --- | --- | --- |
| `core` | Users, customizable roles/RBAC, audit, custom fields/entities, generic `/records/:entity`, activities, saved views, global search, CSV import/export, attachments, public API, webhooks, email/in-app notifications | Always enabled |
| `crm` | Customers, contacts, leads (incl. web-to-lead), opportunities | Plan / toggle |
| `orders_billing` | Products, price books, quotes, sales orders, invoices, manual payments, GST tax engine, PDF output, block hours | Plan / toggle |
| `inventory` | Warehouses, locations, suppliers, purchase orders, goods receipts, append-only stock ledger, reservations, transfers, counts, reorder alerts | Plan / toggle |
| `service_desk` | Tickets, comments, SLA contracts & business-hours clock, breach & escalation scanners | Plan / toggle |
| `monitoring` | Monitored nodes, ingest credentials, push/pull checks, alert rules, metric series, live websocket telemetry | Plan / toggle |
| `automation_reporting` | Workflow rules engine, approval steps, custom report builder, scheduled email reports, dashboard widget builder | Plan-gated upsell |

Industry templates (`it_services`, `ops_helpdesk`, `distribution_inventory`) seed roles, entities, fields, statuses, and dashboard layouts as **configuration data** during onboarding.

---

## 4. Prioritized Feature Scope

- **P0 (Blocks first paying customer):** Customizable RBAC (roles, scopes, field permissions); password reset, email verification, user invitations, login lockout; TOTP MFA + recovery codes + tenant "require MFA" policy; platform super-admin auth realm + time-limited audited support access; self-signup & industry template onboarding; plans/limits/module flags; Razorpay billing + GST invoices; activities & timeline; leads & web-to-lead; saved views, filters, bulk edit, global search; CSV import/export; S3-compatible attachments; products, price books, quotes, orders, invoices, manual payments, PDF, GST, multi-currency; inventory ledger & reservations; workflow rules; outbound signed webhooks; OpenAPI + scoped public API keys; transactional email (`SES`/`Postmark`/`Resend` adapter) + in-app notifications; i18n framework & onboarding checklist.
- **P1 (Needed for General Availability):** OIDC SSO (Google, Microsoft) & SAML; session revoke list & personal API tokens; tenant branding & custom domain; usage metering & tenant health; entity relationships (lookup/M2M), formula & rollup fields, conditional layouts; duplicate detection/merge & soft-delete recycle bin; teams, territories & assignment rules; credit notes, returns, recurring invoices, payment links; approvals & configurable SLA policies; custom report builder, scheduled reports & dashboard widget builder; Zapier/Make connector; responsive mobile layouts & keyboard shortcuts.
- **P2 (Post-launch / Later — PRD placeholder only, no Phase 2 design):** SCIM provisioning; inbound email-to-ticket, email/calendar two-way sync; WhatsApp Business & SMS notifications; FIFO inventory valuation; PWA offline & camera barcode scanning.

---

## 5. Build Phases and Exit Criteria (Phases 1–8)

| Phase | Scope | Exit Criteria |
| --- | --- | --- |
| **0. Decisions & Spec v1.1** | Lock Section 1–4 decisions, produce v1.1 specs (`01`–`12`, `CHANGELOG.md`), update agent rules | Every Section 2 change and every P0/P1 item has a FR ID, AC, schema table, and traceability row |
| **1. Foundation** | Monorepo scaffold (`npm workspaces`), Lightsail/Cloudflare env configs, `000`/`001`/`003` migrations, boot role assertion, RLS isolation tests, DB RBAC (`roles`, `role_permissions`, `field_permissions`, `user_roles`, `teams`), `scopePredicate`, `filterFields`, `pg-boss` queue, email `Notifier` adapter, password reset, email verification, invitations, login lockout, TOTP MFA, key rotation (`kid`) | RLS isolation suite green; full RBAC test matrix (`07_RBAC.md`) green; auth & MFA flows pass end-to-end; identical unknown/known email responses verified |
| **2. Metadata & CRM Core** | Dynamic engine v1.1 (relationships, formulas, rollups, layouts, conditional rules, filterable-field cap + promoted indexes), generic `/records/:entity` API + UI, saved views, global search, CSV import (dry run) & export (`filterFields`), S3 attachments, customers, contacts, leads & web-to-lead, opportunities, activities & timeline, audit | Admin adds entity, fields, layout, and status lifecycle with zero deploy; `AC-10` & `AC-11` pass; 10,000-row CSV import completes cleanly; all output channels enforce `filterFields` |
| **3. Orders & Inventory** | Products, price books, quotes → sales orders → invoices → manual payments, PDF generation, GST engine (`09_ORDERS_TAX.md`), multi-currency, block hours; warehouses, locations, suppliers, purchase orders, goods receipts, append-only `stock_movements`, `FOR UPDATE` reservation, low-stock alerts, nightly ledger reconciliation | Concurrent reservation race test passes with zero oversell; reconciliation proves `SUM(movements) == stock_levels`; GST totals match all 6 worked examples to the minor unit |
| **4. Platform & Billing** | Separate super-admin auth realm, audited time-limited support access grant, self-signup + industry template seeding, plans/quotas/module flags enforcement, Razorpay (and Stripe interface) subscription webhooks + idempotency, dunning, fail-closed suspension, tenant export/import/delete | Stranger signs up, picks template, subscribes, hits plan limit; suspended tenant fails closed on HTTP, ingest, and jobs; single-tenant export/restore drill passes |
| **5. Service Desk & Automation** | Tickets, comments, SLA clock (`sla-clock.ts` pure function), SLA breach & escalation scanners, workflow rules engine (`pg-boss` with loop guard & tenant cap), approval steps, signed outbound webhooks with retry & replay, user notification preferences, public API keys + OpenAPI | `AC-05` & `AC-06` pass; workflow infinite-loop guard verified; webhook HMAC + SSRF guard + retry/replay pass |
| **6. Reporting & Dashboards** | Custom report builder (filters, group-by, aggregates), scheduled email reports, dashboard widget builder, statement timeouts (`1500ms`) & row caps | Reports & exports pass `scopePredicate` + `filterFields`; timeouts prevent tenant DB starvation |
| **7. Monitoring Module** | Optional `monitoring` module flag, nodes, ingest credentials, push/pull checks, heartbeat & resource ingest, `003_native_partition.sql` `date_trunc` metric read, alert rules, incidents, Socket.io realtime fan-out | `AC-07`, `AC-08`, `AC-09` pass; disabled `monitoring` module returns `404` and executes zero probe/scanner work |
| **8. Hardening & Beta** | Production checklist (CI security scans, SSRF/upload/CSV-injection tests, backup/PITR & restore drill on Lightsail, 200-tenant load test, Playwright E2E, DPDP/GDPR legal review, runbooks, help center) | All "Before First Paying Customer" readiness gates green; staging NFR-02/NFR-03 benchmarks recorded |

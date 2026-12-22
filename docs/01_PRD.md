# Dynamic CRM — Product Requirements (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Audience | Product, engineering, and AI implementation agents |
| Governs | Behavior of the multi-tenant SaaS platform across Phases 1–8 |

Related: [architecture](02_ARCHITECTURE.md), [schema](03_DATABASE_SCHEMA.md), [dynamic engine](04_DYNAMIC_ENGINE.md), [design system](05_DESIGN_SYSTEM.md), [build plan](06_BUILD_PLAN.md), [RBAC](07_RBAC.md), [inventory](08_INVENTORY.md), [orders & tax](09_ORDERS_TAX.md), [platform & billing](10_PLATFORM_BILLING.md), [security & compliance](11_SECURITY_COMPLIANCE.md), [traceability](12_TRACEABILITY.md).

---

## 1. Product Vision

Dynamic CRM is a commercial, multi-tenant SaaS business operations platform built for IT service firms, operations teams, and inventory/order-driven businesses. Every tenant shapes its own entities, custom fields, status lifecycles, forms, customizable roles, record scopes, field permissions, workflows, and dashboards without a code deploy.

The platform ships a **core** foundation plus **optional modules** (`crm`, `orders_billing`, `inventory`, `service_desk`, `monitoring`, `automation_reporting`) controlled per tenant by subscription plan and feature flags. Industry templates (`it_services`, `ops_helpdesk`, `distribution_inventory`) seed starter configuration on signup.

Core platform terminology stays industry-neutral (`record`, `assignee`, `owner`, `customer`). IT-specific terms (`node`, `agent`, `heartbeat`) live strictly inside the `monitoring` module and the `it_services` template.

### 1.1 Design Envelope & Quotas

| Dimension | Default Envelope |
| --- | --- |
| Tenants on shared database | 200 active (load-tested at 2× = 400 tenants) |
| Typical tenant | 40–200 customer accounts, 5–50 users, up to 300 monitored nodes (if enabled) |
| Metric ingest (monitoring on) | ~1,000 samples/s average, burst 5,000 samples/s for 1 minute |
| API replicas | 2 stateless Node.js replicas behind AWS Lightsail TLS proxy / LB |
| Custom fields | Max 50 active fields per target entity per tenant; max **20 filterable** custom fields per entity |
| Custom entities | Max 20 active custom entities per tenant |
| Enum options | Max 100 options per enum field |
| Custom attribute payload | Max 16 KiB serialized JSON per row |
| Dashboard | Max 8 widgets per layout |
| Plan limits | Users, records, storage bytes, monthly API calls, workflow runs/day enforced in service layer |

### 1.2 Explicitly Out of Scope (Not Built in Phases 1–8)

- End-customer card charging directly inside Dynamic CRM (Phase 3 records manual payments; P1 adds payment links; *SaaS platform subscription billing* via Razorpay/Stripe IS in scope in `FR-PLAT-05`).
- SNMP, WMI, SSH, or agentless credential storage for customer servers.
- Per-tenant databases or per-tenant PostgreSQL schemas (isolation is shared schema + `tenant_id` + forced RLS, with per-tenant export/import/delete for portability).
- Native iOS/Android mobile apps, arbitrary customer-uploaded server plugins/JavaScript.
- Kafka, Redis (unless later justified beyond Postgres quotas), MongoDB, or a separate metrics database.

### 1.3 P2 "Later" Items (No Design in v1.1)

The following items are acknowledged on the roadmap as **P2 (Later)** and MUST NOT be implemented during Phases 1–8:
- SCIM user provisioning (`FR-AUTH-07`, P2)
- Inbound email-to-ticket parsing and two-way email/calendar sync (`FR-CRM-13`, P2)
- WhatsApp Business API and SMS delivery channels (`FR-NOTIF-03`, P2)
- FIFO inventory valuation (`FR-INV-08`, P2 — weighted average is P0)
- Offline PWA & camera barcode scanning (`FR-EXP-03`, P2)

---

## 2. Personas & Starter Roles

Roles are tenant-customizable data (`docs/07_RBAC.md`), not fixed code unions. Templates seed starter roles:
- **Owner** (system role, immutable, at least one active Owner per tenant): Full tenant access including billing, user/role management, and support-access grants.
- **Admin** (system-editable starter): Full operational and metadata configuration access.
- **Technician / Assignee** (template starter): Works tickets, activities, and (if enabled) monitoring incidents.
- **Account / Sales Manager** (template starter): Works leads, customers, opportunities, quotes, orders, invoices.
- **Warehouse / Ops Clerk** (distribution template starter): Works purchase orders, goods receipts, stock transfers, counts.
- **Linked Customer Viewer** (template starter): External customer user scoped via `linked_customer` (`users.customer_id`) to their own company's records and `read`/`write` fields only.

---

## 3. Tenancy & Identity Concepts

- **Tenant:** An MSP, consultancy, or business workspace (`tenants`). Isolation boundary.
- **User:** Authenticated principal belonging to one tenant (`users`). Email is globally unique across tenant login realm.
- **Platform Super-Admin:** Separate authentication realm (`platform_admins`), never shares `users` or tenant JWTs, cannot read tenant rows without an active time-limited `support_access_grants` row.
- **Permission Catalog:** Static `{resource}.{action}` keys defined in `@dynamic-crm/shared-types`. Tenants compose roles from catalog keys with scope (`none`, `own`, `team`, `all`, `linked_customer`) and field access (`hidden`, `read`, `write`).

---

## 4. Functional Requirements

Each requirement specifies ID, priority (`P0` / `P1` / `P2`), module, and acceptance summary. Full Given/When/Then criteria for verification are in Section 7 and `docs/12_TRACEABILITY.md`.

### 4.1 Customizable RBAC (`core`, Phase 1)

- **FR-RBAC-01 (P0) Customizable Roles:** Tenant admins with `roles.manage` MUST be able to create, clone, rename, edit, and delete non-system roles. Every tenant has an immutable `Owner` system role; at least one active user MUST remain assigned to `Owner` at all times.
- **FR-RBAC-02 (P0) Permission Grants & Record Scopes:** Each role grants `{resource}.{action}` permissions from the static catalog with a scope of `none`, `own`, `team`, `all`, or `linked_customer`. Multi-role users combine grants by **union** (most permissive scope wins).
- **FR-RBAC-03 (P0) Field-Level Access:** Each role defines `hidden`, `read`, or `write` per entity field (core columns and custom fields). Multi-role users take the most permissive field access (`write > read > hidden`). Every output channel (REST, list, CSV export, global search, reports, webhooks, realtime events, PDFs, email templates) MUST pass rows through `filterFields(ctx, entity, row)`. Writes to `hidden` or `read` fields MUST be rejected (`422` / `403` per `docs/07_RBAC.md`).
- **FR-RBAC-04 (P0) Anti-Privilege Escalation:** An actor MUST NOT grant a permission key they do not hold, grant a wider scope than their own, or assign/edit a role whose effective permissions exceed their own.
- **FR-RBAC-05 (P0) Real-Time RBAC Invalidation & Audit:** Editing a role increments `roles.revision`, emits `rbac.invalidated` over `pg_notify`, invalidates cached effective permissions across all replicas, and writes `audit_logs` with before/after states.

### 4.2 Identity, Authentication & Security (`core`, Phase 1)

- **FR-AUTH-01 (P0) Sessions & Token Rotation:** Login verifies email + Argon2id password (19 MiB, t=2, p=1), issues EdDSA (`Ed25519`) JWT access token (15 min, includes `kid` header for key rotation) in memory + `HttpOnly; Secure; SameSite=Strict` refresh cookie (14 days, SHA-256 stored, `family_id` reuse revocation). `load_session` verifies `token_version`, `status`, `roles.revision`, and `tenants.status = 'active'` per request.
- **FR-AUTH-02 (P0) Ingest Credentials (`monitoring`):** SHA-256 hashed bearer tokens scoped to a tenant or node; rejected on CRM routes.
- **FR-AUTH-03 (P0) Email Verification, Password Reset, Invitations & Lockout:** Single-use SHA-256 hashed expiring tokens for email verification, password reset, and user invitations. Password reset and login endpoints MUST return identical timing/response bodies for known and unknown emails. Failed logins increment `failed_login_count` and lock the account temporarily after 5 consecutive failures (`15 min`, configurable).
- **FR-AUTH-04 (P0) TOTP MFA & Tenant MFA Policy:** Users MAY enroll TOTP MFA with 8 single-use hashed recovery codes. Tenants MAY enforce `mfa_required = true`, blocking non-MFA users from completing login until enrolled; dangerous RBAC actions can require recent MFA.
- **FR-AUTH-05 (P1) OIDC & SAML SSO:** Tenants on eligible plans MAY configure OIDC (Google, Microsoft) or SAML 2.0 identity providers mapped by verified domain/connection.
- **FR-AUTH-06 (P1) Session Management & Personal API Tokens:** Users MAY list active refresh sessions, revoke individual sessions, and generate personal API tokens bound to specific permission scopes.

### 4.3 Platform, Multi-Tenancy & Commercial Billing (`core`, Phase 4)

- **FR-PLAT-01 (P0) Super-Admin Auth Realm:** Platform operators authenticate against `platform_admins` using separate credentials, separate JWT issuer/keys, and MFA. Super-admins can list tenants, view health metrics, and suspend/unsuspend tenants.
- **FR-PLAT-02 (P0) Support Access Grant:** Platform operators MUST NOT inspect a tenant's business data unless a tenant `Owner` creates a time-limited `support_access_grants` record (max 24h, revocable). Every super-admin action inside a granted session is written to `audit_logs`.
- **FR-PLAT-03 (P0) Self-Signup & Industry Templates:** Public signup creates a tenant, `Owner` user, 14-day trial, and seeds configuration from the chosen template (`it_services`, `ops_helpdesk`, `distribution_inventory`).
- **FR-PLAT-04 (P0) Plans, Quotas & Module Flags:** `plans` and `tenant_modules` govern enabled modules and numeric limits (max users, records, storage bytes, daily workflows, API requests). Limits are enforced in backend services (`402`/`403` `PLAN_LIMIT_EXCEEDED`). Disabled modules return `404` and run zero background jobs. Suspended tenants fail closed on login, API, ingest, and jobs.
- **FR-PLAT-05 (P0) SaaS Billing & Webhooks:** Razorpay (INR primary; Stripe interface ready) handles trial-to-paid upgrades, renewals, failed-payment dunning, and GST invoices for Dynamic CRM's own SaaS fees. Inbound gateway webhooks verify HMAC signatures and enforce idempotency.
- **FR-PLAT-06 (P0) Tenant Export, Import & Deletion:** Tenant Owners MAY trigger an async full tenant export (JSON + CSV archive) and request tenant deletion (grace period + irreversible purge). Platform ops can validate and restore a single-tenant export.
- **FR-PLAT-07 (P1) Tenant Branding & Usage Health:** Per-tenant logo/name/email sender domain and platform operator tenant health/usage dashboard.

### 4.4 Dynamic Engine & Generic Records (`core`, Phase 2)

- **FR-DYN-01 (P0) Custom Fields:** Define fields on built-in entities and custom entities. Max 50 active fields per entity. Key and `data_type` immutable (`409 TYPE_IMMUTABLE`).
- **FR-DYN-02 (P0) Field Types:** `text`, `number`, `boolean`, `enum` (max 100 options, retire-not-delete), `date`, `currency` (decimal string), plus `lookup` (P1) and `formula`/`rollup` (P1).
- **FR-DYN-03 (P0) Field Layouts & Role/Personal Dashboards:** Section + width (`half`/`full`) + sort order; max 8 dashboard widgets per layout (`role_id` or `user_id`).
- **FR-DYN-04 (P0) Custom Entities & Generic `/records/:entity` API:** Max 20 custom entities. Both custom entities and supported core entities expose metadata-driven list, detail, create, update, bulk-edit, and delete via `/api/v1/records/:entity` (while integrity-critical entities retain dedicated endpoints).
- **FR-DYN-05 (P0) Status Lifecycles:** Tenant-editable statuses and transitions per stateful entity (`status_definitions`, `status_transitions`), respecting `is_initial` and terminal invariants.
- **FR-DYN-06 (P0) Server-Authoritative Zod Compilation:** `compileCustomAttributesSchema` + `mergeCustomAttributes` run on every write; 20-field filterable cap + promoted partial expression indexes (`docs/04_DYNAMIC_ENGINE.md`).
- **FR-DYN-07 (P1) Entity Relationships:** Lookup (FK to target entity) and many-to-many junction relations with cross-tenant validation.
- **FR-DYN-08 (P1) Formula & Rollup Fields:** Sandboxed AST expression evaluator (arithmetic, string, date, boolean, aggregate over child relation) with depth/time limits — never `eval` or `Function`.
- **FR-DYN-09 (P1) Conditional Layouts:** Declarative show/hide/require rules evaluated in both Angular form and server Zod validation.

### 4.5 CRM Core (`crm` & `core`, Phase 2)

- **FR-CRM-01 (P0) Customer Accounts:** CRUD + soft-delete, status lifecycle, owner, billing email, GSTIN/state code (India), currency, timezone, custom attributes.
- **FR-CRM-02 (P0) Contacts:** Multi-contact per customer, unique live email per tenant, single live primary contact invariant.
- **FR-CRM-03 (P0) Opportunities:** Pipeline stages, minor-unit value, expected close date, explicit conversion to quote/order.
- **FR-CRM-04 (P0) Leads & Public Web-to-Lead:** Lead capture, qualification/conversion to customer + contact + optional opportunity inside one transaction; public `POST /public/web-to-lead/:tenantSlug` protected by rate limits + CAPTCHA verification token.
- **FR-CRM-05 (P0) Activities & Record Timeline:** Unified notes, tasks (due date, assignee, status), reminders, call logs, and meeting logs attachable to any CRM/order/ticket/custom record, rendered as a chronological timeline.
- **FR-CRM-06 (P0) Attachments:** Presigned S3-compatible direct upload/download URLs, MIME/extension allowlist, max file size (25 MiB default), quota tracking, async malware/magic-byte verification status.
- **FR-CRM-07 (P1) Duplicate Detection, Merge & Recycle Bin:** Fuzzy/exact match detection on customers/contacts/leads, transactional merge rewriting foreign keys, and soft-delete restore/purge bin.
- **FR-CRM-08 (P1) Teams, Territories & Assignment Rules:** Teams (`teams`, `team_members`) feeding `team` RBAC scope and round-robin/condition-based auto-assignment.

### 4.6 Orders, Billing & GST (`orders_billing`, Phase 3)

- **FR-ORD-01 (P0) Products & Price Books:** Product catalog (SKU, HSN/SAC code, UOM, tax rate bps, base unit price minor, inventory-tracked flag) and customer/currency price books.
- **FR-ORD-02 (P0) Quotes:** Versioned/status-tracked quotes with line items, line/document discounts, GST preview, convert-to-sales-order action.
- **FR-ORD-03 (P0) Sales Orders & Billing Intervals:** `one_time`, `monthly`, `quarterly`, `annual`, `block_hours`; line currency matches order; hardware/license procurement statuses (`to_order`..`deployed`) and procurement queue; `block_hours` single-line invariant & consumption tracking.
- **FR-ORD-04 (P0) GST Tax Engine:** Deterministic India GST calculation in integer minor units (`docs/09_ORDERS_TAX.md`): intra-state (CGST + SGST split equally) vs inter-state (IGST), line discounts before tax, document discount pro-rata allocation, half-up rounding, stored snapshot on line/invoice.
- **FR-ORD-05 (P0) Invoices, Manual Payments & PDF Generation:** Generate immutable issued invoices from orders/milestones, record partial/full manual payments (`bank_transfer`, `upi`, `cheque`, `cash`), and render GST-compliant PDF documents via queued/streamed generator passing through `filterFields`.
- **FR-ORD-06 (P0) Multi-Currency:** Order/invoice stores `currency_code` and `exchange_rate_micros` (or decimal string) snapshot relative to tenant base currency at document issue.
- **FR-ORD-07 (P1) Credit Notes, Returns, Recurring Invoices & Payment Links:** Adjustments, scheduled invoice generation on `pg-boss`, and payment link generation.

### 4.7 Inventory (`inventory`, Phase 3)

- **FR-INV-01 (P0) Warehouses, Locations & Suppliers:** Multi-warehouse + bin/location hierarchy and supplier directory.
- **FR-INV-02 (P0) Append-Only Stock Ledger:** Every stock change writes an immutable `stock_movements` row (`numeric(18,4)` quantity delta, unit cost minor, reason, source doc, actor) and updates `stock_levels` (`on_hand`, `reserved`, `available`) in the same transaction. Corrections are reversing movements.
- **FR-INV-03 (P0) Concurrent Reservations & Negative Stock Policy:** Sales order reservation and fulfilment issue lock `stock_levels` rows with `SELECT ... FOR UPDATE` in deterministic product/location order. Tenant setting controls whether negative available stock is allowed.
- **FR-INV-04 (P0) Purchase Orders & Goods Receipts:** Create POs to suppliers, receive partial/full quantities into warehouse locations (`goods_receipts`), automatically posting positive `stock_movements` and updating weighted-average unit cost.
- **FR-INV-05 (P0) Transfers, Adjustments & Stock Counts:** Inter-warehouse transfers (atomic out+in movements), reason-coded adjustments, and cycle-count reconciliation sessions.
- **FR-INV-06 (P0) Reorder Rules & Low-Stock Alerts:** Thresholds per product/warehouse open `alert_incidents` (`source = 'low_stock'`) when `available <= reorder_point`.
- **FR-INV-07 (P0) Nightly Integrity Reconciliation:** Scheduled job verifies `SUM(stock_movements.qty_delta) == stock_levels.on_hand` per tenant/product/location and raises an operator alert on any drift.

### 4.8 Service Desk (`service_desk`, Phase 5)

- **FR-SD-01 (P0) Tickets & Comments:** Carried over from v1.0 `FR-CRM-07`/`FR-CRM-09`: fixed priorities (`low`, `normal`, `high`, `urgent`), tenant status lifecycles, append-only `internal`/`client` comments, block-hour logging, `linked_customer` scoping.
- **FR-SD-02 (P0) SLA Contracts & Pure SLA Clock:** Carried over from v1.0 `FR-CRM-08`: `24x7` and `business_hours` modes, holiday lists, pause/resume, first-response & resolution clocks, breach & escalation scanners safe across replicas (`sla-clock.ts`).
- **FR-SD-03 (P1) Configurable SLA Policies & Ticket Approvals:** Multi-rule SLA policy matching (customer tier, category, priority) and approval workflows.

### 4.9 Monitoring (`monitoring`, Phase 7 — Optional Module)

- **FR-MON-01..09 (P0 inside `monitoring` module):** Carried over unchanged from v1.0 `FR-MON-01`..`FR-MON-09` (monitored nodes, heartbeat push, HTTP/TCP/SSL/ping pull probes with SSRF protection, server resource metrics, SSL expiration widget/rules, app error counts, alert rules, `alert_incidents` & escalation, strict metric catalog). When `monitoring` module is disabled for a tenant, all `/nodes`, `/ingest`, `/alert-rules` routes return `404` and probe/heartbeat claims skip that tenant.
- **Lightsail Physical Storage (`003_native_partition.sql`):** `telemetry_metrics` uses monthly declarative partitions and `date_trunc('minute', recorded_at)` aggregate queries when TimescaleDB `telemetry_1m` is absent.

### 4.10 Automation, Webhooks, Public API & Notifications (`core` / `automation_reporting`, Phases 1 & 5)

- **FR-AUTO-01 (P0) Workflow Rules:** Triggers (`record.created`, `record.updated`, `status.changed`, `schedule`), condition evaluator, and async actions on `pg-boss` (`set_field`, `assign_user`, `create_task`, `send_email`, `call_webhook`). Includes recursion depth/loop guard (`max_depth = 3`) and per-tenant daily execution cap.
- **FR-AUTO-02 (P1) Approval Actions:** Workflow step pauses record transition until designated approver(s) approve/reject.
- **FR-WHK-01 (P0) Outbound Webhooks:** Tenant webhook endpoints with event subscriptions, HMAC-SHA256 signature header, SSRF private/link-local IP blocking (including DNS re-resolution & redirect checks), exponential backoff retries via `pg-boss`, delivery log, and manual replay. All webhook payloads pass `filterFields`.
- **FR-API-01 (P0) Public API & OpenAPI:** Scoped API keys (`api_keys`, SHA-256 hashed), per-key rate limits (`rate_limit_buckets`), and auto-generated OpenAPI 3.1 specification derived from Zod schemas.
- **FR-NOTIF-01 (P0) Transactional Email & Bounce Handling:** `Notifier` adapter supporting SES / Postmark / Resend over `pg-boss` queue, tenant/system templates, suppression list for hard bounces/complaints.
- **FR-NOTIF-02 (P0) In-App Notifications & Preferences:** Notification bell feed (`notifications`), read/unread state, realtime push over Socket.io, and per-user channel preferences.

### 4.11 Search, Import/Export & Reporting (`core` / `automation_reporting`, Phases 2 & 6)

- **FR-SRCH-01 (P0) Saved Views & Custom-Field Filters:** Named views with filter predicates (core + up to 20 filterable custom fields per entity), sort, column selection, personal or shared visibility, and bulk edit.
- **FR-SRCH-02 (P0) Global Search:** PostgreSQL full-text (`tsvector`) + trigram (`pg_trgm`) search across accessible entities, enforcing `scopePredicate` and `filterFields` on every result.
- **FR-IMP-01 (P0) CSV Import:** Async `pg-boss` import with column mapping, dry-run validation preview, row-level error CSV download, and max 10,000 rows / 10 MiB per job.
- **FR-IMP-02 (P0) CSV/JSON Export:** Runs through `scopePredicate` and `filterFields`, and neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR prefix escaping).
- **FR-RPT-01 (P1) Custom Report Builder & Scheduled Reports:** Pick entity, filters, group-by, aggregates (`count`, `sum`, `avg`, `min`, `max`), enforce `scopePredicate`, `filterFields`, `1500ms` statement timeout, and row caps; schedule CSV/PDF email delivery.
- **FR-RPT-02 (P1) Dashboard Widget Builder:** Custom KPI/chart widgets backed by saved report definitions.

### 4.12 Experience & Localization (`core`, Phase 1+)

- **FR-EXP-01 (P0) i18n Framework & Locale/Timezone:** All UI labels use typed i18n keys / Angular `$localize` from day one; dates/numbers/currency format per user timezone & locale.
- **FR-EXP-02 (P0) Onboarding Checklist & Empty States:** Guided setup checklist on first login (company/GST profile, team invite, custom field/template review, first record) and clear empty-state actions.
- **FR-EXP-03 (P1) Mobile Responsive & Keyboard Shortcuts:** Usable at `375px` width; global command/shortcut palette (`/` search, `g d` dashboard, etc.).

### 4.13 Audit (`core`, Phase 1)

- **FR-AUD-01 (P0) Transactional Audit Log:** Every mutation (CRM, RBAC, orders, inventory adjustments, tickets, billing, workflows, support grants) inserts an `audit_logs` row in the **same transaction** with secret redaction (`[redacted]`). Append-only for runtime DB role.

---

## 5. Non-Functional Requirements

- **NFR-01 Multi-Tenant Data Segregation:** Every tenant table has `tenant_id`, forced RLS, `reject_tenant_id_change` trigger, `withTenant()` transaction-local `set_config('app.tenant_id', $1, true)`, boot-time role assertion refusing superuser/`BYPASSRLS`, and `scopePredicate` in repositories. Cross-tenant ID probes return `404`.
- **NFR-02 Metric Ingest Latency (`monitoring`):** `<= 20` samples batch p95 `< 500 ms`, p99 `< 1000 ms` on 2 Lightsail replicas + same-region Lightsail Managed PostgreSQL.
- **NFR-03 Dashboard & List Rendering:** Dashboard summary `<= 200 ms` p95 (`1500 ms` SQL `statement_timeout`); interactive shell usable `< 1 s` cached; CDK virtual scroll for lists `> 100` rows.
- **NFR-04 Audit & Structured Logging:** JSON logs with `requestId`, `tenantId`, `userId`, `route`, `status`, `durationMs`; secrets redacted.
- **NFR-05 Availability, RPO & RTO:** 99.9% monthly target; RPO `<= 15 min` (automated snapshots + WAL archiving); RTO `<= 4 h`; timed single-tenant & full restore drills before first paying customer.
- **NFR-06 Security Baseline:** TLS 1.2+ (Cloudflare Pages + Lightsail TLS), Argon2id, Ed25519 JWT with `kid` rotation, SSRF IP filtering, upload magic-byte checks, CSV formula escaping, HTML sanitization, body size limits (`64 KiB` CRM, `256 KiB` ingest), Postgres-backed shared rate limits.
- **NFR-07 Time & Precision:** UTC `timestamptz` storage; relational money in `bigint` minor units; inventory quantities in `numeric(18,4)`; custom currency in decimal strings.
- **NFR-08 Accessibility:** `375px` and `1280px` viewports; keyboard navigation; `aria-*` labels; chart data table fallbacks; status color always paired with word/icon.
- **NFR-09 Quotas & Noisy-Neighbor Protection:** Per-tenant rate limits, `pg-boss` per-tenant job concurrency caps, `1500 ms` report/dashboard statement timeouts, max 10k rows per import/export job.
- **NFR-10 Localization Readiness:** Zero hardcoded untranslatable UI prose in components; strict `Intl` currency/date formatting.

---

## 6. Acceptance Criteria (Definition of Done)

- **AC-01 Tenant isolation:** Tenant A runtime session requesting Tenant B record ID returns `404` and writes zero rows to Tenant B audit log.
- **AC-02 Linked customer scope:** `linked_customer` user lists only their `customer_id` rows; `hidden` fields and `internal` comments are absent across REST, export, search, and realtime.
- **AC-03 Pipeline to order:** Opportunity `proposal` → `won`, annual order with license line `to_order` appears in procurement queue; invalid status transition rejected `422`.
- **AC-04 Block hours:** 10h bank with 8.5h logged triggers warning; +2h triggers critical and opens one `block_hours` incident.
- **AC-05 SLA walk:** Business-hours `America/New_York` Mon–Fri 09:00–17:00, ticket Fri 16:00 with 4h target → Mon 12:00; pause/resume preserves remaining seconds.
- **AC-06 SLA breach:** Expired unresponded ticket sets `response_breached = true` and opens one `sla` incident across concurrent scanner replicas.
- **AC-07 Ingest & alert (`monitoring`):** `cpu.util_pct = 95` (`> 90` rule) stores sample, marks node `up`, opens incident, pushes Socket.io event; forged `tenant_id` in body still writes credential's tenant (or fails `.strict()`).
- **AC-08 Heartbeat miss (`monitoring`):** 60s × 3 elapsed → node `down`, one `heartbeat` incident; later heartbeat resolves it.
- **AC-09 SSL widget (`monitoring`):** 10-day cert sets `ssl_expires_at`, opens warning (`<30`) and not critical (`<7`).
- **AC-10 Custom field round trip:** Required `plan` enum enforced (`422` path `customAttributes.plan`), JSONB containment filter returns matching tenant rows only.
- **AC-11 Type immutability:** Changing `plan` from `enum` to `text` returns `409 TYPE_IMMUTABLE`.
- **AC-12 Layout:** Two tenants with distinct section/width layouts render isolated layouts.
- **AC-13 Audit atomicity:** Forced error after mutation before commit leaves zero record change and zero audit row.
- **AC-14 Revocation:** Disabled user or bumped `token_version` returns `401` on next request even with unexpired access token.
- **AC-15 Dashboard budget:** Typical tenant fixture `/dashboard` completes inside `200 ms` p95 staging budget (`1500 ms` SQL timeout).
- **AC-16 RBAC privilege escalation & last owner:** User cannot grant permissions/scopes above their own; last active `Owner` cannot be demoted or disabled (`409`).
- **AC-17 RBAC role invalidation & field leak:** Editing role bumps `roles.revision`, clears cache via `rbac.invalidated`, and `hidden` fields are stripped from REST, export, search, reports, webhooks, PDFs, emails, and sockets.
- **AC-18 Auth enumeration & MFA:** Login and password-reset return indistinguishable responses/status for unknown vs known emails; 5 failed logins trigger lockout; tenant with `mfa_required = true` blocks access token until TOTP verified.
- **AC-19 Inventory concurrent reservation:** Two simultaneous transactions reserving the last `1.0000` unit on a warehouse location result in one success and one insufficient-stock `409` when negative stock is disallowed.
- **AC-20 Inventory ledger reconciliation:** Sum of `stock_movements` equals `stock_levels.on_hand` across purchases, sales issues, transfers, adjustments, and counts.
- **AC-21 GST tax calculation:** Intra-state (CGST+SGST), inter-state (IGST), line discount, document discount, rounding, and multi-currency invoices match `docs/09_ORDERS_TAX.md` worked examples to the exact minor unit.
- **AC-22 Quote → Order → Invoice → Payment:** Converting quote to order to issued invoice and recording partial + final manual payment updates balance due and generates PDF without leaking `hidden` fields.
- **AC-23 Platform billing & suspension:** Public signup seeds template + trial; Razorpay webhook signature is verified and idempotent; suspended tenant fails closed (`403`/`401`) on API, ingest, and queued jobs.
- **AC-24 Super-admin support access:** Super-admin cannot read tenant records without an active `support_access_grants` row; expiry revokes access immediately; all actions audited.
- **AC-25 Tenant export & restore:** Full tenant export archive restores cleanly into a test tenant without cross-tenant ID collisions.
- **AC-26 Generic `/records/:entity` & 20-field filter cap:** Admin creates custom entity + fields and queries `/records/:entity`; adding a 21st filterable field is rejected `422`.
- **AC-27 CSV import & formula-injection-safe export:** 10,000-row import runs on `pg-boss` with dry-run report; CSV export prefixes `=cmd` cells with `'`.
- **AC-28 Workflows & loop guard:** Workflow triggers on status change, executes queued actions, and halts at `max_depth = 3` on cyclic triggers.
- **AC-29 Webhooks & SSRF:** Webhook blocks `169.254.169.254` / RFC1918 targets (including redirects), signs payloads with HMAC-SHA256, retries with backoff, and replays cleanly.
- **AC-30 Module flag isolation:** Tenant with `monitoring = false` receives `404` on `/api/v1/nodes` and is skipped by `claim_due_probes` and `claim_stale_heartbeats`.
- **AC-31 Signing key rotation:** JWT signed with new `kid` and token signed with previous `kid` both verify during rotation window; retired `kid` fails `401`.

---

## 7. Open Questions & Assumptions

1. **Assumption — Field write rejection (`422` vs silent drop):** Writes to fields marked `read` or `hidden` for the caller's role will return `422 VALIDATION_ERROR` (for explicit user payloads) rather than silently dropping keys, except `POST /public/web-to-lead` which accepts only configured public form fields. Confirm if silent-drop on PATCH is preferred for any legacy client.
2. **Assumption — India GST only at launch:** `FR-ORD-04` implements India GST (CGST/SGST/IGST, HSN/SAC). Non-Indian VAT/sales-tax regimes are deferred until international expansion.
3. **Open Question — Commercial brand name & domain:** Apex domain (`yourdomain.com`) must be registered so Cloudflare Pages (`app.<domain>`) and Lightsail (`api.<domain>`) share one apex site for `SameSite=Strict` cookies.
4. **Open Question — CAPTCHA provider for web-to-lead & signup:** Specification assumes Cloudflare Turnstile (pairs natively with Cloudflare Pages) behind a small verifier interface; confirm before Phase 2.
5. **Open Question — Legal review:** DPDP Act 2023 breach notification timelines, consent text, and data retention periods in `docs/11_SECURITY_COMPLIANCE.md` require lawyer sign-off prior to Phase 8 paid launch.

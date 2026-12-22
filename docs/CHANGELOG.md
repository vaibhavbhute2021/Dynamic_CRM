# Dynamic CRM — Specification Changelog (v1.0 → v1.1)

| | |
| --- | --- |
| Date | 2026-12-02 (Asia/Calcutta) |
| Scope | Every v1.0 requirement, architectural decision, schema element, and rule changed, moved, or superseded in v1.1 |

Nothing from v1.0 is dropped silently. Items moved from core into optional modules remain fully specified and retain their original acceptance criteria in their target phase.

---

## 1. Architectural & Infrastructure Changes

| v1.0 Item | v1.0 Behavior | v1.1 Disposition | Reason |
| --- | --- | --- | --- |
| Static `Role` union & PRD matrix (`01_PRD.md` §11, `02_ARCHITECTURE.md` §3.1) | 4 fixed roles (`tenant_admin`, `technician`, `account_manager`, `client_viewer`) compiled into `@dynamic-crm/shared-types`. | **Changed** → Moved to DB-backed customizable RBAC (`roles`, `role_permissions`, `field_permissions`, `user_roles`, `teams`, `team_members`) with static permission catalog (`{resource}.{action}`) in `shared-types`. See `docs/07_RBAC.md`. | Commercial SaaS buyers across IT, ops, and inventory need custom roles, record scopes, and field-level access without deploys. |
| `scopeCustomer(ctx)` (`02_ARCHITECTURE.md` §4.3) | Hardcoded `role === 'client_viewer'` check on 7 tables. | **Changed** → Generalized to `scopePredicate(ctx, entity)` supporting `none`, `own`, `team`, `all`, and `linked_customer`. | Supports external client/partner viewers and internal team/owner record scoping uniformly. |
| `users.token_version` revocation (`02_ARCHITECTURE.md` §6.3) | Per-user `token_version` bumped on user disable/role change. | **Extended** → Kept `users.token_version`; added `roles.revision` and `rbac.invalidated` notify event so editing a role invalidates cached permissions for all affected users immediately. | Updating a shared role can affect dozens of users without rewriting every user row. |
| Monitoring as always-on core (`01_PRD.md` §5, `02_ARCHITECTURE.md` §1) | Nodes, ingest, probes, and incidents active for every tenant. | **Moved to optional module** → Gated behind `tenant_modules` (`monitoring`). Core uses neutral terminology (`assignee`, `record`, `owner`). Disabled module returns `404` and skips scanners. Built in Phase 7. | Non-IT buyers (inventory/distribution/ops) should not pay runtime cost or UI noise for server monitoring. |
| Separate dedicated module endpoints only (`02_ARCHITECTURE.md` §3.1, §4.5) | Dedicated route/controller/service per entity; custom entities at `/custom-entities/:key/records`. | **Extended** → Added generic `/api/v1/records/:entity` endpoint and generic metadata-driven UI alongside dedicated services where transactional integrity requires them (orders/invoices, stock ledger, tickets/SLA, billing). | Enables rapid zero-deploy custom entities with relationships and formulas while preserving strict domain invariants. |
| Rate limiting store (`02_ARCHITECTURE.md` §4.1) | Separate budgets per route group, store unspecified (implied in-process). | **Changed** → Shared PostgreSQL-backed `rate_limit_buckets` store. | Multi-replica deployments must share login, signup, web-to-lead, and public API rate-limit budgets. |
| In-process `setImmediate` & scanners (`02_ARCHITECTURE.md` §5.3, §5.5) | Alert evaluation follow-ups and scanners ran in-process without durable retry state. | **Changed** → Added `pg-boss` PostgreSQL-backed job queue inside the single Node.js process for emails, webhooks, CSV imports, workflows, and scheduled reports. | Durable retries, dead-letter visibility, and concurrency caps while keeping one deployable process. |
| Single Ed25519 signing key (`02_ARCHITECTURE.md` §6.2) | One `JWT_ED25519_PRIVATE_KEY` / `PUBLIC_KEY`. | **Changed** → JWT `kid` header + key set (`JWT_ED25519_KEYS`) supporting simultaneous verification of current and previous public keys during rotation. | Enables zero-downtime signing key rotation in production. |
| Shared-schema backup only (`02_ARCHITECTURE.md` §2) | Cluster-level DB backup only. | **Extended** → Added self-serve/admin tenant JSON+CSV export, tenant import validation, and tenant deletion workflow. | Commercial customers require data portability and right-to-erasure compliance. |
| TimescaleDB required in compose/prod (`02_ARCHITECTURE.md` §3.3, `03_DATABASE_SCHEMA.md` §8) | `002_timescale.sql` (`telemetry_1m` continuous aggregate) treated as primary production store. | **Changed** → **Lightsail Managed PostgreSQL 17 + `003_native_partition.sql`** (`date_trunc('minute', ...)` fallback) is the primary production path. `002_timescale.sql` remains documented as optional for self-hosted TimescaleDB deployments. | AWS Lightsail Managed PostgreSQL does not support the TimescaleDB extension. |
| Combined Docker frontend/backend (`02_ARCHITECTURE.md` §3.3) | `Dockerfile.frontend` + `Dockerfile.backend` behind one LB. | **Updated** → Split production hosting: Angular SPA on **Cloudflare Pages** (`app.<domain>`), Node.js API + Socket.io on **AWS Lightsail** (`api.<domain>`), sharing apex domain for `SameSite=Strict` cookies; `trust proxy` and direct `LISTEN/NOTIFY` connection required. | Matches chosen production infrastructure while preserving `docker-compose.yml` for local dev. |

---

## 2. Product Requirements Changes (`01_PRD.md` v1.0 → v1.1)

| v1.0 Requirement | Disposition | v1.1 Location / Change |
| --- | --- | --- |
| `01_PRD.md` §1.3 Out-of-scope: email delivery, MFA, tax/invoices, PDF | **Moved into scope (v1.1)** | Email delivery (`FR-NOTIF-01`), TOTP MFA (`FR-AUTH-04`), GST tax, invoices, manual payments & PDF (`FR-ORD-01`..`06`) are now P0 requirements. Card/gateway *charging of tenant's end-customers* remains manual payment recording + P1 payment links; *SaaS platform subscription billing* (Razorpay/Stripe) is P0 (`FR-PLAT-05`). |
| `01_PRD.md` §1.3 Out-of-scope: SNMP, SSH, per-tenant DB, native mobile, customer plugins | **Retained out-of-scope** | Still forbidden in `01_PRD.md` v1.1 & `AGENTS.md`. |
| `FR-CRM-01`..`03` (Customers, Contacts, Pipeline) | **Retained & extended** | Added Leads + web-to-lead (`FR-CRM-10`), Activities & record timeline (`FR-CRM-11`), Saved views/global search (`FR-SRCH-01`..`02`), Duplicate detection/merge & recycle bin (P1). |
| `FR-CRM-04`..`05` (Orders, billing intervals, procurement lines) | **Extended** | Expanded into `crm` + `orders_billing` module: Products, price books, Quotes → Orders → Invoices → Manual Payments, GST tax engine (`FR-ORD-01`..`06`, `docs/09_ORDERS_TAX.md`). `block_hours` and procurement status (`to_order`..`deployed`) retained; `inventory` adds warehouse POs and stock ledger (`FR-INV-01`..`07`, `docs/08_INVENTORY.md`). |
| `FR-CRM-06` (Block-hour consumption) | **Retained** | Retained in `orders_billing` + `service_desk` integration; block-hour threshold alerts reuse `alert_incidents` (or `system_alerts` when monitoring module is disabled — unified on core `alert_incidents` table). |
| `FR-CRM-07`..`09` (Tickets, SLA, Comments) | **Moved to `service_desk` module** | Behavior and `AC-05`, `AC-06` unchanged; gated by `service_desk` module flag; permissions use catalog keys (`tickets.*`, `sla.*`) instead of static roles. |
| `FR-MON-01`..`09` (Nodes, probes, resources, SSL, rules, incidents, metrics) | **Moved to `monitoring` module** | Behavior and `AC-07`, `AC-08`, `AC-09` unchanged; gated by `monitoring` module flag; implemented in Phase 7. Note: `alert_incidents` & `notification_intents` are promoted to core/shared incident & alerting tables so low-stock (`inventory`) and SLA (`service_desk`) work even when `monitoring` is disabled. |
| `FR-DYN-01`..`06` (Custom fields, types, layouts, entities, statuses, Zod) | **Extended** | Added entity relationships (`lookup`, `many_to_many`), sandboxed formula & rollup fields (`P1`), conditional field/layout rules (`P1`), saved views (`P0`), 20-field filter cap + promoted indexes (`P0`), `field_permissions` integration (`P0`), generic `/records/:entity` API (`P0`). |
| `FR-AUTH-01`..`02` (Sessions, ingest credentials) | **Extended** | Added password reset, email verification, user invitations, login throttling/lockout (`FR-AUTH-03`), TOTP MFA & recovery codes (`FR-AUTH-04`), OIDC/SAML SSO (`FR-AUTH-05`, P1), session revoke list & personal API tokens (`FR-AUTH-06`, P1), public API keys (`FR-API-01`, P0). |
| `FR-AUD-01` (Audit) | **Retained & extended** | Added audit coverage for RBAC changes (before/after), super-admin support grants, platform billing events, workflows, and stock movements. |
| `01_PRD.md` §11 Authorization matrix | **Replaced** | Replaced static 4-role table with permission catalog + scope/field access model in `docs/07_RBAC.md` and `FR-RBAC-01`..`05`. |
| New P0/P1 requirement groups | **Added** | `FR-RBAC-*`, `FR-PLAT-*`, `FR-INV-*`, `FR-ORD-*`, `FR-AUTO-*`, `FR-WHK-*`, `FR-API-*`, `FR-NOTIF-*`, `FR-IMP-*`, `FR-SRCH-*`, `FR-RPT-*`, `FR-EXP-*` (i18n/onboarding/UX). |

---

## 3. Database Schema Changes (`03_DATABASE_SCHEMA.md` v1.0 → v1.1)

- `users.role` (`user_role` enum) and `dashboard_layouts.role` (`user_role` enum) are **superseded** by `roles`, `user_roles`, and `dashboard_layouts.role_id` (`uuid REFERENCES roles(id)`).
- `users` gains `email_verified_at`, `mfa_enabled`, `mfa_secret_encrypted`, `mfa_recovery_hashes`, `failed_login_count`, `locked_until`, `locale`.
- `tenants` gains `plan_id`, `trial_ends_at`, `subscription_status`, `mfa_required`, `gstin`, `state_code`, `branding` (P1), `quotas` override.
- `custom_field_definitions.exposed_to_client` (`boolean`) is **retained as a convenience flag for portal/template defaults** and **enforced through `field_permissions`** (`hidden`/`read`/`write` per role) as the single authoritative field-filter path (`filterFields`).
- `alert_incidents` and `notification_intents` remain core shared tables (used by `inventory` low-stock, `service_desk` SLA, `orders_billing` block-hours, and `monitoring` probes/rules).
- Added tables across Phases 1–7 documented with complete DDL, RLS, triggers, and indexes in `docs/03_DATABASE_SCHEMA.md` v1.1.

# Dynamic CRM

Multi-tenant SaaS business operations platform for IT service firms, operations teams, inventory management, and order management.

Phase 0 (v1.1 specification set) is complete in [`docs/`](docs/README.md). Application packages (`packages/shared-types`, `packages/backend`, `packages/frontend`) follow [docs/06_BUILD_PLAN.md](docs/06_BUILD_PLAN.md) and [docs/02_ARCHITECTURE.md](docs/02_ARCHITECTURE.md), targeting **Cloudflare Pages** (Angular 20+ SPA) and **AWS Lightsail** (Node.js 22 API + Managed PostgreSQL 17 with `003_native_partition.sql`).

| Spec | Purpose |
| --- | --- |
| [Product requirements](docs/01_PRD.md) | Vision, personas, P0/P1/P2 requirements, NFRs, acceptance criteria |
| [Architecture](docs/02_ARCHITECTURE.md) | Monorepo, Lightsail/Cloudflare hosting, tenancy, `pg-boss`, realtime, build order |
| [Database schema](docs/03_DATABASE_SCHEMA.md) | PostgreSQL 17 DDL, indexes, forced RLS, phase migration order |
| [Migrations](docs/sql/001_core.sql) | Executable base SQL (`000_roles.sql`, `001_core.sql`, `003_native_partition.sql`) |
| [Dynamic engine](docs/04_DYNAMIC_ENGINE.md) | Custom fields, Zod, formulas, layouts, saved views, `/records/:entity` |
| [Design system](docs/05_DESIGN_SYSTEM.md) | Light operations palette, chart series, shell, and v1.1 screen specs |
| [Build plan](docs/06_BUILD_PLAN.md) | Locked v1.1 decisions, module shape, and Phases 1–8 exit criteria |
| [RBAC](docs/07_RBAC.md) | Permission catalog, custom roles, scopes, field access, anti-escalation |
| [Inventory](docs/08_INVENTORY.md) | Append-only stock ledger, `FOR UPDATE` reservations, weighted-avg valuation |
| [Orders & tax](docs/09_ORDERS_TAX.md) | Quote → Order → Invoice → Payment, India GST rules, 6 worked examples |
| [Platform & billing](docs/10_PLATFORM_BILLING.md) | Super-admin realm, support grants, signup templates, Razorpay/Stripe, export |
| [Security & compliance](docs/11_SECURITY_COMPLIANCE.md) | STRIDE, SSRF, uploads, CSV injection, `kid` rotation, DPDP Act & GDPR |
| [Traceability](docs/12_TRACEABILITY.md) | Master map: FR ID → DB tables → endpoints → test names → phase |
| [Changelog](docs/CHANGELOG.md) | v1.0 → v1.1 disposition of every changed/moved requirement |
| [Agent rules](AGENTS.md) | Always-on rules for Cursor and Antigravity |

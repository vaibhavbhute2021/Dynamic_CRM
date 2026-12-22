# Dynamic CRM — Engineering Blueprint (v1.1)

This directory is the authoritative v1.1 specification for the multi-tenant Dynamic CRM SaaS platform across Phases 1–8.

| Document | Contents |
| --- | --- |
| [01_PRD.md](01_PRD.md) | Vision, personas, P0/P1/P2 requirements, NFRs, acceptance criteria (`AC-01`..`AC-31`) |
| [02_ARCHITECTURE.md](02_ARCHITECTURE.md) | Monorepo, Cloudflare Pages + Lightsail hosting, tenancy, `pg-boss`, API surface, verification |
| [03_DATABASE_SCHEMA.md](03_DATABASE_SCHEMA.md) | Executable PostgreSQL 17 DDL, RLS, indexes, `SECURITY DEFINER` allowlist, v1.1 migrations |
| [04_DYNAMIC_ENGINE.md](04_DYNAMIC_ENGINE.md) | Custom fields, Zod, field permissions, 20-field filter cap, sandboxed formulas, `/records/:entity` |
| [05_DESIGN_SYSTEM.md](05_DESIGN_SYSTEM.md) | Light palette, chart series, shell, and v1.1 screen layouts |
| [06_BUILD_PLAN.md](06_BUILD_PLAN.md) | Locked v1.1 hosting/product decisions, module map, and Phases 1–8 build plan |
| [07_RBAC.md](07_RBAC.md) | Permission catalog, tenant roles, scopes, `filterFields` across 9 channels, test matrix |
| [08_INVENTORY.md](08_INVENTORY.md) | Stock ledger (`stock_movements`), `FOR UPDATE` concurrency, weighted avg, reconciliation |
| [09_ORDERS_TAX.md](09_ORDERS_TAX.md) | Quote → Order → Invoice → Payment, India GST rules, 6 worked minor-unit examples |
| [10_PLATFORM_BILLING.md](10_PLATFORM_BILLING.md) | Super-admin realm, support grants, signup templates, Razorpay/Stripe, dunning, export/delete |
| [11_SECURITY_COMPLIANCE.md](11_SECURITY_COMPLIANCE.md) | STRIDE model, SSRF, uploads, CSV injection, `kid` key rotation, DPDP Act & GDPR |
| [12_TRACEABILITY.md](12_TRACEABILITY.md) | Master traceability table (FR ID → table → endpoint → test name → phase) |
| [CHANGELOG.md](CHANGELOG.md) | Complete record of v1.0 → v1.1 requirement and architecture changes |

Base SQL scripts are in [sql/](sql/): `000_roles.sql`, `001_core.sql`, `003_native_partition.sql` (primary Lightsail Managed PostgreSQL telemetry path), and `002_timescale.sql` (optional self-hosted TimescaleDB).

Normative words used in every document: **MUST** (required), **SHOULD** (required unless documented exception), **MAY** (optional).

Cursor and Antigravity load the same constraints on every task from `AGENTS.md`, `.cursorrules`, `.cursor/rules/`, and `.agents/rules/`. The source text is [agent-rules/](agent-rules/).

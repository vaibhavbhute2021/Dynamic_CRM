# Dynamic CRM: gap review, build plan and agent prompts

Prepared 15 November 2026 from `02_ARCHITECTURE.md` v1.0. I could only see that one file. The PRD, database schema, dynamic-engine and design-system documents it references were not attached, so anything I say about their contents is inferred. Check each point against them.

## 1. Verdict

The architecture is a sound base for a multi-tenant product. Shared schema with forced row-level security, a runtime role that cannot bypass it, transaction-scoped tenant context, idempotent ingest, token versioning, and a build order with tests tied to acceptance criteria are all good decisions. Keep them.

The issue is fit, not quality. The document describes one product: an IT-services CRM with infrastructure monitoring (nodes, incidents, SLA). Your goal is wider: a configurable platform for IT firms, ops teams, inventory and order management, where each customer shapes its own roles and permissions, sold as a product. Against that goal:

1. **Roles and permissions are fixed in code** (a role union and a static matrix in `shared-types`). You want them tenant-customizable. This is the largest change.
2. **Inventory does not exist.** Orders exist, but only with a procurement status.
3. **Nothing makes it sellable yet.** There is no platform admin, signup, plans, billing, MFA, password reset, invitations, import/export, public API, webhooks, email delivery or file storage.
4. **Monitoring is baked into the core.** For an inventory or ops buyer it is noise, and it is the most expensive part to run. It should be an optional module.
5. **A few infrastructure gaps**: shared rate limits, a job queue, signing-key rotation, per-tenant backup and restore.

Assumption used throughout: you sell this as multi-tenant SaaS first. A self-hosted licence can come later. If that is wrong, say so in Section 9, because it changes billing, updates and support.

## 2. Changes to existing architecture decisions

| Where in v1.0 | What it says | Problem for your goal | Change |
| --- | --- | --- | --- |
| §3.1 `roles.ts`, `permissions.ts` | Role union and PRD matrix as static data | Tenants cannot define roles | Permission catalog stays in code. Roles, role permissions and assignments move to the database per tenant (Section 4) |
| §4.5 route table | Routes name "admin, technician" directly | Same problem | Each route declares a permission key such as `tickets.update`. `authorize` resolves the user's effective permissions |
| §4.3 `scopeCustomer` | One special case for `client_viewer` | Too narrow | Generalize to `scopePredicate(ctx, entity)` covering all, own, team and linked-customer scopes |
| §6.3 `token_version` | Bumped when one user's role changes | Editing a role changes many users at once | Add `roles.revision`. `load_session` compares it. Broadcast `rbac.invalidated` on the notify channel |
| §1, §7 monitoring in core | Always on | Irrelevant to most buyers, costly to run | Per-tenant module flag. Disabled module returns 404 (the document already says this). Use neutral vocabulary in core ("assignee", not "technician") |
| §3.1 one module and route set per entity | Dedicated endpoints per entity | Every new entity costs backend and frontend work, which contradicts "customize everything" | Add a generic `/records/:entity` API and generic list, detail and form UI driven by metadata. Keep dedicated services only where integrity matters: orders, stock ledger, tickets with SLA, billing |
| §4.1 step 5 rate limit | "Separate budgets", store not stated | In-process counters give each replica its own budget | Shared store: Postgres-backed limiter now, Redis if you add it later |
| §5.3, §5.5 `setImmediate` follow-ups and scanners | In-process, no retry visibility | Email, webhooks, imports and reports need retries, dead letters and a status view | Add a Postgres-backed queue (pg-boss) inside the same process. The one-deployable shape is kept |
| §6.2 one signing key | Key pair in environment | No rotation path | Add `kid` to tokens and accept two public keys during rotation |
| §2 tenancy | Shared schema | Restoring one customer from a backup is hard, and customers will ask for their data | Build tenant export, tenant import and tenant delete early. Rehearse a single-tenant restore |
| §3.3 Timescale in compose | Required image | Some managed PostgreSQL services do not offer TimescaleDB (to my knowledge AWS RDS does not; verify) | Choose hosting first. Treat the `date_trunc` fallback as a supported path. Timescale matters only when the monitoring module is on |
| §5.6 `LISTEN/NOTIFY` | One listener connection per replica | A connection pooler in transaction mode breaks `LISTEN` | The listener connects directly, bypassing PgBouncer or any pooler |

## 3. What to add

Priority: **P0** blocks the first paying customer. **P1** is needed for general availability. **P2** can follow launch.

### 3.1 Identity and access

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | Customizable roles, permissions, field access, record scope | Full design in Section 4 |
| P0 | Password reset, email verification, user invitations, login throttling and lockout | Single-use hashed tokens with expiry. Same response for known and unknown emails |
| P0 | MFA with TOTP and recovery codes, plus a tenant policy "require MFA" | Sellers of B2B software get asked in the first security questionnaire |
| P1 | SSO with OIDC (Google, Microsoft), then SAML | SAML is the enterprise upsell. SCIM provisioning is P2 |
| P1 | Session list with revoke, personal API tokens with scopes | Builds on `token_version` and the refresh families you already have |

### 3.2 Platform and commercial layer

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | Platform super-admin console in a separate auth realm | You need to list, suspend and support tenants. Never reuse tenant roles for this |
| P0 | Support access grant | You may view a tenant only after the tenant admin grants time-limited access. Everything is audited |
| P0 | Self-signup and onboarding wizard with industry templates | Template seeds roles, fields, statuses, sample data. This is what makes it feel "dynamic" in a demo |
| P0 | Plans, limits and module flags | Users, records, storage, API calls. Enforce in the service layer, not only in the UI |
| P0 | Billing | Razorpay for India, Stripe for international. Trials, subscriptions, failed-payment handling, idempotent webhooks, GST invoices for your own sales |
| P1 | Branding per tenant, custom domain | Logo, colors, email sender domain. White-label is a premium tier |
| P1 | Usage metering and a tenant health view for you | Active users, record counts, error rates, churn signals |

### 3.3 CRM data model and productivity

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | Activities: notes, tasks, reminders, call and meeting log, timeline on every record | The document has tickets and comments only |
| P0 | Leads, conversion to customer and opportunity, public web-to-lead forms | Captcha and rate limit on the public endpoint |
| P0 | Saved views, filters (including custom fields), sort, bulk edit, global search | PostgreSQL full-text plus trigram. Cap the number of filterable custom fields |
| P0 | CSV import with column mapping, dry run and error report. Export | Export goes through the same field filter as the API (Section 4) |
| P0 | Attachments | S3-compatible storage, signed URLs, size and type limits, malware scan |
| P1 | Relationships between custom entities, formula and rollup fields, conditional layouts | Lookup and many-to-many. Formulas evaluated in a sandboxed expression engine, never `eval` |
| P1 | Duplicate detection and merge, soft delete with recycle bin | Merge must rewrite references inside one transaction |
| P1 | Teams, territories, assignment rules | Teams also feed the "team" permission scope |
| P2 | Inbound email to tickets, email and calendar sync, WhatsApp and SMS | WhatsApp matters in India. It needs the provider's business API |

### 3.4 Orders and finance

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | Products, price books, quotes, sales orders, invoices, manual payments, PDF output | Quote to order to invoice must be one traceable chain |
| P0 | Tax engine with GST (CGST and SGST within a state, IGST across states, HSN and SAC codes), discounts, rounding rules | Have an accountant review sample invoices before launch |
| P0 | Multi-currency with stored exchange rate per document | You already use integer minor units. Keep that |
| P1 | Credit notes, returns, recurring invoices, payment links | E-invoicing only if your target tenants fall under the mandate |

### 3.5 Automation, integration, notification, reporting

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | Workflow rules: trigger (create, update, status change, schedule), conditions, actions (set field, assign, create task, send email, call webhook) | Runs on the queue. Loop guard and per-tenant execution cap |
| P0 | Outbound webhooks: signed, retried with backoff, delivery log, replay | HMAC signature header. Payloads pass the field filter |
| P0 | Public API: OpenAPI generated from the Zod schemas, API keys with scopes, per-key rate limits | Doubles as your integration documentation |
| P0 | Email delivery through a provider (SES, Postmark or Resend), templates, bounce and complaint handling, in-app notifications, user preferences | The `Notifier` port already exists. Implement it |
| P1 | Approvals (discounts, purchase orders), configurable SLA policies | Approval is a workflow action with a pending state |
| P1 | Report builder (entity, filters, group by, aggregate), scheduled email reports, dashboard widget builder | Current dashboard widgets are fixed |
| P1 | Zapier or Make connector | Cheap way to get hundreds of integrations |

### 3.6 Experience

| Pri | Item | Notes |
| --- | --- | --- |
| P0 | i18n framework from day one, per-user timezone and locale | English-only is fine at launch. Retrofitting strings later is expensive |
| P0 | Onboarding checklist, empty states, in-app help | Trial conversion depends on the first ten minutes |
| P1 | Responsive layouts for phone use, keyboard shortcuts | Field staff and warehouse users |
| P2 | PWA, barcode scanning with the device camera | Inventory benefits most |

Production operations, security and legal items are in Section 8.

## 4. Customizable roles and permissions: target design

### 4.1 Model

- **Permission catalog**: defined in code as `{resource}.{action}` keys, for example `customers.read`, `orders.approve`, `stock.adjust`. Modules register their keys. Tenants cannot invent keys, because code has to enforce them.
- **Tables** (all with `tenant_id` and forced RLS): `roles` (key, name, `is_system`, `revision`), `role_permissions` (role, permission key, scope), `field_permissions` (role, entity, field key, access), `user_roles` (a user may hold several roles), `teams` and `team_members`.
- **Scope values** on each grant: `none`, `own` (record owner or assignee is the user), `team`, `all`, `linked_customer` (record belongs to the user's customer, which replaces the hardcoded `client_viewer` rule).
- **Field access**: `hidden`, `read`, `write`, for core columns and custom fields alike.
- **System roles**: Owner (cannot be edited or removed, at least one must exist), Admin, and a few starter roles supplied by industry templates. Tenants clone and edit templates freely.
- **Combining several roles**: union of permissions, most permissive scope wins per permission, field access most permissive wins. Document it so nobody is surprised.

### 4.2 Evaluation

- `authorize` middleware checks the permission key and returns 403 when the user has no grant above `none`.
- Repositories receive `scopePredicate(ctx, entity)` and append it to every list, read and write. Single-record reads and updates use the same predicate, so an id guess does not bypass scope.
- Effective permissions are loaded once per request from a cache keyed by `(tenantId, userId, rolesRevision)`. The existing per-request `load_session` read returns the revision.
- A role edit bumps `roles.revision` and emits `rbac.invalidated`. Sockets re-check on the next event.

### 4.3 Rules that prevent the classic failures

1. **No privilege escalation.** A user can only grant permissions they hold, at a scope no wider than their own, and can only assign roles that are no more powerful than theirs.
2. **Last owner protection.** The last Owner cannot be demoted, disabled or deleted.
3. **One field filter on every output channel.** REST responses, list views, exports, global search results, reports, webhooks, realtime events, PDFs and email templates must all pass through the same `filterFields(ctx, entity, row)`. Most permission leaks in configurable CRMs come from the secondary channels, not the main API.
4. **Writes respect field access.** A field marked `read` is dropped or rejected on write, and the choice (drop versus 422) is documented once.
5. **Permission changes are audited** with before and after values.
6. **Dangerous grants are labelled** in the editor (export, delete, manage users, billing) and can require MFA.

### 4.4 Frontend

- A `PermissionStore` signal holds effective permissions. A `*can` directive and `canMatch` guards read from it.
- The role editor is a grid: resources down the side, actions across, scope picker per cell, a separate field-access tab, and a "preview as this role" mode.
- The UI hides what the server would refuse. The server remains authoritative.

### 4.5 Tests that must exist

Privilege escalation attempts, last-owner protection, scope leakage by id guessing, each output channel hiding a restricted field, multi-role union, cache invalidation after a role edit, and tenant A unable to read tenant B's roles. These extend, and do not replace, the RLS isolation test already required.

## 5. Inventory module

This is the module most likely to attract non-IT buyers, and the one where correctness matters most.

**Entities**: products (SKU, name, unit of measure, tracking mode `none`, `batch` or `serial`, active), variants, warehouses and locations, suppliers, purchase orders and lines, goods receipts, stock transfers, stock adjustments, stock counts, reorder rules.

**Ledger, not a counter.** Every change is an append-only row in `stock_movements` (product, location, quantity delta, reason, source document, actor). Stock levels are derived and kept in a table updated in the same transaction. A correction is a reversing movement. Nothing is edited or deleted.

**Concurrency.** Reservation and issue lock the stock-level row with `SELECT ... FOR UPDATE`. A tenant setting decides whether negative stock is allowed. Test with two simultaneous reservations for the last unit.

**Quantities.** Use `numeric(18,4)` or integers in a base unit, never floating point. Keep the money rule from v1.0 for valuation.

**Valuation.** Start with weighted average. FIFO is P1.

**Links.** Sales order lines reserve stock. Fulfilment issues it. Purchase receipts add it. Low stock opens an alert through the existing alerts module, so the incident engine is reused for something other than servers.

**Integrity checks.** A nightly job proves that the sum of movements equals each stock level and reports any drift.

## 6. Product shape: optional modules

Sell one platform with modules that a plan can switch on. The core is always present.

| Module | Contents | Natural buyer |
| --- | --- | --- |
| Core | Users, roles, audit, custom fields and entities, records, activities, search, import/export, API | Everyone |
| CRM | Customers, contacts, leads, opportunities | Sales teams, IT firms |
| Orders and billing | Products, quotes, orders, invoices, payments, GST | Anyone who invoices |
| Inventory | Section 5 | Traders, distributors, ops teams |
| Service desk | Tickets, SLA, escalation | IT firms, support teams |
| Monitoring | Nodes, ingest, probes, incidents, realtime | IT managed-service providers |
| Automation and reporting | Workflows, approvals, report builder | Plan-gated upsell |

Industry templates (IT services, operations and helpdesk, distribution and inventory) seed roles, entities, fields, statuses and dashboards. They are configuration data, not code branches.

## 7. Roadmap

Estimates assume one developer at about 20 hours a week with AI agents writing most of the code and you reviewing it. They are indicative. Review time is what usually stretches them.

| Phase | Scope | Exit criteria | Weeks |
| --- | --- | --- | --- |
| 0. Decisions and spec v1.1 | Section 9 decisions. Revise docs 01 to 05. Add `06_BUILD_PLAN.md`. Run Prompt A | Every change in Section 2 and every P0 in Section 3 has an ID and acceptance criteria | 2 |
| 1. Foundation | v1.0 build steps 1 to 3, then RBAC, queue, email provider, MFA, reset, invitations | RLS isolation test green. Full RBAC test list from 4.5 green. Auth flows pass end-to-end | 6 to 8 |
| 2. Metadata and CRM core | Dynamic engine, generic records API, views, search, customers, contacts, leads, opportunities, activities, attachments, import and export, audit | An admin adds an entity, fields, layout and status flow with no deploy. AC-10 and AC-11 pass. A 10,000-row import completes | 8 to 10 |
| 3. Orders and inventory | Products, price books, quotes, orders, invoices, GST, stock ledger, purchase orders, reservations | No oversell under concurrent reservation. Ledger reconciles to levels. Sample invoices match an accountant's figures | 8 to 10 |
| 4. Platform and billing | Super-admin, signup, templates, plans and limits, Razorpay or Stripe, branding | A stranger signs up, picks a template, pays and is limited by plan. Suspension fails closed | 5 to 6 |
| 5. Service desk and automation | Tickets, SLA clock and scanner, workflows, approvals, webhooks, notification preferences | AC-05 and AC-06 pass. Workflow loop guard proven. Webhook retry and replay work | 6 to 8 |
| 6. Reporting | Report builder, scheduled reports, dashboard widget builder | Reports respect field access. Export matches screen | 4 to 5 |
| 7. Monitoring module | v1.0 build steps 8 and 9 as an optional module | AC-07 and AC-08 pass. Module off means 404 and no scanner work for that tenant | 6 to 8 |
| 8. Hardening and beta | Section 8 checklist, load test, restore drill, security review, docs, three to five design partners | Every item in the "before first paying customer" column is done | 6 |

Total is roughly 12 to 15 months. To reach revenue sooner, run a paid early-access program with design partners after Phase 4 and the "before first paying customer" items in Section 8, then reach general availability after Phase 8. Do not take money before those items are done, because a tenant data leak ends a small product.

## 8. Production-readiness checklist

"Paying" means required before the first paying customer. "GA" means required before general availability.

| Area | Item | When |
| --- | --- | --- |
| Security | RLS isolation tests and the boot-time role assertion running in CI | Paying |
| Security | Dependency, secret and static-analysis scanning in CI (npm audit or Renovate, gitleaks, CodeQL or similar) | Paying |
| Security | Secrets in a secret manager. Signing-key rotation rehearsed | Paying |
| Security | SSRF protection on webhooks and probes (block private and link-local ranges, re-check after redirects), upload hardening, CSV-injection-safe export, HTML sanitization | Paying |
| Security | Encryption in transit and at rest. Optional field-level encryption for sensitive custom fields | Paying |
| Security | External penetration test with findings fixed, `security.txt`, disclosure policy | GA |
| Reliability | Automated backups with point-in-time recovery. Restore drill timed. RPO and RTO written down | Paying |
| Reliability | Expand-then-contract migration practice, rehearsed on a production-sized copy | Paying |
| Reliability | Graceful shutdown, pool sizing, statement timeouts, per-tenant rate and quota limits against noisy neighbours | Paying |
| Reliability | Load test at twice the target shape (200 tenants) | Paying |
| Reliability | Standby database or multi-AZ, written disaster-recovery plan | GA |
| Observability | Error tracking (for example Sentry), uptime checks, central logs with retention, alerts that reach your phone | Paying |
| Observability | Public status page, OpenTelemetry traces | GA |
| Delivery | CI/CD with a staging environment that matches production, infrastructure as code, pinned images, tested rollback | Paying |
| Delivery | Playwright end-to-end tests: signup, login, role edit, quote to invoice, stock reservation | Paying |
| Legal | Terms of Service, Privacy Policy, Data Processing Agreement, subprocessor list, reviewed by a lawyer | Paying |
| Legal | India's Digital Personal Data Protection Act 2023 duties (notice, consent, grievance contact, breach notification). Check the current rules and timelines. GDPR if you serve the EU | Paying |
| Legal | Business registration and GST for your own sales, confirmed with an accountant | Paying |
| Data | Self-serve tenant export and deletion, retention policy, audit-log retention | Paying |
| Data | Hosting region that your customers accept (for India, a Mumbai region) | Paying |
| Support | Support inbox (use your own service desk), runbooks, incident process, help centre, changelog | Paying |
| Support | Pricing page, demo tenant, a support SLA a solo operator can actually meet | Paying |
| Assurance | SOC 2 or ISO 27001 readiness work | After GA |

## 9. Decisions you need to make

Each has a recommended default so Phase 0 is not blocked.

| Decision | Options | Recommended default |
| --- | --- | --- |
| Sale model | SaaS only; SaaS plus self-hosted licence; selling the source code | SaaS only. Selling source removes recurring income and adds support burden and piracy risk |
| First market | IT service firms; ops and helpdesk teams; distributors | IT service firms for launch messaging, because monitoring plus service desk is your differentiator. The platform stays generic |
| Pricing | Per user per month with module tiers; flat tiers | Per user with three tiers. 14-day trial, no free plan at first |
| Hosting and region | Cloud provider and managed or self-run PostgreSQL | Mumbai region. Confirm TimescaleDB support before choosing, or run without it until the monitoring module ships |
| Payments | Razorpay, Stripe, both | Razorpay for INR first. Add Stripe when you have non-Indian customers |
| Tax scope | India GST only; multi-country | India GST only at launch |
| Multi-role conflict policy | Union; deny-overrides | Union, documented in the role editor |
| Custom-field filtering | Unlimited; capped per entity | Cap filterable custom fields per entity, for example 20, with expression indexes for promoted fields |
| Languages | English only; more | English only, with i18n keys in place |
| Name and brand | Keep "Dynamic CRM"; choose a distinctive name | Choose a distinctive name and domain. A generic name is hard to trademark and hard to find in search |

## 10. Prompt A: revise the specification set (v1.0 to v1.1)

How to use it: export this document as Markdown and save it as `docs/06_BUILD_PLAN.md`. Put your five existing documents in `docs/`. Run the prompt below in your agent (Claude Code, Cursor or Antigravity). Review the output yourself before any implementation starts. This phase is where product decisions get made, so it is where your attention is best spent.

```text
ROLE
You are a principal software architect and technical writer. You write specifications that an AI coding agent can implement without making product decisions of its own.

PRODUCT
Dynamic CRM: a multi-tenant SaaS business platform for IT service firms, operations teams, inventory management and order management. Each tenant customizes entities, fields, status lifecycles, forms, roles, permissions and dashboards without a code deploy. It will be sold commercially, so every requirement is judged against "production ready".

INPUTS (read all of them fully before writing anything)
- docs/01_PRD.md, docs/02_ARCHITECTURE.md (v1.0, approved), docs/03_DATABASE_SCHEMA.md, docs/04_DYNAMIC_ENGINE.md, docs/05_DESIGN_SYSTEM.md
- docs/06_BUILD_PLAN.md. Where it conflicts with v1.0, 06 wins. Section 9 recommended defaults are the decisions unless I state otherwise below.

TASK
Produce v1.1 of the specification set. Write no application code. Write only specifications, the SQL in the schema document, and TypeScript type signatures.

NON-NEGOTIABLES CARRIED OVER FROM v1.0
- Modular monolith, one Node.js process, PostgreSQL as system of record.
- Shared schema, tenant_id on every tenant row, FORCE ROW LEVEL SECURITY, runtime role without BYPASSRLS, boot assertion that refuses a superuser or BYPASSRLS role.
- withTenant() is the only path to tenant data. set_config(..., true) is transaction-local. Client-supplied tenant_id is never trusted.
- Server-side Zod validation is authoritative. Money is integer minor units. Statuses are rows, not enums.
- Audit write inside the same transaction as the mutation.
- Fail closed on suspended tenants, missing context and unknown permissions.
- Every acceptance criterion maps to a named automated test.

CHANGES TO APPLY (details in docs/06_BUILD_PLAN.md)
1. Section 2: every row of the "Changes to existing architecture decisions" table.
2. Section 3: every P0 and P1 item. P2 items appear in the PRD as "Later" with no design.
3. Section 4: the customizable RBAC design, including the rules in 4.3 and the tests in 4.5.
4. Section 5: the inventory ledger design.
5. Section 6: optional modules and industry templates as configuration data.

DELIVERABLES (write each as a file)
1. docs/CHANGELOG.md: every v1.0 requirement that was changed, moved or removed, with the reason. Nothing is dropped silently.
2. docs/01_PRD.md v1.1: new functional requirement groups (RBAC, platform and billing, inventory, orders and GST, activities, leads, automation, webhooks and API, notifications, import and export, search, reporting). Each requirement has an ID (FR-XXX-NN), a priority (P0, P1, P2) and Given/When/Then acceptance criteria. Non-functional requirements for performance, tenant quotas, availability, RPO and RTO, accessibility, i18n and security.
3. docs/02_ARCHITECTURE.md v1.1: the changes above, with the decision log extended, the module table updated, the build order rewritten to match the phases in 06 Section 7, and the verification table extended.
4. docs/03_DATABASE_SCHEMA.md v1.1: complete DDL for every new table, with RLS policies, indexes beginning with tenant_id, constraints, the SECURITY DEFINER allowlist, and migration order. Each table states its purpose and the FR IDs that use it.
5. docs/04_DYNAMIC_ENGINE.md v1.1: relationships between entities, formula and rollup fields (with a sandboxed expression grammar), layouts, saved views, conditional rules, the filterable-custom-field strategy, field-permission integration, and the generic /records/:entity API contract with request and response examples.
6. docs/05_DESIGN_SYSTEM.md: add the role editor, view builder, workflow builder, report builder, onboarding checklist, and billing and plan screens.
7. docs/07_RBAC.md: effective-permission algorithm in pseudocode, scope and field precedence, cache and invalidation, and the full test matrix.
8. docs/08_INVENTORY.md: entities, ledger rules, reservation and concurrency rules, valuation, reconciliation job.
9. docs/09_ORDERS_TAX.md: quote to order to invoice state machines, GST rules, and at least six worked numeric examples (intra-state, inter-state, line discount, document discount, rounding, multi-currency).
10. docs/10_PLATFORM_BILLING.md: super-admin realm, support-access grant, signup and template seeding, plans and limits enforcement, gateway webhooks and idempotency, dunning, suspension.
11. docs/11_SECURITY_COMPLIANCE.md: STRIDE threat model per module, data classification, retention, SSRF and upload rules, DPDP Act and GDPR mapping. Mark every legal point that needs a lawyer's confirmation.
12. docs/12_TRACEABILITY.md: one table mapping FR ID to database table to endpoint to test name to build phase.
13. Update docs/agent-rules/* and the installed rule files so they reflect v1.1, in the same change.

RULES
- Be specific. Use numbers, limits, state machines and exact error codes instead of adjectives. "Fast" and "secure" are not requirements.
- Where something is undecided, write the recommended default, mark it "Assumption" and list it under "Open questions" in the PRD. Do not stop to ask unless the answer changes the data model or the security model.
- Keep terminology neutral across industries (assignee, record, owner). IT vocabulary lives only in the IT-services template and the monitoring module.
- Do not add a technology that is not in v1.0 unless 06 names it. Justify any other addition in the decision log with the alternative you rejected.
- Check that every new tenant table has tenant_id, RLS, the reject_tenant_id_change trigger and an isolation test entry.
- Check that every output channel (REST, export, search, reports, webhooks, realtime, PDF, email templates) is listed as passing through the same field filter.

DONE WHEN
- A different engineer or agent could implement any single phase from these documents without asking a product question.
- Every P0 item in 06 Section 3 has at least one FR with acceptance criteria and a row in the traceability table.
- No v1.0 requirement is missing from either the new documents or the CHANGELOG.

FINAL MESSAGE
List the assumptions you made, the open questions that need my answer, and any place where v1.0 and 06 conflicted and how you resolved it.
```

## 11. Prompt B: implement one phase

How to use it: replace `{N}` and `{PHASE NAME}` with a phase from Section 7 and paste the "phase emphasis" line from the table below it. Run one phase per session. Do not start the next until the exit criteria in Section 7 are met and the tests are green.

```text
ROLE
You are a senior full-stack engineer implementing one phase of Dynamic CRM in an existing repository. You follow the specification. You do not redesign it.

READ FIRST, EVERY SESSION
AGENTS.md, docs/02_ARCHITECTURE.md, docs/03_DATABASE_SCHEMA.md, docs/04_DYNAMIC_ENGINE.md, docs/07_RBAC.md, docs/11_SECURITY_COMPLIANCE.md, docs/12_TRACEABILITY.md, and Section 7 of docs/06_BUILD_PLAN.md for the phase below.

TASK
Implement Phase {N}: {PHASE NAME}. Scope is exactly the FR IDs that docs/12_TRACEABILITY.md assigns to this phase. Nothing more.

PHASE EMPHASIS
{paste from the table}

STANDING RULES
1. Order inside a phase: migration and schema doc update, RLS policy and isolation test, repository, service, controller, permission keys and authorize, frontend, tests.
2. Every new tenant table has tenant_id, forced RLS, the policy, the reject_tenant_id_change trigger, an index that starts with tenant_id, and an isolation test.
3. Tenant data is touched only through withTenant(). Production code outside db/with-tenant.ts and db/privileged.ts never imports the pool. tenantId never comes from a request body or query.
4. Every route declares a permission key from the catalog. Add new keys to the catalog and test 403 and scope behaviour for each.
5. Every entity leaving the system (REST, export, search, report, webhook, realtime, PDF, email) passes through filterFields(ctx, entity, row).
6. Every mutation writes its audit row in the same transaction.
7. No undocumented column, table or endpoint. If the spec is wrong or incomplete, stop and propose the spec change first, then implement.
8. Money is integer minor units. Quantities are numeric(18,4) or integers, never floats.
9. Errors are AppError with stable codes. Never return exception text, SQL or stack traces.
10. TypeScript strict flags on. No any, no ts-ignore, no non-null assertions without a comment. Zod at every boundary.
11. Frontend: standalone components, OnPush, signals, reactive forms, i18n keys instead of literal strings, keyboard and screen-reader support, tokens from the design system.
12. Dependencies: add one only when necessary, pin the version, state its licence in the change description, and refuse GPL or AGPL packages unless I approve.
13. Public endpoints (login, signup, web-to-lead, webhooks received) get rate limits and abuse tests.
14. Do not refactor outside the scope. Do not weaken or delete a test to make it pass.

WORKFLOW
1. Restate the scope, list the files you will create or change, the risks, and any question that affects the data model or security. If there is none, continue. Otherwise stop and ask.
2. Build in small vertical slices. Run the full test suite after each slice. Keep it green.
3. Before finishing, run this self-review: tenant isolation, permission scope, field filtering on every output channel, audit coverage, error sanitization, migration safety (can it run on a table with data without long locks), and rollback.

DONE WHEN
- Every acceptance criterion in this phase's FRs has a passing automated test with the name given in the traceability table.
- Exit criteria for this phase in 06 Section 7 are demonstrably met.
- CI is green: typecheck, lint, unit, integration (PostgreSQL 17), and the isolation suite.

FINAL REPORT
List what was built per FR ID, the tests added, assumptions made, spec changes proposed, known gaps, and the exact commands to run the migrations and tests.
```

### Phase emphasis lines

| Phase | Emphasis to paste |
| --- | --- |
| 1. Foundation | Land the isolation test before any feature. Build the permission catalog, role tables, `scopePredicate` and `filterFields` here so later phases only consume them. Auth flows must give identical responses for known and unknown emails |
| 2. Metadata and CRM core | The generic `/records/:entity` path is the default for new entities. Custom-field filters must use the documented index strategy. Import runs on the queue with a dry run, row-level errors and a cap on size |
| 3. Orders and inventory | Ledger is append-only. Test two concurrent reservations for the last unit. Verify GST outputs against the worked examples in docs/09\_ORDERS\_TAX.md to the minor unit |
| 4. Platform and billing | Super-admin uses a separate auth realm. Gateway webhooks are verified by signature and are idempotent. Plan limits are enforced in services, and suspension must fail closed |
| 5. Service desk and automation | The SLA clock stays a pure function. Workflows run on the queue with a loop guard and a per-tenant execution cap. Webhook delivery signs payloads and retries with backoff |
| 6. Reporting | Reports and exports run through `filterFields` and `scopePredicate`. Enforce statement timeouts and row caps so one tenant cannot starve the database |
| 7. Monitoring module | Behind the module flag. A disabled tenant costs no scanner or probe work. Keep the idempotency, clock-skew and forged-tenant tests from v1.0 |
| 8. Hardening and beta | No new features. Close the Section 8 checklist, run the load test and the single-tenant restore drill, fix findings, write the runbooks and help articles |

## 12. Suggested first week

1. Answer the Section 9 decisions, even if you accept every default.
2. Save this document as `docs/06_BUILD_PLAN.md` and run Prompt A.
3. Read the generated `07_RBAC.md`, `09_ORDERS_TAX.md` and `12_TRACEABILITY.md` yourself. These three decide most of the product.
4. Ask an accountant to check the GST worked examples and a lawyer to check the legal items marked in `11_SECURITY_COMPLIANCE.md`.
5. Only then run Prompt B for Phase 1.

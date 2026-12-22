# Dynamic CRM — Platform Admin, Onboarding & Billing Specification (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Governs | Super-admin realm, support grants, signup/templates, plans, Razorpay/Stripe billing, dunning, and tenant export/delete |

Requirements: `FR-PLAT-01`..`07`. Schema: `plans`, `tenant_modules`, `tenant_subscriptions`, `billing_webhook_events`, `platform_invoices`, `platform_admins`, `support_access_grants`, `tenant_export_requests` (`03_DATABASE_SCHEMA.md`).

---

## 1. Platform Super-Admin Realm (`FR-PLAT-01`)

- Completely isolated from `users` and tenant EdDSA keys:
  - Table: `platform_admins` (mandatory TOTP MFA).
  - JWT signing keys: `PLATFORM_JWT_KEYS` (`iss: 'dynamic-crm-platform'`, `aud: 'platform-admin'`). Tenant routes reject platform tokens; `/platform/v1/*` routes reject tenant tokens.
- Capabilities without support grant: list tenants, view non-PII health/usage metrics (`active_users`, `record_count`, `storage_bytes`, `subscription_status`), manage plans, suspend/unsuspend tenants.

## 2. Support Access Grant (`FR-PLAT-02`)

1. Platform operators CANNOT open `withTenant(tenantId)` against any tenant's business data without a valid `support_access_grants` row (`expires_at > now() AND revoked_at IS NULL`).
2. Only a tenant `Owner` can create a grant (`POST /api/v1/support-access-grants`, duration `1h`, `4h`, or `24h`, reason required) and revoke it early (`DELETE /api/v1/support-access-grants/:id`).
3. Every request executed by a super-admin under a grant sets `ctx.supportGrantId`, writes `audit_logs` (`actor_user_id = null`, metadata recording `platformAdminId` + `supportGrantId`), and stays read-only unless explicitly escalated.

## 3. Self-Signup & Industry Template Seeding (`FR-PLAT-03`)

`POST /public/signup` (protected by Turnstile CAPTCHA + `rate_limit_buckets`):
1. Validates email uniqueness (`lookup_user_by_email`).
2. Creates tenant in `trialing` (`trial_ends_at = now() + 14 days`), assigns starter plan, creates `Owner` role + user (Argon2id hash), sends email verification token (`FR-AUTH-03`), and runs template seed transaction:
   - `it_services`: enables `core`, `crm`, `orders_billing`, `service_desk`, `monitoring`; seeds MSP roles (`Owner`, `Admin`, `Technician`, `Account Manager`, `Linked Customer Viewer`), SLA contract, SSL rules, and dashboard layouts.
   - `ops_helpdesk`: enables `core`, `crm`, `service_desk`, `automation_reporting`; disables `monitoring`; seeds ops/helpdesk roles and ticket statuses.
   - `distribution_inventory`: enables `core`, `crm`, `orders_billing`, `inventory`; disables `monitoring` and `service_desk`; seeds `Warehouse Clerk` + `Sales Manager` roles, default warehouse, and GST-ready product/invoice templates.

## 4. Plans, Quotas & Module Flags (`FR-PLAT-04`)

- **Module Guard:** Every module router attaches `moduleGuard(moduleKey)`. If `tenant_modules.enabled = false` for that tenant, middleware immediately returns `404 NOT_FOUND` (no partial payload). Background scanners (`claim_due_probes`, `claim_stale_heartbeats`, `sla-scanner`, `inventory.reconcile`) skip disabled modules.
- **Service-Layer Quotas:** Plan JSON `limits` (`maxUsers`, `maxRecords`, `maxStorageBytes`, `maxDailyWorkflowRuns`, `maxApiRequestsPerDay`) are checked inside the mutating service inside `withTenant`. Exceeding a limit throws `402 PAYMENT_REQUIRED` / `403 FORBIDDEN` (`PLAN_LIMIT_EXCEEDED`) — UI disabling alone is never relied upon.

## 5. SaaS Billing, Webhooks & Dunning (`FR-PLAT-05`)

- **Primary Gateway:** Razorpay Subscriptions (INR, per-user seat billing). Stripe adapter implements the same `BillingGateway` port for international expansion.
- **Webhook Verification & Idempotency (`POST /public/webhooks/razorpay`):**
  1. Verify `X-Razorpay-Signature` HMAC-SHA256 against raw request body using `crypto.timingSafeEqual`. Invalid signature → `401`.
  2. Insert `(gateway, event_id)` into `billing_webhook_events` (`ON CONFLICT DO NOTHING`). If zero rows inserted, return `200 { deduplicated: true }`.
  3. Update `tenant_subscriptions`, `tenants.subscription_status`, and issue `platform_invoices` (applying India GST 18% on Dynamic CRM SaaS fees).
- **Dunning & Fail-Closed Suspension:**
  - `subscription.charged` → `active`, clears `grace_until`.
  - `subscription.pending` / `invoice.payment_failed` → `past_due`, sets `grace_until = now() + 7 days`, sends dunning emails on Day 0, Day 3, Day 6 via `pg-boss`.
  - When `now() > grace_until` (or trial expired with no active subscription) → `tenants.status = 'suspended'`, `subscription_status = 'suspended'`.
  - **Fail-closed:** `load_session`, `lookup_ingest_credential`, `lookup_api_key`, and `pg-boss` tenant jobs reject `tenants.status <> 'active'` immediately (`403 TENANT_SUSPENDED`).

## 6. Tenant Export, Import & Deletion (`FR-PLAT-06`)

- **Export:** `POST /api/v1/tenant/export` (Owner only) enqueues `export.tenant` on `pg-boss`. Dumps all tenant tables (selected inside `withTenant`) as schema-versioned NDJSON + CSV bundle to S3 (`tenant_export_requests`), valid for 24h presigned download.
- **Import / Restore Drill:** CLI/admin tool validates manifest version, remaps UUIDs if restoring into a staging tenant, inserts under `withTenant`, and reconciles row counts.
- **Deletion:** Owner requests deletion (`delete_scheduled_at = now() + 14 days`). After grace period, ops job purges S3 objects and executes ordered delete inside migrator transaction while retaining anonymized billing/tax ledger entries required by Indian law (`docs/11_SECURITY_COMPLIANCE.md`).

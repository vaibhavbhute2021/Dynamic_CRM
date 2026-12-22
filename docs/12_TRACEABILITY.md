# Dynamic CRM — Requirement Traceability Matrix (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Purpose | Maps every FR ID to DB table(s), API endpoint(s), automated test name, and build phase |

Every acceptance criterion in [01_PRD.md](01_PRD.md) maps to an automated test listed below. No phase is complete until all tests assigned to that phase pass in CI against PostgreSQL 17.

| FR ID | Priority | DB Table(s) | API Endpoint(s) | Automated Test Name | Phase |
| --- | --- | --- | --- | --- | --- |
| `FR-RBAC-01` | P0 | `roles`, `user_roles` | `GET/POST/PATCH/DELETE /api/v1/roles` | `rbac.last_owner_protection`, `rbac.cross_tenant_isolation` | 1 |
| `FR-RBAC-02` | P0 | `role_permissions`, `teams`, `team_members` | `PUT /api/v1/roles/:id/permissions` | `rbac.multirole_union`, `rbac.scope_id_guessing` | 1 |
| `FR-RBAC-03` | P0 | `field_permissions` | `PUT /api/v1/roles/:id/field-permissions` | `rbac.field_filter_all_channels`, `rbac.field_write_readonly` | 1 |
| `FR-RBAC-04` | P0 | `roles`, `role_permissions`, `user_roles` | `PUT /roles/:id/permissions`, `PATCH /users/:id` | `rbac.privilege_escalation_grant`, `rbac.privilege_escalation_assign` | 1 |
| `FR-RBAC-05` | P0 | `roles`, `audit_logs` | `PUT /api/v1/roles/:id/permissions` | `rbac.cache_invalidation` | 1 |
| `FR-AUTH-01` | P0 | `users`, `refresh_tokens` | `POST /auth/login`, `/refresh`, `/logout` | `auth.refresh_reuse_revokes_family`, `auth.token_version_revocation`, `auth.kid_rotation` | 1 |
| `FR-AUTH-03` | P0 | `auth_tokens`, `users` | `POST /auth/forgot-password`, `/reset-password`, `/verify-email`, `/invitations/accept` | `auth.enumeration_parity_and_lockout` | 1 |
| `FR-AUTH-04` | P0 | `users`, `mfa_recovery_codes` | `POST /auth/mfa/enroll`, `/mfa/verify` | `auth.totp_mfa_and_tenant_policy` | 1 |
| `FR-AUTH-05` | P1 | `users` | `GET/POST /auth/sso/*` | `auth.oidc_saml_callback` | 4 |
| `FR-AUTH-06` | P1 | `refresh_tokens`, `api_keys` | `GET/DELETE /auth/sessions`, `POST /auth/api-tokens` | `auth.session_list_and_personal_token` | 1 |
| `FR-AUD-01` | P0 | `audit_logs` | `GET /api/v1/audit-logs` | `audit.transactional_rollback_and_redaction` | 1 |
| `FR-NOTIF-01` | P0 | `notification_intents`, `email_suppressions` | Internal `Notifier` + bounce webhook | `notif.email_queue_and_suppression` | 1 |
| `FR-EXP-01` | P0 | `users` (`locale`, `timezone`) | `PATCH /auth/me` | `exp.i18n_keys_and_locale_formatting` | 1 |
| `FR-EXP-02` | P0 | `tenants` | `GET /api/v1/dashboard` | `exp.onboarding_checklist_state` | 2 |
| `FR-DYN-01` | P0 | `custom_field_definitions`, `entity_schema_revisions` | `GET/POST/PATCH /custom-fields`, `POST /:id/archive` | `dyn.field_crud_and_type_immutable` (`AC-11`) | 2 |
| `FR-DYN-02` | P0 | `custom_field_definitions` | `POST /custom-fields` | `dyn.field_types_and_retired_enum` (`AC-10`) | 2 |
| `FR-DYN-03` | P0 | `custom_field_definitions`, `dashboard_layouts` | `PUT /dashboard/layout` | `dyn.tenant_isolated_layouts` (`AC-12`) | 2 |
| `FR-DYN-04` | P0 | `custom_entity_definitions`, `custom_records` | `GET/POST/PATCH/DELETE /records/:entity`, `/records/:entity/bulk` | `dyn.generic_records_crud_and_bulk` (`AC-26`) | 2 |
| `FR-DYN-05` | P0 | `status_definitions`, `status_transitions` | `GET/PUT /status-lifecycles/:entity` | `dyn.status_transition_invariants` | 2 |
| `FR-DYN-06` | P0 | `custom_field_definitions` | `POST /records/:entity/query` | `dyn.filterable_cap_20_and_merge` (`AC-26`) | 2 |
| `FR-DYN-07` | P1 | `entity_record_links` | `POST/DELETE /records/:entity/:id/links` | `dyn.lookup_and_m2m_same_tenant` | 2 |
| `FR-DYN-08` | P1 | `custom_field_definitions` | `POST /custom-fields` | `dyn.sandboxed_formula_and_rollup` | 2 |
| `FR-DYN-09` | P1 | `custom_field_definitions` | `POST /records/:entity` | `dyn.conditional_required_rule` | 2 |
| `FR-CRM-01` | P0 | `crm_customers` | `GET/POST/PATCH/DELETE /customers` | `crm.customer_isolation_and_scope` (`AC-01`, `AC-02`) | 2 |
| `FR-CRM-02` | P0 | `crm_contacts` | `GET/POST/PATCH /customers/:id/contacts` | `crm.contact_primary_and_unique_email` | 2 |
| `FR-CRM-03` | P0 | `crm_opportunities` | `GET/POST/PATCH /opportunities` | `crm.opportunity_pipeline_transitions` (`AC-03`) | 2 |
| `FR-CRM-04` | P0 | `crm_leads` | `GET/POST /leads`, `POST /leads/:id/convert`, `POST /public/web-to-lead/:slug` | `crm.lead_conversion_and_web_to_lead_rate_limit` | 2 |
| `FR-CRM-05` | P0 | `crm_activities` | `GET/POST/PATCH /activities` | `crm.activity_timeline_and_scope` | 2 |
| `FR-CRM-06` | P0 | `attachments` | `POST /attachments/presign`, `GET /attachments/:id/download` | `crm.attachment_upload_mime_and_quota` | 2 |
| `FR-CRM-07` | P1 | `crm_customers`, `crm_contacts`, `crm_leads` | `POST /customers/merge`, `POST /recycle-bin/restore` | `crm.duplicate_merge_transaction` | 2 |
| `FR-CRM-08` | P1 | `teams`, `team_members` | `GET/POST/PATCH /teams` | `crm.team_assignment_and_scope` | 2 |
| `FR-SRCH-01` | P0 | `saved_views` | `GET/POST/PATCH/DELETE /saved-views` | `srch.saved_view_respects_field_permissions` | 2 |
| `FR-SRCH-02` | P0 | All searchable CRM tables | `GET /api/v1/search` | `srch.global_search_scope_and_filter_fields` | 2 |
| `FR-IMP-01` | P0 | `import_jobs` | `POST /api/v1/import-jobs`, `GET /import-jobs/:id` | `imp.csv_10k_dry_run_and_errors` (`AC-27`) | 2 |
| `FR-IMP-02` | P0 | `export_jobs` | `POST /api/v1/export-jobs` | `imp.csv_export_formula_injection_escape` (`AC-27`) | 2 |
| `FR-ORD-01` | P0 | `products`, `price_books`, `price_book_entries` | `GET/POST/PATCH /products`, `/price-books` | `ord.product_sku_and_price_book` | 3 |
| `FR-ORD-02` | P0 | `crm_quotes`, `crm_quote_lines` | `GET/POST /quotes`, `POST /quotes/:id/convert` | `ord.quote_to_order_conversion` (`AC-22`) | 3 |
| `FR-ORD-03` | P0 | `crm_orders`, `crm_order_lines` | `GET/POST/PATCH /orders`, `/procurement` | `ord.order_block_hours_and_procurement` (`AC-03`, `AC-04`) | 3 |
| `FR-ORD-04` | P0 | `crm_quotes`, `crm_invoices`, `crm_invoice_lines` | `POST /invoices` | `ord.gst_six_worked_examples` (`AC-21`) | 3 |
| `FR-ORD-05` | P0 | `crm_invoices`, `invoice_payments` | `POST /invoices/:id/issue`, `/payments`, `GET /pdf` | `ord.invoice_payment_and_pdf_filter` (`AC-22`) | 3 |
| `FR-ORD-06` | P0 | `crm_orders`, `crm_invoices` | `POST /invoices` | `ord.multicurrency_exchange_snapshot` (`AC-21`) | 3 |
| `FR-ORD-07` | P1 | `crm_invoices` | `POST /invoices/:id/credit-note` | `ord.credit_note_and_recurring_invoice` | 3 |
| `FR-INV-01` | P0 | `warehouses`, `warehouse_locations`, `suppliers` | `GET/POST /warehouses`, `/suppliers` | `inv.warehouse_location_setup` | 3 |
| `FR-INV-02` | P0 | `stock_movements`, `stock_levels` | `GET /stock-movements`, `/stock-levels` | `inv.ledger_append_only_no_update` | 3 |
| `FR-INV-03` | P0 | `stock_levels`, `stock_reservations` | `POST /orders/:id/reserve`, `/fulfil` | `inv.concurrent_reservation_no_oversell` (`AC-19`) | 3 |
| `FR-INV-04` | P0 | `purchase_orders`, `goods_receipts` | `POST /purchase-orders`, `POST /goods-receipts` | `inv.po_receipt_and_weighted_avg_cost` | 3 |
| `FR-INV-05` | P0 | `stock_transfers`, `stock_adjustments`, `stock_counts` | `POST /stock-transfers`, `/adjustments`, `/counts` | `inv.transfer_and_adjustment_ledger` | 3 |
| `FR-INV-06` | P0 | `reorder_rules`, `alert_incidents` | `GET/POST /reorder-rules` | `inv.low_stock_opens_and_resolves_incident` | 3 |
| `FR-INV-07` | P0 | `stock_levels`, `stock_movements` | Scheduled job `inventory.reconcile` | `inv.nightly_reconciliation_parity` (`AC-20`) | 3 |
| `FR-PLAT-01` | P0 | `platform_admins` | `POST /platform/v1/auth/login`, `GET /tenants` | `plat.superadmin_realm_isolation` | 4 |
| `FR-PLAT-02` | P0 | `support_access_grants` | `POST/DELETE /support-access-grants`, `POST /platform/v1/tenants/:id/support-session` | `plat.support_grant_consent_expiry_audit` (`AC-24`) | 4 |
| `FR-PLAT-03` | P0 | `tenants`, `roles`, `tenant_modules` | `POST /public/signup` | `plat.signup_template_seeding` (`AC-23`) | 4 |
| `FR-PLAT-04` | P0 | `plans`, `tenant_modules`, `tenants` | All module routes + service quota checks | `plat.plan_limits_and_suspended_fail_closed` (`AC-23`, `AC-30`) | 4 |
| `FR-PLAT-05` | P0 | `tenant_subscriptions`, `billing_webhook_events`, `platform_invoices` | `POST /public/webhooks/razorpay` | `plat.billing_webhook_hmac_idempotency_dunning` (`AC-23`) | 4 |
| `FR-PLAT-06` | P0 | `tenant_export_requests` | `POST /tenant/export`, `POST /tenant/delete` | `plat.tenant_export_and_restore_drill` (`AC-25`) | 4 |
| `FR-PLAT-07` | P1 | `tenants` | `PATCH /tenant/branding`, `GET /platform/v1/health` | `plat.branding_and_usage_metering` | 4 |
| `FR-SD-01` | P0 | `crm_tickets`, `ticket_comments` | `GET/POST/PATCH /tickets`, `POST /tickets/:id/comments` | `sd.tickets_comments_and_linked_scope` (`AC-02`) | 5 |
| `FR-SD-02` | P0 | `sla_contracts`, `crm_tickets`, `alert_incidents` | `GET/POST /sla-contracts`, SLA scanner | `sd.sla_clock_walk_and_concurrent_breach` (`AC-05`, `AC-06`) | 5 |
| `FR-SD-03` | P1 | `sla_contracts` | `POST /sla-contracts` | `sd.policy_matching_and_approvals` | 5 |
| `FR-AUTO-01` | P0 | `workflow_rules`, `workflow_runs` | `GET/POST/PATCH /workflows` | `auto.workflow_trigger_and_loop_guard` (`AC-28`) | 5 |
| `FR-AUTO-02` | P1 | `workflow_rules`, `workflow_runs` | `POST /approvals/:id/decide` | `auto.approval_pause_and_resume` | 5 |
| `FR-WHK-01` | P0 | `webhook_endpoints`, `webhook_deliveries` | `GET/POST /webhooks`, `POST /webhooks/deliveries/:id/replay` | `whk.hmac_ssrf_block_retry_replay` (`AC-29`) | 5 |
| `FR-API-01` | P0 | `api_keys` | `GET/POST/DELETE /api-keys`, `GET /openapi.json` | `api.scoped_key_and_rate_limit` | 5 |
| `FR-NOTIF-02` | P0 | `notifications`, `notification_preferences` | `GET /notifications`, `PUT /notification-preferences` | `notif.in_app_preferences_and_realtime` | 5 |
| `FR-RPT-01` | P1 | `report_definitions`, `report_schedules` | `GET/POST /reports`, `POST /reports/:id/run` | `rpt.builder_timeout_scope_and_filter_fields` | 6 |
| `FR-RPT-02` | P1 | `dashboard_layouts`, `report_definitions` | `GET /dashboard`, `PUT /dashboard/layout` | `rpt.dashboard_budget_and_custom_widgets` (`AC-15`) | 6 |
| `FR-AUTH-02` | P0 | `ingest_credentials` | `POST /ingest/credentials`, `/revoke` | `mon.ingest_credential_isolation` | 7 |
| `FR-MON-01`..`09` | P0 | `monitored_nodes`, `telemetry_metrics`, `ingest_receipts`, `alert_rules`, `alert_incidents` | `/nodes`, `/ingest/metrics`, `/ingest/heartbeats`, `/alert-rules`, `/incidents` | `mon.ingest_idempotency_probes_ssl_heartbeat_module_off` (`AC-07`..`09`, `AC-30`) | 7 |
| `NFR-01` | P0 | All tables | All routes | `sec.rls_two_tenant_isolation_and_boot_assertion` (`AC-01`) | 1 |
| `NFR-02`, `03` | P0 | `telemetry_metrics`, `dashboard_layouts` | `/ingest/metrics`, `/dashboard` | `perf.staging_ingest_and_dashboard_benchmarks` (`AC-15`) | 8 |

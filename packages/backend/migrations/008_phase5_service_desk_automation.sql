BEGIN;

CREATE TABLE workflow_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  trigger_event text NOT NULL,
  condition_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  actions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  workflow_rule_id uuid NOT NULL REFERENCES workflow_rules (id) ON DELETE CASCADE,
  trigger_event text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  depth integer NOT NULL DEFAULT 0 CHECK (depth >= 0),
  status text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'skipped_loop', 'skipped_quota')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE workflow_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  workflow_run_id uuid NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
  approver_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_note text,
  decided_by uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  url text NOT NULL,
  events text[] NOT NULL,
  secret_encrypted text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivered', 'failed', 'blocked_ssrf')),
  attempt_count integer NOT NULL DEFAULT 0,
  response_status integer,
  last_error text,
  next_retry_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_type text NOT NULL,
  email_enabled boolean NOT NULL DEFAULT true,
  in_app_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_notif_prefs_uniq UNIQUE (tenant_id, user_id, event_type)
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX workflow_rules_tenant_evt_idx ON workflow_rules (tenant_id, trigger_event) WHERE active = true;
CREATE INDEX workflow_runs_tenant_corr_idx ON workflow_runs (tenant_id, correlation_id, created_at DESC);
CREATE INDEX workflow_runs_tenant_day_idx ON workflow_runs (tenant_id, created_at DESC);
CREATE INDEX webhook_deliveries_tenant_idx ON webhook_deliveries (tenant_id, status, created_at DESC);
CREATE INDEX api_keys_tenant_idx ON api_keys (tenant_id) WHERE revoked_at IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflow_rules', 'webhook_endpoints', 'user_notification_preferences']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'workflow_rules', 'workflow_runs', 'workflow_approvals',
    'webhook_endpoints', 'webhook_deliveries', 'user_notification_preferences', 'api_keys'
  ]
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

-- Allowlisted SECURITY DEFINER SLA breach claimer (skip disabled/suspended tenants)
CREATE OR REPLACE FUNCTION claim_due_sla_breaches(p_limit integer DEFAULT 50)
RETURNS TABLE (
  ticket_id uuid,
  tenant_id uuid,
  customer_id uuid,
  title text,
  priority ticket_priority,
  breached_response boolean,
  breached_resolution boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT
      tk.id,
      (tk.response_due_at IS NOT NULL AND tk.first_responded_at IS NULL AND tk.response_breached = false AND tk.response_due_at <= now()) AS hit_resp,
      (tk.resolution_due_at IS NOT NULL AND tk.resolved_at IS NULL AND tk.resolution_breached = false AND tk.resolution_due_at <= now()) AS hit_res
    FROM public.crm_tickets tk
    JOIN public.tenants t ON t.id = tk.tenant_id AND t.status = 'active'
    LEFT JOIN public.tenant_modules tm ON tm.tenant_id = tk.tenant_id AND tm.module_key = 'service_desk'
    WHERE tk.deleted_at IS NULL
      AND tk.sla_paused_at IS NULL
      AND COALESCE(tm.enabled, true) = true
      AND (
        (tk.response_due_at IS NOT NULL AND tk.first_responded_at IS NULL AND tk.response_breached = false AND tk.response_due_at <= now())
        OR
        (tk.resolution_due_at IS NOT NULL AND tk.resolved_at IS NULL AND tk.resolution_breached = false AND tk.resolution_due_at <= now())
      )
    ORDER BY LEAST(COALESCE(tk.response_due_at, 'infinity'::timestamptz), COALESCE(tk.resolution_due_at, 'infinity'::timestamptz)) ASC
    LIMIT p_limit
    FOR UPDATE OF tk SKIP LOCKED
  )
  UPDATE public.crm_tickets tk
  SET response_breached = tk.response_breached OR due.hit_resp,
      resolution_breached = tk.resolution_breached OR due.hit_res
  FROM due
  WHERE tk.id = due.id
  RETURNING tk.id, tk.tenant_id, tk.customer_id, tk.title, tk.priority, due.hit_resp, due.hit_res;
END;
$$;

-- Allowlisted SECURITY DEFINER public API key lookup (fail-closed on suspended tenants)
CREATE OR REPLACE FUNCTION lookup_api_key(p_key_hash text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  scopes text[],
  tenant_status tenant_status
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT k.id, k.tenant_id, k.scopes, t.status
  FROM public.api_keys k
  JOIN public.tenants t ON t.id = k.tenant_id
  WHERE k.key_hash = p_key_hash
    AND k.revoked_at IS NULL
  LIMIT 1;
END;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  workflow_rules, workflow_runs, workflow_approvals,
  webhook_endpoints, webhook_deliveries, user_notification_preferences, api_keys
  TO dynamic_crm_runtime;

GRANT EXECUTE ON FUNCTION claim_due_sla_breaches(integer) TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION lookup_api_key(text) TO dynamic_crm_runtime;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'workflow_rules', 'workflow_runs', 'workflow_approvals',
    'webhook_endpoints', 'webhook_deliveries', 'user_notification_preferences', 'api_keys'
  )
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('008_phase5_service_desk_automation.sql');
COMMIT;

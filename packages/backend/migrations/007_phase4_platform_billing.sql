BEGIN;

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  price_monthly_inr_minor bigint NOT NULL CHECK (price_monthly_inr_minor >= 0),
  limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_modules text[] NOT NULL DEFAULT ARRAY['core', 'crm'],
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO plans (key, name, price_monthly_inr_minor, limits, default_modules)
VALUES
  (
    'starter',
    'Starter',
    99900,
    '{"maxUsers":5,"maxRecords":10000,"maxStorageBytes":1073741824,"maxDailyWorkflowRuns":500,"maxApiRequestsPerDay":5000}'::jsonb,
    ARRAY['core', 'crm', 'orders_billing', 'service_desk']
  ),
  (
    'growth',
    'Growth',
    249900,
    '{"maxUsers":25,"maxRecords":100000,"maxStorageBytes":10737418240,"maxDailyWorkflowRuns":5000,"maxApiRequestsPerDay":50000}'::jsonb,
    ARRAY['core', 'crm', 'orders_billing', 'inventory', 'service_desk', 'monitoring']
  ),
  (
    'enterprise',
    'Enterprise',
    599900,
    '{"maxUsers":250,"maxRecords":1000000,"maxStorageBytes":107374182400,"maxDailyWorkflowRuns":50000,"maxApiRequestsPerDay":500000}'::jsonb,
    ARRAY['core', 'crm', 'orders_billing', 'inventory', 'service_desk', 'monitoring', 'automation_reporting']
  )
ON CONFLICT (key) DO NOTHING;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES plans (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'trialing'
    CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'suspended', 'cancelled')),
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS grace_until timestamptz,
  ADD COLUMN IF NOT EXISTS delete_scheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS branding jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS industry_template text;

CREATE TABLE tenant_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  module_key text NOT NULL CHECK (
    module_key IN ('core', 'crm', 'orders_billing', 'inventory', 'service_desk', 'monitoring', 'automation_reporting')
  ),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_modules_uniq UNIQUE (tenant_id, module_key)
);

-- Seed all modules enabled for existing tenants (starter/existing demo compatibility)
INSERT INTO tenant_modules (tenant_id, module_key, enabled)
SELECT t.id, m.module_key, true
FROM tenants t
CROSS JOIN (
  VALUES ('core'), ('crm'), ('orders_billing'), ('inventory'), ('service_desk'), ('monitoring'), ('automation_reporting')
) AS m(module_key)
ON CONFLICT (tenant_id, module_key) DO NOTHING;

CREATE TABLE tenant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  plan_id uuid NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
  gateway text NOT NULL CHECK (gateway IN ('razorpay', 'stripe')),
  gateway_subscription_id text,
  status text NOT NULL DEFAULT 'trialing'
    CHECK (status IN ('trialing', 'active', 'past_due', 'suspended', 'cancelled')),
  seats integer NOT NULL DEFAULT 1 CHECK (seats > 0),
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_webhook_events_uniq UNIQUE (gateway, event_id)
);

CREATE TABLE platform_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  subscription_id uuid REFERENCES tenant_subscriptions (id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  currency_code char(3) NOT NULL DEFAULT 'INR',
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  gst_total_minor bigint NOT NULL CHECK (gst_total_minor >= 0),
  grand_total_minor bigint NOT NULL CHECK (grand_total_minor >= 0),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('issued', 'paid', 'void')),
  issued_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_invoices_num_uniq UNIQUE (invoice_number)
);

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  full_name text NOT NULL,
  password_hash text NOT NULL,
  totp_secret_encrypted text NOT NULL,
  mfa_enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  granted_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  reason text NOT NULL,
  allow_write boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_export_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  requested_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  bundle_json jsonb,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX tenant_subscriptions_tenant_idx ON tenant_subscriptions (tenant_id, status);
CREATE INDEX platform_invoices_tenant_idx ON platform_invoices (tenant_id, issued_at DESC);
CREATE INDEX support_access_grants_tenant_idx ON support_access_grants (tenant_id, expires_at DESC);
CREATE INDEX tenant_export_requests_tenant_idx ON tenant_export_requests (tenant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plans', 'tenant_modules', 'tenant_subscriptions', 'platform_admins']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'tenant_modules', 'tenant_subscriptions', 'platform_invoices', 'support_access_grants', 'tenant_export_requests'
  ]
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

-- Allowlisted SECURITY DEFINER helpers for platform realm
CREATE OR REPLACE FUNCTION verify_support_access_grant(p_grant_id uuid, p_tenant_id uuid)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  allow_write boolean,
  expires_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT g.id, g.tenant_id, g.allow_write, g.expires_at
  FROM public.support_access_grants AS g
  WHERE g.id = p_grant_id
    AND g.tenant_id = p_tenant_id
    AND g.revoked_at IS NULL
    AND g.expires_at > now();
END;
$$;

CREATE OR REPLACE FUNCTION platform_list_tenants()
RETURNS TABLE (
  id uuid,
  slug text,
  name text,
  status tenant_status,
  subscription_status text,
  plan_id uuid,
  trial_ends_at timestamptz,
  grace_until timestamptz,
  delete_scheduled_at timestamptz,
  active_users bigint,
  record_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    t.id,
    t.slug::text,
    t.name,
    t.status,
    t.subscription_status,
    t.plan_id,
    t.trial_ends_at,
    t.grace_until,
    t.delete_scheduled_at,
    (SELECT COUNT(*) FROM public.users u WHERE u.tenant_id = t.id AND u.status = 'active') AS active_users,
    (SELECT COUNT(*) FROM public.crm_customers c WHERE c.tenant_id = t.id AND c.deleted_at IS NULL) AS record_count
  FROM public.tenants t
  ORDER BY t.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION platform_set_tenant_status(
  p_tenant_id uuid,
  p_status tenant_status,
  p_subscription_status text,
  p_grace_until timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.tenants
  SET status = p_status,
      subscription_status = p_subscription_status,
      grace_until = p_grace_until
  WHERE id = p_tenant_id;
END;
$$;

GRANT SELECT ON plans TO dynamic_crm_runtime;
GRANT SELECT, INSERT, UPDATE ON platform_admins TO dynamic_crm_runtime;
GRANT SELECT, INSERT ON billing_webhook_events TO dynamic_crm_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  tenant_modules, tenant_subscriptions, platform_invoices, support_access_grants, tenant_export_requests
  TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION verify_support_access_grant(uuid, uuid) TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION platform_list_tenants() TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION platform_set_tenant_status(uuid, tenant_status, text, timestamptz) TO dynamic_crm_runtime;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'plans', 'tenant_modules', 'tenant_subscriptions', 'billing_webhook_events',
    'platform_invoices', 'platform_admins', 'support_access_grants', 'tenant_export_requests'
  )
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('007_phase4_platform_billing.sql');
COMMIT;

BEGIN;

-- Allowlisted SECURITY DEFINER helpers for public signup & webhook tenant lookup
CREATE OR REPLACE FUNCTION public_signup_tenant(
  p_company_name text,
  p_slug text,
  p_owner_email citext,
  p_owner_name text,
  p_password_hash text,
  p_template text,
  p_plan_key text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant_id uuid;
  v_plan_id uuid;
BEGIN
  SELECT id INTO v_plan_id FROM public.plans WHERE key = p_plan_key AND active = true LIMIT 1;
  IF v_plan_id IS NULL THEN
    SELECT id INTO v_plan_id FROM public.plans WHERE key = 'starter' LIMIT 1;
  END IF;

  v_tenant_id := public.provision_tenant(
    p_company_name,
    p_slug,
    p_owner_email,
    p_owner_name,
    p_password_hash,
    'Asia/Kolkata',
    'INR'
  );

  UPDATE public.tenants
  SET plan_id = v_plan_id,
      subscription_status = 'trialing',
      trial_ends_at = now() + interval '14 days',
      industry_template = p_template
  WHERE id = v_tenant_id;

  RETURN v_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION platform_lookup_subscription_tenant(p_gateway_sub_id text)
RETURNS TABLE (
  tenant_id uuid,
  subscription_id uuid,
  plan_id uuid,
  seats integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT ts.tenant_id, ts.id, ts.plan_id, ts.seats
  FROM public.tenant_subscriptions ts
  WHERE ts.gateway_subscription_id = p_gateway_sub_id
  LIMIT 1;
END;
$$;

GRANT EXECUTE ON FUNCTION public_signup_tenant(text, text, citext, text, text, text, text) TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION platform_lookup_subscription_tenant(text) TO dynamic_crm_runtime;

INSERT INTO schema_migrations (filename) VALUES ('007b_phase4_signup_fn.sql');
COMMIT;

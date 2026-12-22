-- script: 004_phase1_rbac_auth.sql
-- Phase 1 v1.1 RBAC, Teams, Auth Tokens, MFA, Email Suppressions, and Rate Limits.

BEGIN;

CREATE TYPE rbac_scope AS ENUM ('none', 'own', 'team', 'all', 'linked_customer');
CREATE TYPE field_access AS ENUM ('hidden', 'read', 'write');
CREATE TYPE auth_token_purpose AS ENUM ('email_verify', 'password_reset', 'invite');

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS mfa_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS state_code char(2),
  ADD COLUMN IF NOT EXISTS allow_negative_stock boolean NOT NULL DEFAULT false;

ALTER TABLE users
  ALTER COLUMN role DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_secret_encrypted text,
  ADD COLUMN IF NOT EXISTS failed_login_count integer NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS locale text NOT NULL DEFAULT 'en-IN';

DROP TRIGGER IF EXISTS users_customer_scope ON users;

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  key text NOT NULL,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  is_owner boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_key_chk CHECK (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  CONSTRAINT roles_name_chk CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT roles_key_uniq UNIQUE (tenant_id, key)
);

CREATE UNIQUE INDEX roles_one_owner_uniq ON roles (tenant_id) WHERE is_owner;

CREATE TABLE role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_key text NOT NULL,
  scope rbac_scope NOT NULL DEFAULT 'none',
  require_recent_mfa boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_permissions_key_chk CHECK (permission_key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  CONSTRAINT role_permissions_uniq UNIQUE (tenant_id, role_id, permission_key)
);

CREATE TABLE field_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  entity_key text NOT NULL,
  field_key text NOT NULL,
  access field_access NOT NULL DEFAULT 'read',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_permissions_uniq UNIQUE (tenant_id, role_id, entity_key, field_key)
);

CREATE TABLE user_roles (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, role_id)
);

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT teams_name_uniq UNIQUE (tenant_id, name)
);

CREATE TABLE team_members (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  team_id uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, team_id, user_id)
);

ALTER TABLE dashboard_layouts
  ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES roles (id) ON DELETE CASCADE;

ALTER TABLE dashboard_layouts DROP CONSTRAINT IF EXISTS dashboard_layouts_owner_chk;
ALTER TABLE dashboard_layouts ADD CONSTRAINT dashboard_layouts_owner_v11_chk CHECK (
  (user_id IS NOT NULL AND role_id IS NULL AND role IS NULL)
  OR (user_id IS NULL AND (role_id IS NOT NULL OR role IS NOT NULL))
);

CREATE UNIQUE INDEX dashboard_layouts_role_id_uniq
  ON dashboard_layouts (tenant_id, role_id)
  WHERE role_id IS NOT NULL AND user_id IS NULL;

CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose auth_token_purpose NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'complaint', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hit_count integer NOT NULL CHECK (hit_count >= 0),
  expires_at timestamptz NOT NULL
);

CREATE INDEX roles_tenant_idx ON roles (tenant_id);
CREATE INDEX role_permissions_tenant_role_idx ON role_permissions (tenant_id, role_id);
CREATE INDEX field_permissions_tenant_role_entity_idx ON field_permissions (tenant_id, role_id, entity_key);
CREATE INDEX user_roles_tenant_user_idx ON user_roles (tenant_id, user_id);
CREATE INDEX user_roles_tenant_role_idx ON user_roles (tenant_id, role_id);
CREATE INDEX teams_tenant_idx ON teams (tenant_id);
CREATE INDEX team_members_tenant_user_idx ON team_members (tenant_id, user_id);
CREATE INDEX auth_tokens_tenant_user_idx ON auth_tokens (tenant_id, user_id, purpose);
CREATE INDEX mfa_recovery_codes_tenant_user_idx ON mfa_recovery_codes (tenant_id, user_id) WHERE used_at IS NULL;
CREATE INDEX rate_limit_buckets_expires_idx ON rate_limit_buckets (expires_at);

-- Last-owner protection & RBAC revision bump triggers
CREATE OR REPLACE FUNCTION prevent_last_owner_removal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_is_owner boolean;
  v_remaining integer;
BEGIN
  SELECT is_owner INTO v_is_owner FROM roles WHERE id = OLD.role_id;
  IF coalesce(v_is_owner, false) THEN
    SELECT count(*) INTO v_remaining
    FROM user_roles AS ur
    JOIN users AS u ON u.id = ur.user_id
    WHERE ur.tenant_id = OLD.tenant_id
      AND ur.role_id = OLD.role_id
      AND ur.user_id <> OLD.user_id
      AND u.status = 'active';
    IF v_remaining = 0 THEN
      RAISE EXCEPTION 'cannot remove the last active owner';
    END IF;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER user_roles_last_owner_guard
  BEFORE DELETE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION prevent_last_owner_removal();

CREATE OR REPLACE FUNCTION bump_role_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_role uuid;
BEGIN
  v_role := COALESCE(NEW.role_id, OLD.role_id);
  UPDATE roles SET revision = revision + 1 WHERE id = v_role;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER role_permissions_bump_rev
  AFTER INSERT OR UPDATE OR DELETE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION bump_role_revision();

CREATE TRIGGER field_permissions_bump_rev
  AFTER INSERT OR UPDATE OR DELETE ON field_permissions
  FOR EACH ROW EXECUTE FUNCTION bump_role_revision();

-- Updated privileged functions for v1.1 RBAC + Auth
DROP FUNCTION IF EXISTS lookup_user_by_email(citext);
CREATE OR REPLACE FUNCTION lookup_user_by_email(p_email citext)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  customer_id uuid,
  password_hash text,
  status user_status,
  full_name text,
  token_version integer,
  mfa_enabled boolean,
  failed_login_count integer,
  locked_until timestamptz,
  tenant_status tenant_status,
  mfa_required boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    u.id,
    u.tenant_id,
    u.customer_id,
    u.password_hash,
    u.status,
    u.full_name,
    u.token_version,
    u.mfa_enabled,
    u.failed_login_count,
    u.locked_until,
    t.status AS tenant_status,
    t.mfa_required
  FROM public.users AS u
  JOIN public.tenants AS t ON t.id = u.tenant_id
  WHERE u.email = p_email
  LIMIT 1;
END;
$$;

DROP FUNCTION IF EXISTS load_session(uuid);
CREATE OR REPLACE FUNCTION load_session(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  customer_id uuid,
  status user_status,
  token_version integer,
  tenant_status tenant_status,
  roles_revision bigint,
  role_ids uuid[],
  team_ids uuid[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    u.id,
    u.tenant_id,
    u.customer_id,
    u.status,
    u.token_version,
    t.status AS tenant_status,
    COALESCE((
      SELECT sum(r.revision)::bigint
      FROM public.user_roles AS ur
      JOIN public.roles AS r ON r.id = ur.role_id
      WHERE ur.user_id = u.id AND ur.tenant_id = u.tenant_id
    ), 0::bigint) AS roles_revision,
    COALESCE((
      SELECT array_agg(ur.role_id ORDER BY ur.role_id)
      FROM public.user_roles AS ur
      WHERE ur.user_id = u.id AND ur.tenant_id = u.tenant_id
    ), ARRAY[]::uuid[]) AS role_ids,
    COALESCE((
      SELECT array_agg(tm.team_id ORDER BY tm.team_id)
      FROM public.team_members AS tm
      WHERE tm.user_id = u.id AND tm.tenant_id = u.tenant_id
    ), ARRAY[]::uuid[]) AS team_ids
  FROM public.users AS u
  JOIN public.tenants AS t ON t.id = u.tenant_id
  WHERE u.id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION purge_rate_limit_buckets()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted_count bigint;
BEGIN
  DELETE FROM public.rate_limit_buckets WHERE expires_at < now();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

CREATE OR REPLACE FUNCTION provision_tenant(
  p_name text,
  p_slug text,
  p_admin_email citext,
  p_admin_name text,
  p_password_hash text,
  p_timezone text DEFAULT 'UTC',
  p_currency char(3) DEFAULT 'USD'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_tenant uuid;
  v_policy uuid;
  v_owner_role uuid;
  v_admin_user uuid;
  v_hours jsonb := '{
    "mon": [["09:00", "17:00"]],
    "tue": [["09:00", "17:00"]],
    "wed": [["09:00", "17:00"]],
    "thu": [["09:00", "17:00"]],
    "fri": [["09:00", "17:00"]]
  }'::jsonb;
  v_targets jsonb := '{
    "urgent": {"response_minutes": 15, "resolution_minutes": 240},
    "high": {"response_minutes": 60, "resolution_minutes": 480},
    "normal": {"response_minutes": 240, "resolution_minutes": 1440},
    "low": {"response_minutes": 480, "resolution_minutes": 4320}
  }'::jsonb;
  v_steps jsonb := '[
    {"after_seconds": 0, "notify": [{"type": "role", "role": "technician"}]},
    {"after_seconds": 900, "notify": [{"type": "role", "role": "tenant_admin"}]}
  ]'::jsonb;
BEGIN
  INSERT INTO tenants (name, slug, timezone, currency_code, status)
  VALUES (p_name, p_slug, p_timezone, p_currency, 'active')
  RETURNING id INTO v_tenant;

  INSERT INTO status_definitions (
    tenant_id, entity_type, key, label, sort_order, category, is_initial, is_terminal, pauses_sla
  ) VALUES
    (v_tenant, 'crm_customer', 'prospect', 'Prospect', 10, 'open', true, false, false),
    (v_tenant, 'crm_customer', 'active', 'Active', 20, 'open', false, false, false),
    (v_tenant, 'crm_customer', 'paused', 'Paused', 30, 'pending', false, false, false),
    (v_tenant, 'crm_customer', 'former', 'Former', 40, 'closed', false, false, false),
    (v_tenant, 'crm_opportunity', 'lead', 'Lead', 10, 'open', true, false, false),
    (v_tenant, 'crm_opportunity', 'qualified', 'Qualified', 20, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'proposal', 'Proposal', 30, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'Negotiation', 40, 'open', false, false, false),
    (v_tenant, 'crm_opportunity', 'won', 'Won', 50, 'closed', false, true, false),
    (v_tenant, 'crm_opportunity', 'lost', 'Lost', 60, 'closed', false, true, false),
    (v_tenant, 'crm_order', 'draft', 'Draft', 10, 'open', true, false, false),
    (v_tenant, 'crm_order', 'quoted', 'Quoted', 20, 'open', false, false, false),
    (v_tenant, 'crm_order', 'approved', 'Approved', 30, 'open', false, false, false),
    (v_tenant, 'crm_order', 'active', 'Active', 40, 'open', false, false, false),
    (v_tenant, 'crm_order', 'expired', 'Expired', 50, 'closed', false, true, false),
    (v_tenant, 'crm_order', 'cancelled', 'Cancelled', 60, 'closed', false, true, false),
    (v_tenant, 'crm_ticket', 'new', 'New', 10, 'open', true, false, false),
    (v_tenant, 'crm_ticket', 'triaged', 'Triaged', 20, 'open', false, false, false),
    (v_tenant, 'crm_ticket', 'in_progress', 'In progress', 30, 'open', false, false, false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'Waiting on customer', 40, 'pending', false, false, true),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'Waiting on vendor', 50, 'pending', false, false, true),
    (v_tenant, 'crm_ticket', 'resolved', 'Resolved', 60, 'closed', false, false, false),
    (v_tenant, 'crm_ticket', 'closed', 'Closed', 70, 'closed', false, true, false);

  INSERT INTO status_transitions (tenant_id, entity_type, from_key, to_key, client_allowed) VALUES
    (v_tenant, 'crm_customer', 'prospect', 'active', false),
    (v_tenant, 'crm_customer', 'prospect', 'former', false),
    (v_tenant, 'crm_customer', 'active', 'paused', false),
    (v_tenant, 'crm_customer', 'active', 'former', false),
    (v_tenant, 'crm_customer', 'paused', 'active', false),
    (v_tenant, 'crm_customer', 'paused', 'former', false),
    (v_tenant, 'crm_customer', 'former', 'active', false),
    (v_tenant, 'crm_opportunity', 'lead', 'qualified', false),
    (v_tenant, 'crm_opportunity', 'lead', 'lost', false),
    (v_tenant, 'crm_opportunity', 'qualified', 'proposal', false),
    (v_tenant, 'crm_opportunity', 'qualified', 'lost', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'negotiation', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'won', false),
    (v_tenant, 'crm_opportunity', 'proposal', 'lost', false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'won', false),
    (v_tenant, 'crm_opportunity', 'negotiation', 'lost', false),
    (v_tenant, 'crm_order', 'draft', 'quoted', false),
    (v_tenant, 'crm_order', 'draft', 'cancelled', false),
    (v_tenant, 'crm_order', 'quoted', 'approved', false),
    (v_tenant, 'crm_order', 'quoted', 'draft', false),
    (v_tenant, 'crm_order', 'quoted', 'cancelled', false),
    (v_tenant, 'crm_order', 'approved', 'active', false),
    (v_tenant, 'crm_order', 'approved', 'cancelled', false),
    (v_tenant, 'crm_order', 'active', 'expired', false),
    (v_tenant, 'crm_order', 'active', 'cancelled', false),
    (v_tenant, 'crm_ticket', 'new', 'triaged', false),
    (v_tenant, 'crm_ticket', 'new', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'new', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'new', 'resolved', false),
    (v_tenant, 'crm_ticket', 'triaged', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'triaged', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'triaged', 'waiting_on_vendor', false),
    (v_tenant, 'crm_ticket', 'triaged', 'resolved', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'waiting_on_customer', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'waiting_on_vendor', false),
    (v_tenant, 'crm_ticket', 'in_progress', 'resolved', false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'waiting_on_customer', 'resolved', false),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'in_progress', false),
    (v_tenant, 'crm_ticket', 'waiting_on_vendor', 'resolved', false),
    (v_tenant, 'crm_ticket', 'resolved', 'closed', false),
    (v_tenant, 'crm_ticket', 'resolved', 'in_progress', true),
    (v_tenant, 'crm_ticket', 'closed', 'in_progress', true);

  INSERT INTO roles (tenant_id, key, name, description, is_system, is_owner)
  VALUES (v_tenant, 'owner', 'Owner', 'Immutable full-access tenant owner', true, true)
  RETURNING id INTO v_owner_role;

  INSERT INTO users (tenant_id, email, full_name, password_hash, role, status, timezone)
  VALUES (v_tenant, p_admin_email, p_admin_name, p_password_hash, 'tenant_admin', 'active', p_timezone)
  RETURNING id INTO v_admin_user;

  INSERT INTO user_roles (tenant_id, user_id, role_id)
  VALUES (v_tenant, v_admin_user, v_owner_role);

  INSERT INTO escalation_policies (tenant_id, name, steps)
  VALUES (v_tenant, 'Default escalation', v_steps)
  RETURNING id INTO v_policy;

  INSERT INTO sla_contracts (
    tenant_id, customer_id, escalation_policy_id, name, clock_mode, timezone,
    business_hours, holidays, targets, is_default
  ) VALUES (
    v_tenant, NULL, v_policy, 'Standard business hours', 'business_hours', p_timezone,
    v_hours, '[]'::jsonb, v_targets, true
  );

  INSERT INTO alert_rules (
    tenant_id, node_kind, escalation_policy_id, name, metric_name,
    comparator, threshold, window_seconds, aggregation, severity, cooldown_seconds
  ) VALUES
    (v_tenant, 'ssl_certificate', v_policy, 'SSL certificate under 30 days', 'ssl.days_remaining',
      'lt', 30, 0, 'last', 'warning', 86400),
    (v_tenant, 'ssl_certificate', v_policy, 'SSL certificate under 7 days', 'ssl.days_remaining',
      'lt', 7, 0, 'last', 'critical', 86400);

  INSERT INTO dashboard_layouts (tenant_id, role_id, name, widgets) VALUES
    (v_tenant, v_owner_role, 'Owner', $json$[
      {"id":"pipeline","type":"pipeline_value","title":"Pipeline","grid":{"x":0,"y":0,"w":6,"h":4},"config":{}},
      {"id":"queue","type":"ticket_queue","title":"Work queue","grid":{"x":6,"y":0,"w":6,"h":4},"config":{}},
      {"id":"hours","type":"block_hours","title":"Block hours","grid":{"x":0,"y":4,"w":6,"h":3},"config":{}},
      {"id":"procurement","type":"procurement","title":"Procurement","grid":{"x":6,"y":4,"w":6,"h":3},"config":{}}
    ]$json$::jsonb);

  RETURN v_tenant;
END;
$function$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'role_permissions', 'field_permissions', 'teams']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['roles', 'role_permissions', 'field_permissions', 'user_roles', 'teams', 'team_members', 'auth_tokens', 'mfa_recovery_codes']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

-- Grants & ownership
GRANT SELECT, INSERT, UPDATE, DELETE ON
  roles, role_permissions, field_permissions, user_roles, teams, team_members,
  auth_tokens, mfa_recovery_codes, email_suppressions, rate_limit_buckets
  TO dynamic_crm_runtime;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'roles', 'role_permissions', 'field_permissions', 'user_roles', 'teams', 'team_members',
    'auth_tokens', 'mfa_recovery_codes', 'email_suppressions', 'rate_limit_buckets'
  )
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;

  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'prevent_last_owner_removal', 'bump_role_revision',
        'lookup_user_by_email', 'load_session', 'purge_rate_limit_buckets', 'provision_tenant'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dynamic_crm_runtime', r.sig);
    EXECUTE format('ALTER FUNCTION %s OWNER TO dynamic_crm_migrator', r.sig);
  END LOOP;

  FOR r IN
    SELECT t.typname
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname IN ('rbac_scope', 'field_access', 'auth_token_purpose')
  LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO dynamic_crm_migrator', r.typname);
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION provision_tenant(text, text, citext, text, text, text, char) FROM dynamic_crm_runtime;

INSERT INTO schema_migrations (filename) VALUES ('004_phase1_rbac_auth.sql');
COMMIT;

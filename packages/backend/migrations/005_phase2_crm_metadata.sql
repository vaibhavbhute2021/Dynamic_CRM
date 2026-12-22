-- script: 005_phase2_crm_metadata.sql
-- Phase 2: Dynamic Engine v1.1, Generic Record Links, Saved Views, Leads,
-- Activities, Attachments, Search (pg_trgm), and Import/Export Jobs.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE custom_field_definitions
  ADD COLUMN IF NOT EXISTS is_filterable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS formula_spec jsonb,
  ADD COLUMN IF NOT EXISTS lookup_target text,
  ADD COLUMN IF NOT EXISTS conditional_rules jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION enforce_filterable_field_cap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE cnt integer;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NOT NEW.is_filterable THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO cnt FROM custom_field_definitions
  WHERE tenant_id = NEW.tenant_id
    AND target_entity = NEW.target_entity
    AND custom_entity_id IS NOT DISTINCT FROM NEW.custom_entity_id
    AND archived_at IS NULL AND is_filterable = true AND id <> NEW.id;
  IF cnt >= 20 THEN
    RAISE EXCEPTION 'filterable custom field cap (20) exceeded';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER custom_field_definitions_filter_cap
  BEFORE INSERT OR UPDATE ON custom_field_definitions
  FOR EACH ROW EXECUTE FUNCTION enforce_filterable_field_cap();

ALTER TABLE crm_customers
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS state_code char(2);

CREATE TABLE entity_record_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  relation_key text NOT NULL,
  source_entity text NOT NULL,
  source_id uuid NOT NULL,
  target_entity text NOT NULL,
  target_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entity_record_links_uniq UNIQUE (tenant_id, relation_key, source_id, target_id)
);

CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  owner_user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('personal', 'tenant')),
  filters jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort jsonb NOT NULL DEFAULT '{}'::jsonb,
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crm_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  team_id uuid REFERENCES teams (id) ON DELETE SET NULL,
  full_name text NOT NULL,
  company_name text,
  email citext,
  phone text,
  source text NOT NULL DEFAULT 'manual',
  status_key text NOT NULL DEFAULT 'new',
  converted_at timestamptz,
  converted_customer_id uuid REFERENCES crm_customers (id) ON DELETE SET NULL,
  converted_contact_id uuid REFERENCES crm_contacts (id) ON DELETE SET NULL,
  converted_opportunity_id uuid REFERENCES crm_opportunities (id) ON DELETE SET NULL,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT crm_leads_custom_attr_obj CHECK (jsonb_typeof(custom_attributes) = 'object'),
  CONSTRAINT crm_leads_custom_attr_size CHECK (octet_length(custom_attributes::text) <= 16384)
);

CREATE TABLE crm_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE CASCADE,
  owner_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('note', 'task', 'reminder', 'call', 'meeting')),
  subject text NOT NULL,
  body text NOT NULL DEFAULT '',
  due_at timestamptz,
  completed_at timestamptz,
  custom_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  customer_id uuid REFERENCES crm_customers (id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'blocked')),
  uploaded_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('queued', 'dry_run_ready', 'running', 'completed', 'failed')),
  dry_run boolean NOT NULL DEFAULT true,
  total_rows integer NOT NULL DEFAULT 0,
  succeeded_rows integer NOT NULL DEFAULT 0,
  failed_rows integer NOT NULL DEFAULT 0,
  source_object_key text NOT NULL,
  error_report_key text,
  errors_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  entity_key text NOT NULL,
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  format text NOT NULL CHECK (format IN ('csv', 'json')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  row_count integer NOT NULL DEFAULT 0,
  output_object_key text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes leading with tenant_id + trigram search
CREATE INDEX entity_record_links_src_idx ON entity_record_links (tenant_id, source_entity, source_id);
CREATE INDEX entity_record_links_tgt_idx ON entity_record_links (tenant_id, target_entity, target_id);
CREATE INDEX saved_views_tenant_entity_idx ON saved_views (tenant_id, entity_key);
CREATE INDEX crm_leads_tenant_status_idx ON crm_leads (tenant_id, status_key) WHERE deleted_at IS NULL;
CREATE INDEX crm_leads_gin_idx ON crm_leads USING GIN (custom_attributes jsonb_ops);
CREATE INDEX crm_customers_name_trgm_idx ON crm_customers USING GIN (name gin_trgm_ops);
CREATE INDEX crm_leads_name_trgm_idx ON crm_leads USING GIN (full_name gin_trgm_ops);
CREATE INDEX crm_activities_entity_idx ON crm_activities (tenant_id, entity_type, entity_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX attachments_entity_idx ON attachments (tenant_id, entity_type, entity_id);
CREATE INDEX import_jobs_tenant_idx ON import_jobs (tenant_id, created_at DESC);
CREATE INDEX export_jobs_tenant_idx ON export_jobs (tenant_id, created_at DESC);

-- Helper to resolve tenant_id by slug for public web-to-lead (SECURITY DEFINER allowlist)
CREATE OR REPLACE FUNCTION lookup_active_tenant_by_slug(p_slug citext)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT id FROM public.tenants WHERE slug = p_slug AND status = 'active' LIMIT 1;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saved_views', 'crm_leads', 'crm_activities', 'import_jobs', 'export_jobs']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['entity_record_links', 'saved_views', 'crm_leads', 'crm_activities', 'attachments', 'import_jobs', 'export_jobs']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION reject_tenant_id_change()', t || '_reject_tenant_change', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (current_setting(''app.tenant_id'', true) IS NOT NULL AND tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  entity_record_links, saved_views, crm_leads, crm_activities, attachments, import_jobs, export_jobs
  TO dynamic_crm_runtime;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
    'entity_record_links', 'saved_views', 'crm_leads', 'crm_activities', 'attachments', 'import_jobs', 'export_jobs'
  )
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO dynamic_crm_migrator', r.tablename);
  END LOOP;

  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('enforce_filterable_field_cap', 'lookup_active_tenant_by_slug')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dynamic_crm_runtime', r.sig);
    EXECUTE format('ALTER FUNCTION %s OWNER TO dynamic_crm_migrator', r.sig);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('005_phase2_crm_metadata.sql');
COMMIT;

-- Seed tenant_modules for every tenant so optional-module guards fail closed from a known row.

BEGIN;

INSERT INTO tenant_modules (tenant_id, module_key, enabled)
SELECT t.id, m.module_key, true
FROM tenants t
CROSS JOIN (
  VALUES
    ('core'),
    ('crm'),
    ('orders_billing'),
    ('inventory'),
    ('service_desk'),
    ('monitoring'),
    ('automation_reporting')
) AS m(module_key)
ON CONFLICT (tenant_id, module_key) DO NOTHING;

CREATE OR REPLACE FUNCTION seed_tenant_modules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.tenant_modules (tenant_id, module_key, enabled)
  VALUES
    (NEW.id, 'core', true),
    (NEW.id, 'crm', true),
    (NEW.id, 'orders_billing', true),
    (NEW.id, 'inventory', true),
    (NEW.id, 'service_desk', true),
    (NEW.id, 'monitoring', true),
    (NEW.id, 'automation_reporting', true)
  ON CONFLICT (tenant_id, module_key) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tenants_seed_modules ON tenants;
CREATE TRIGGER tenants_seed_modules
  AFTER INSERT ON tenants
  FOR EACH ROW
  EXECUTE FUNCTION seed_tenant_modules();

ALTER FUNCTION seed_tenant_modules() OWNER TO dynamic_crm_migrator;

INSERT INTO schema_migrations (filename) VALUES ('011_tenant_modules_seed.sql');
COMMIT;

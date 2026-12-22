-- script: 004b_pgboss_and_auth_helpers.sql
-- Phase 1 addition: pgboss schema owned by runtime role + unauthenticated token lookup helpers.

BEGIN;

CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION dynamic_crm_runtime;

-- Allow runtime role to resolve refresh token and single-use auth tokens before tenant context is set.
CREATE OR REPLACE FUNCTION lookup_refresh_token(p_token_hash text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  user_id uuid,
  family_id uuid,
  expires_at timestamptz,
  revoked_at timestamptz,
  replaced_by uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT r.id, r.tenant_id, r.user_id, r.family_id, r.expires_at, r.revoked_at, r.replaced_by
  FROM public.refresh_tokens AS r
  WHERE r.token_hash = p_token_hash
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION lookup_auth_token(p_token_hash text, p_purpose auth_token_purpose)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  user_id uuid,
  expires_at timestamptz,
  consumed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  SELECT a.id, a.tenant_id, a.user_id, a.expires_at, a.consumed_at
  FROM public.auth_tokens AS a
  WHERE a.token_hash = p_token_hash
    AND a.purpose = p_purpose
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION is_email_suppressed(p_email citext)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.email_suppressions WHERE email = p_email);
$$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('lookup_refresh_token', 'lookup_auth_token', 'is_email_suppressed')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dynamic_crm_runtime', r.sig);
    EXECUTE format('ALTER FUNCTION %s OWNER TO dynamic_crm_migrator', r.sig);
  END LOOP;
END $$;

INSERT INTO schema_migrations (filename) VALUES ('004b_pgboss_and_auth_helpers.sql');
COMMIT;

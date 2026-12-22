-- Phase 7: monitoring scanners skip tenants whose monitoring module is disabled (AC-30).

BEGIN;

CREATE OR REPLACE FUNCTION claim_due_probes(p_limit integer)
RETURNS SETOF monitored_nodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim limit out of range';
  END IF;

  RETURN QUERY
  UPDATE public.monitored_nodes AS n
  SET next_check_at = now() + make_interval(secs => n.check_interval_seconds),
      last_checked_at = now()
  FROM (
    SELECT m.id
    FROM public.monitored_nodes AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id
    JOIN public.tenant_modules AS tm
      ON tm.tenant_id = m.tenant_id
     AND tm.module_key = 'monitoring'
     AND tm.enabled = true
    WHERE m.next_check_at <= now()
      AND m.deleted_at IS NULL
      AND m.check_type IN ('http', 'tcp', 'ssl', 'ping')
      AND t.status = 'active'
    ORDER BY m.next_check_at
    FOR UPDATE OF m SKIP LOCKED
    LIMIT p_limit
  ) AS claimed
  WHERE n.id = claimed.id
  RETURNING n.*;
END;
$$;

CREATE OR REPLACE FUNCTION claim_stale_heartbeats(p_limit integer)
RETURNS SETOF monitored_nodes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'claim limit out of range';
  END IF;

  RETURN QUERY
  UPDATE public.monitored_nodes AS n
  SET stale_claimed_until = now() + INTERVAL '1 minute'
  FROM (
    SELECT m.id
    FROM public.monitored_nodes AS m
    JOIN public.tenants AS t ON t.id = m.tenant_id
    JOIN public.tenant_modules AS tm
      ON tm.tenant_id = m.tenant_id
     AND tm.module_key = 'monitoring'
     AND tm.enabled = true
    WHERE m.deleted_at IS NULL
      AND m.check_type IN ('heartbeat', 'resource')
      AND m.status <> 'maintenance'
      AND t.status = 'active'
      AND (m.stale_claimed_until IS NULL OR m.stale_claimed_until < now())
      AND (
        (
          m.last_seen_at IS NULL
          AND m.created_at <= now() - make_interval(secs => m.check_interval_seconds * m.missed_heartbeat_threshold)
        )
        OR m.last_seen_at <= now() - make_interval(secs => m.check_interval_seconds * m.missed_heartbeat_threshold)
      )
    ORDER BY m.created_at
    FOR UPDATE OF m SKIP LOCKED
    LIMIT p_limit
  ) AS claimed
  WHERE n.id = claimed.id
  RETURNING n.*;
END;
$$;

REVOKE ALL ON FUNCTION claim_due_probes(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_stale_heartbeats(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_due_probes(integer) TO dynamic_crm_runtime;
GRANT EXECUTE ON FUNCTION claim_stale_heartbeats(integer) TO dynamic_crm_runtime;
ALTER FUNCTION claim_due_probes(integer) OWNER TO dynamic_crm_migrator;
ALTER FUNCTION claim_stale_heartbeats(integer) OWNER TO dynamic_crm_migrator;

INSERT INTO schema_migrations (filename) VALUES ('010_phase7_monitoring.sql');
COMMIT;

# Operations runbooks

These notes cover the production checks in Phase 8. Legal review of DPDP/GDPR text stays with counsel.

## Boot and health

1. Confirm the API process uses `dynamic_crm_runtime` (`NOBYPASSRLS`). Boot fails closed if the role is privileged.
2. `GET /healthz` is liveness. `GET /readyz` requires PostgreSQL and the `LISTEN` connection.
3. Suspended tenants fail closed on HTTP, ingest, and scanner claims.

## Backup and restore drill

1. Take a Lightsail PostgreSQL snapshot.
2. Restore into a staging instance.
3. Run `npm run migrate` only if the snapshot is behind the current schema.
4. Point a staging API at the restored database and confirm login, one customer read, and RLS isolation (`npm run test:isolation` against staging credentials).

## Incident response

1. Revoke ingest credentials and user sessions for the affected tenant.
2. Export `audit_logs` for the request ids in the incident window.
3. If a webhook or probe target was abused, rotate the endpoint secret and confirm SSRF blocks still reject private addresses.

## Monitoring module off

When `tenant_modules.monitoring` is false, `/nodes` and ingest return `404`. `claim_due_probes` and `claim_stale_heartbeats` skip that tenant.

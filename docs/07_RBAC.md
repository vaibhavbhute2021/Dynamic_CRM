# Dynamic CRM — Customizable RBAC Specification (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Governs | Permission catalog, tenant roles, record scopes, field access, caching, anti-escalation, and RBAC test matrix |

Requirements: `FR-RBAC-01`..`05` (`01_PRD.md`). Schema: `roles`, `role_permissions`, `field_permissions`, `user_roles`, `teams`, `team_members` (`03_DATABASE_SCHEMA.md`).

---

## 1. Model Overview

1. **Permission Catalog (Code, `@dynamic-crm/shared-types`):** Fixed list of `{resource}.{action}` keys and allowed scopes per key. Tenants cannot invent new permission keys because backend code must enforce them.
2. **Roles (Database, per tenant):** `roles` (`key`, `name`, `is_system`, `is_owner`, `revision`).
   - Every tenant has an immutable `Owner` role (`is_system = true`, `is_owner = true`) holding `all` scope on every permission and `write` on every field.
   - Starter roles (`Admin`, `Technician`/`Assignee`, `Account Manager`, `Warehouse Clerk`, `Linked Customer Viewer`) are seeded by industry templates and may be cloned or edited (except `Owner`).
3. **Scopes (`rbac_scope`):** Ordered from least to most permissive:
   `none (0) < linked_customer (1) < own (2) < team (3) < all (4)`
   - `none`: Denied (`403 FORBIDDEN`).
   - `linked_customer`: Row `customer_id = ctx.customerId` (requires `ctx.customerId !== null`; replaces v1.0 hardcoded `client_viewer`).
   - `own`: Row `owner_user_id = ctx.userId` or `assignee_user_id = ctx.userId` or `created_by = ctx.userId`.
   - `team`: Row owner/assignee is in `ctx.teamIds` (or `row.team_id = ANY(ctx.teamIds)`), plus `own`.
   - `all`: All rows inside the tenant (still bounded by RLS `tenant_id`).
4. **Field Access (`field_access`):** Ordered `hidden (0) < read (1) < write (2)`, defined per `(role_id, entity_key, field_key)`. Unlisted fields default to `read` for internal roles and `hidden` for `linked_customer`-only roles (unless `custom_field_definitions.exposed_to_client = true`, which defaults to `read`/`write` on template creation).

---

## 2. Permission Catalog (Normative Keys)

| Resource | Actions | Dangerous Flag |
| --- | --- | --- |
| `customers` | `read`, `create`, `update`, `delete`, `export` | `delete`, `export` |
| `contacts` | `read`, `create`, `update`, `delete` | `delete` |
| `leads` | `read`, `create`, `update`, `convert`, `delete`, `export` | `delete`, `export` |
| `opportunities` | `read`, `create`, `update`, `delete` | `delete` |
| `activities` | `read`, `create`, `update`, `delete` | `delete` |
| `records` | `read`, `create`, `update`, `delete`, `export` | `delete`, `export` |
| `products` | `read`, `create`, `update`, `delete` | `delete` |
| `quotes` | `read`, `create`, `update`, `approve`, `delete` | `delete` |
| `orders` | `read`, `create`, `update`, `approve`, `delete` | `delete` |
| `invoices` | `read`, `create`, `issue`, `record_payment`, `void` | `void` |
| `inventory` | `read`, `adjust`, `transfer`, `receive`, `reserve`, `count` | `adjust` |
| `purchase_orders` | `read`, `create`, `update`, `approve`, `delete` | `delete` |
| `tickets` | `read`, `create`, `update`, `comment_internal`, `delete` | `delete` |
| `sla` | `read`, `manage` | `manage` |
| `nodes` | `read`, `create`, `update`, `delete` | `delete` |
| `ingest_credentials` | `read`, `create`, `revoke` | `create`, `revoke` |
| `alert_rules` | `read`, `manage` | `manage` |
| `incidents` | `read`, `acknowledge`, `resolve` | — |
| `custom_fields` | `read`, `manage` | `manage` |
| `workflows` | `read`, `manage` | `manage` |
| `webhooks` | `read`, `manage` | `manage` |
| `reports` | `read`, `create`, `export`, `schedule` | `export` |
| `dashboards` | `read`, `edit_personal`, `edit_role` | `edit_role` |
| `users` | `read`, `invite`, `update`, `disable` | `invite`, `update`, `disable` |
| `roles` | `read`, `manage` | `manage` |
| `billing` | `read`, `manage` | `manage` |
| `support_access` | `manage` | `manage` |
| `audit_logs` | `read` | `read` |
| `api_keys` | `read`, `manage` | `manage` |
| `tenant_export` | `manage` | `manage` |

---

## 3. Multi-Role Union & Effective Permission Algorithm

Conflict policy is **Union** (most permissive wins).

```ts
const SCOPE_RANK = { none: 0, linked_customer: 1, own: 2, team: 3, all: 4 } as const;
const ACCESS_RANK = { hidden: 0, read: 1, write: 2 } as const;

export function computeEffectivePermissions(
  roles: Array<{
    isOwner: boolean;
    grants: Array<{ permissionKey: string; scope: RbacScope; requireRecentMfa: boolean }>;
    fields: Array<{ entityKey: string; fieldKey: string; access: FieldAccess }>;
  }>,
  catalogKeys: readonly string[],
): EffectivePermissions {
  if (roles.some((r) => r.isOwner)) {
    return fullOwnerPermissions(catalogKeys);
  }

  const scopes = new Map<string, RbacScope>();
  const mfaFlags = new Map<string, boolean>();
  const fields = new Map<string, Map<string, FieldAccess>>();

  for (const role of roles) {
    for (const g of role.grants) {
      const prev = scopes.get(g.permissionKey) ?? "none";
      if (SCOPE_RANK[g.scope] > SCOPE_RANK[prev]) {
        scopes.set(g.permissionKey, g.scope);
      }
      // Require recent MFA only if ALL granting roles require it (or any? conservative: any active grant requiring MFA sets true)
      if (g.requireRecentMfa && g.scope !== "none") {
        mfaFlags.set(g.permissionKey, true);
      }
    }
    for (const f of role.fields) {
      let entityMap = fields.get(f.entityKey);
      if (!entityMap) {
        entityMap = new Map();
        fields.set(f.entityKey, entityMap);
      }
      const prev = entityMap.get(f.fieldKey) ?? "hidden";
      if (ACCESS_RANK[f.access] > ACCESS_RANK[prev]) {
        entityMap.set(f.fieldKey, f.access);
      }
    }
  }

  return { isOwner: false, scopes, mfaFlags, fields };
}
```

*Note on `linked_customer` + internal `own` union:* If a user somehow holds both `linked_customer` and `own` on two roles, `own` ranks higher in internal scope; in practice `linked_customer` roles are assigned only to external customer users (`users.customer_id IS NOT NULL`), enforced when assigning roles.

---

## 4. Caching & Real-Time Invalidation

1. **Cache key:** `(tenantId, userId, rolesRevision)` where `rolesRevision` is `COALESCE(MAX(r.revision), 0)` (or sum of revisions) across the user's `user_roles`, returned by `load_session(userId)` on every request.
2. **Invalidation:** Any mutation to `role_permissions` or `field_permissions` fires `bump_role_revision()`, incrementing `roles.revision` in the same transaction and emitting `pg_notify('dynamic_crm_events', { type: 'rbac.invalidated', tenantId, roleId })`.
3. Every API replica drops cached entries referencing that `tenantId`/`roleId` immediately on notification; any replica that missed the notify misses the cache automatically because `load_session` returns the new `rolesRevision`.
4. Socket.io gateway re-evaluates `load_session` and drops unauthorized rooms on `rbac.invalidated`.

---

## 5. Enforcement Rules (Anti-Leak & Anti-Escalation)

### 5.1 Repository `scopePredicate(ctx, entity, alias, action)`
- Returns SQL predicate + bound params appended to **every** `SELECT`, `UPDATE`, and `DELETE` (including single-record `GET /:id` so ID guessing returns `404` rather than leaking existence).
- For `linked_customer` writes (e.g., ticket create), forces `customer_id = ctx.customerId` regardless of request body.

### 5.2 Single Field Filter Across All 9 Output Channels
Every output channel MUST pass serialized objects through `filterFields(ctx, entity, row)`:
1. REST single-record responses (`GET /:id`, `POST`, `PATCH`)
2. REST list & generic `/records/:entity` responses
3. Saved view & report builder results
4. CSV and JSON exports (`export_jobs`)
5. Global search results (`GET /search`)
6. Outbound webhook payloads (`webhook_deliveries`)
7. Realtime Socket.io payloads (`dynamic_crm_events` — plus custom attributes omitted entirely)
8. Generated PDFs (quotes, orders, invoices)
9. Outbound email templates & notification bodies

### 5.3 Write Protection
- Submitting a key in `POST` or `PATCH` whose effective field access is `hidden` or `read` MUST be rejected with `422 VALIDATION_ERROR` (path `<fieldKey>` or `customAttributes.<key>`), never silently accepted.

### 5.4 Anti-Privilege Escalation (`FR-RBAC-04`)
1. Actor editing a role (`PUT /roles/:id/permissions` or `field-permissions`) MUST hold every granted `(permissionKey, scope)` at a scope `>=` the target grant, and field access `>=` the target field access. Violation → `403 FORBIDDEN` (`PRIVILEGE_ESCALATION`).
2. Actor assigning roles (`PATCH /users/:id`) MUST hold permissions/scopes `>=` every role being assigned or removed.
3. No non-Owner can edit, clone-into-owner, or delete an `is_system` / `is_owner` role's owner flag.

### 5.5 Last-Owner Protection
- DB trigger `user_roles_last_owner_guard` + service check blocks removing `Owner` role from, disabling, or deleting the last active `Owner` user in a tenant (`409 CONFLICT` / `LAST_OWNER_PROTECTED`).

---

## 6. Mandatory RBAC Test Matrix

| Test Name | Assertion |
| --- | --- |
| `rbac.privilege_escalation_grant` | Admin without `billing.manage` cannot grant `billing.manage` or widen `own` → `all` (`403`). |
| `rbac.privilege_escalation_assign` | Manager cannot assign `Owner` role to self or another user (`403`). |
| `rbac.last_owner_protection` | Removing/disabling the sole active Owner fails (`409`) and leaves role intact. |
| `rbac.scope_id_guessing` | User with `own` or `linked_customer` requesting another user's/customer's record ID receives `404`. |
| `rbac.field_filter_all_channels` | A `hidden` field is absent from all 9 channels (REST, list, export, search, report, webhook, realtime, PDF, email). |
| `rbac.field_write_readonly` | PATCH modifying a `read`-only core or custom field fails `422` and leaves DB unchanged. |
| `rbac.multirole_union` | User with Role A (`tickets.read: own`, `cost: hidden`) + Role B (`tickets.read: team`, `cost: read`) receives `team` scope and `read` on `cost`. |
| `rbac.cache_invalidation` | Removing a permission from Role X bumps `roles.revision` and next HTTP request + Socket event fails `403` immediately. |
| `rbac.cross_tenant_isolation` | Tenant A cannot read, edit, or assign Tenant B's role ID (`404`, RLS enforced). |

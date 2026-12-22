export type RbacScope = "none" | "linked_customer" | "own" | "team" | "all";
export type FieldAccess = "hidden" | "read" | "write";

export const SCOPE_RANK: Readonly<Record<RbacScope, number>> = {
  none: 0,
  linked_customer: 1,
  own: 2,
  team: 3,
  all: 4,
};

export const ACCESS_RANK: Readonly<Record<FieldAccess, number>> = {
  hidden: 0,
  read: 1,
  write: 2,
};

export interface PermissionCatalogEntry {
  readonly key: PermissionKey;
  readonly resource: string;
  readonly action: string;
  readonly dangerous: boolean;
  readonly allowedScopes: readonly RbacScope[];
}

const ALL_SCOPES: readonly RbacScope[] = ["none", "linked_customer", "own", "team", "all"];
const INTERNAL_SCOPES: readonly RbacScope[] = ["none", "own", "team", "all"];
const TENANT_OR_NONE: readonly RbacScope[] = ["none", "all"];

export const PERMISSION_CATALOG = [
  // CRM
  { key: "customers.read", resource: "customers", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "customers.create", resource: "customers", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "customers.update", resource: "customers", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "customers.delete", resource: "customers", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },
  { key: "customers.export", resource: "customers", action: "export", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "contacts.read", resource: "contacts", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "contacts.create", resource: "contacts", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "contacts.update", resource: "contacts", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "contacts.delete", resource: "contacts", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "leads.read", resource: "leads", action: "read", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "leads.create", resource: "leads", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "leads.update", resource: "leads", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "leads.convert", resource: "leads", action: "convert", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "leads.delete", resource: "leads", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },
  { key: "leads.export", resource: "leads", action: "export", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "opportunities.read", resource: "opportunities", action: "read", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "opportunities.create", resource: "opportunities", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "opportunities.update", resource: "opportunities", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "opportunities.delete", resource: "opportunities", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "activities.read", resource: "activities", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "activities.create", resource: "activities", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "activities.update", resource: "activities", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "activities.delete", resource: "activities", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  // Generic records
  { key: "records.read", resource: "records", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "records.create", resource: "records", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "records.update", resource: "records", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "records.delete", resource: "records", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },
  { key: "records.export", resource: "records", action: "export", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  // Orders & Billing
  { key: "products.read", resource: "products", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "products.create", resource: "products", action: "create", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "products.update", resource: "products", action: "update", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "products.delete", resource: "products", action: "delete", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "quotes.read", resource: "quotes", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "quotes.create", resource: "quotes", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "quotes.update", resource: "quotes", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "quotes.approve", resource: "quotes", action: "approve", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "quotes.delete", resource: "quotes", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "orders.read", resource: "orders", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "orders.create", resource: "orders", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "orders.update", resource: "orders", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "orders.approve", resource: "orders", action: "approve", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "orders.delete", resource: "orders", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "invoices.read", resource: "invoices", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "invoices.create", resource: "invoices", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "invoices.issue", resource: "invoices", action: "issue", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "invoices.record_payment", resource: "invoices", action: "record_payment", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "invoices.void", resource: "invoices", action: "void", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  // Inventory
  { key: "inventory.read", resource: "inventory", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "inventory.adjust", resource: "inventory", action: "adjust", dangerous: true, allowedScopes: TENANT_OR_NONE },
  { key: "inventory.transfer", resource: "inventory", action: "transfer", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "inventory.receive", resource: "inventory", action: "receive", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "inventory.reserve", resource: "inventory", action: "reserve", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "inventory.count", resource: "inventory", action: "count", dangerous: false, allowedScopes: TENANT_OR_NONE },

  { key: "purchase_orders.read", resource: "purchase_orders", action: "read", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "purchase_orders.create", resource: "purchase_orders", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "purchase_orders.update", resource: "purchase_orders", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "purchase_orders.approve", resource: "purchase_orders", action: "approve", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "purchase_orders.delete", resource: "purchase_orders", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  // Service Desk
  { key: "tickets.read", resource: "tickets", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "tickets.create", resource: "tickets", action: "create", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "tickets.update", resource: "tickets", action: "update", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "tickets.comment_internal", resource: "tickets", action: "comment_internal", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "tickets.delete", resource: "tickets", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "sla.read", resource: "sla", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "sla.manage", resource: "sla", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  // Monitoring
  { key: "nodes.read", resource: "nodes", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "nodes.create", resource: "nodes", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "nodes.update", resource: "nodes", action: "update", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "nodes.delete", resource: "nodes", action: "delete", dangerous: true, allowedScopes: INTERNAL_SCOPES },

  { key: "ingest_credentials.read", resource: "ingest_credentials", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "ingest_credentials.create", resource: "ingest_credentials", action: "create", dangerous: true, allowedScopes: TENANT_OR_NONE },
  { key: "ingest_credentials.revoke", resource: "ingest_credentials", action: "revoke", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "alert_rules.read", resource: "alert_rules", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "alert_rules.manage", resource: "alert_rules", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "incidents.read", resource: "incidents", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "incidents.acknowledge", resource: "incidents", action: "acknowledge", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "incidents.resolve", resource: "incidents", action: "resolve", dangerous: false, allowedScopes: INTERNAL_SCOPES },

  // Configuration, Automation, Reporting, Admin
  { key: "custom_fields.read", resource: "custom_fields", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "custom_fields.manage", resource: "custom_fields", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "workflows.read", resource: "workflows", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "workflows.manage", resource: "workflows", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "webhooks.read", resource: "webhooks", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "webhooks.manage", resource: "webhooks", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "reports.read", resource: "reports", action: "read", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "reports.create", resource: "reports", action: "create", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "reports.export", resource: "reports", action: "export", dangerous: true, allowedScopes: INTERNAL_SCOPES },
  { key: "reports.schedule", resource: "reports", action: "schedule", dangerous: false, allowedScopes: INTERNAL_SCOPES },

  { key: "dashboards.read", resource: "dashboards", action: "read", dangerous: false, allowedScopes: ALL_SCOPES },
  { key: "dashboards.edit_personal", resource: "dashboards", action: "edit_personal", dangerous: false, allowedScopes: INTERNAL_SCOPES },
  { key: "dashboards.edit_role", resource: "dashboards", action: "edit_role", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "users.read", resource: "users", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "users.invite", resource: "users", action: "invite", dangerous: true, allowedScopes: TENANT_OR_NONE },
  { key: "users.update", resource: "users", action: "update", dangerous: true, allowedScopes: TENANT_OR_NONE },
  { key: "users.disable", resource: "users", action: "disable", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "roles.read", resource: "roles", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "roles.manage", resource: "roles", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "billing.read", resource: "billing", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "billing.manage", resource: "billing", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "support_access.manage", resource: "support_access", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },
  { key: "audit_logs.read", resource: "audit_logs", action: "read", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "api_keys.read", resource: "api_keys", action: "read", dangerous: false, allowedScopes: TENANT_OR_NONE },
  { key: "api_keys.manage", resource: "api_keys", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },

  { key: "tenant_export.manage", resource: "tenant_export", action: "manage", dangerous: true, allowedScopes: TENANT_OR_NONE },
] as const;

export type PermissionKey =
  | "customers.read" | "customers.create" | "customers.update" | "customers.delete" | "customers.export"
  | "contacts.read" | "contacts.create" | "contacts.update" | "contacts.delete"
  | "leads.read" | "leads.create" | "leads.update" | "leads.convert" | "leads.delete" | "leads.export"
  | "opportunities.read" | "opportunities.create" | "opportunities.update" | "opportunities.delete"
  | "activities.read" | "activities.create" | "activities.update" | "activities.delete"
  | "records.read" | "records.create" | "records.update" | "records.delete" | "records.export"
  | "products.read" | "products.create" | "products.update" | "products.delete"
  | "quotes.read" | "quotes.create" | "quotes.update" | "quotes.approve" | "quotes.delete"
  | "orders.read" | "orders.create" | "orders.update" | "orders.approve" | "orders.delete"
  | "invoices.read" | "invoices.create" | "invoices.issue" | "invoices.record_payment" | "invoices.void"
  | "inventory.read" | "inventory.adjust" | "inventory.transfer" | "inventory.receive" | "inventory.reserve" | "inventory.count"
  | "purchase_orders.read" | "purchase_orders.create" | "purchase_orders.update" | "purchase_orders.approve" | "purchase_orders.delete"
  | "tickets.read" | "tickets.create" | "tickets.update" | "tickets.comment_internal" | "tickets.delete"
  | "sla.read" | "sla.manage"
  | "nodes.read" | "nodes.create" | "nodes.update" | "nodes.delete"
  | "ingest_credentials.read" | "ingest_credentials.create" | "ingest_credentials.revoke"
  | "alert_rules.read" | "alert_rules.manage"
  | "incidents.read" | "incidents.acknowledge" | "incidents.resolve"
  | "custom_fields.read" | "custom_fields.manage"
  | "workflows.read" | "workflows.manage"
  | "webhooks.read" | "webhooks.manage"
  | "reports.read" | "reports.create" | "reports.export" | "reports.schedule"
  | "dashboards.read" | "dashboards.edit_personal" | "dashboards.edit_role"
  | "users.read" | "users.invite" | "users.update" | "users.disable"
  | "roles.read" | "roles.manage"
  | "billing.read" | "billing.manage"
  | "support_access.manage"
  | "audit_logs.read"
  | "api_keys.read" | "api_keys.manage"
  | "tenant_export.manage";

export const PERMISSION_KEY_SET: ReadonlySet<string> = new Set(
  PERMISSION_CATALOG.map((p) => p.key),
);

export interface RoleGrantInput {
  permissionKey: string;
  scope: RbacScope;
  requireRecentMfa: boolean;
}

export interface FieldPermissionInput {
  entityKey: string;
  fieldKey: string;
  access: FieldAccess;
}

export interface RoleInput {
  isOwner: boolean;
  grants: readonly RoleGrantInput[];
  fields: readonly FieldPermissionInput[];
}

export interface EffectivePermissions {
  isOwner: boolean;
  scopes: ReadonlyMap<string, RbacScope>;
  mfaFlags: ReadonlyMap<string, boolean>;
  fields: ReadonlyMap<string, ReadonlyMap<string, FieldAccess>>;
}

/**
 * Computes effective permissions for a user across their assigned roles using
 * the union policy (most permissive scope and field access wins).
 */
export function computeEffectivePermissions(roles: readonly RoleInput[]): EffectivePermissions {
  if (roles.some((role) => role.isOwner)) {
    const scopes = new Map<string, RbacScope>();
    const mfaFlags = new Map<string, boolean>();
    for (const entry of PERMISSION_CATALOG) {
      scopes.set(entry.key, "all");
    }
    return { isOwner: true, scopes, mfaFlags, fields: new Map() };
  }

  const scopes = new Map<string, RbacScope>();
  const mfaFlags = new Map<string, boolean>();
  const fields = new Map<string, Map<string, FieldAccess>>();

  for (const role of roles) {
    for (const grant of role.grants) {
      const prev = scopes.get(grant.permissionKey);
      if (prev === undefined || SCOPE_RANK[grant.scope] > SCOPE_RANK[prev]) {
        scopes.set(grant.permissionKey, grant.scope);
      }
      if (grant.requireRecentMfa && grant.scope !== "none") {
        mfaFlags.set(grant.permissionKey, true);
      }
    }

    for (const field of role.fields) {
      let entityMap = fields.get(field.entityKey);
      if (!entityMap) {
        entityMap = new Map<string, FieldAccess>();
        fields.set(field.entityKey, entityMap);
      }
      const prevAccess = entityMap.get(field.fieldKey);
      if (prevAccess === undefined || ACCESS_RANK[field.access] > ACCESS_RANK[prevAccess]) {
        entityMap.set(field.fieldKey, field.access);
      }
    }
  }

  return { isOwner: false, scopes, mfaFlags, fields };
}

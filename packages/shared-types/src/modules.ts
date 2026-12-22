export type ModuleKey =
  | "core"
  | "crm"
  | "orders_billing"
  | "inventory"
  | "service_desk"
  | "monitoring"
  | "automation_reporting";

export const ALL_MODULE_KEYS: readonly ModuleKey[] = [
  "core",
  "crm",
  "orders_billing",
  "inventory",
  "service_desk",
  "monitoring",
  "automation_reporting",
] as const;

export const OPTIONAL_MODULE_KEYS: readonly Exclude<ModuleKey, "core">[] = [
  "crm",
  "orders_billing",
  "inventory",
  "service_desk",
  "monitoring",
  "automation_reporting",
] as const;

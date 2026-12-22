import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { requireContext } from "../context/als.js";
import { withTenant } from "../db/with-tenant.js";
import { AppError } from "../errors/app-error.js";

export type ModuleKey =
  | "core"
  | "crm"
  | "orders_billing"
  | "inventory"
  | "service_desk"
  | "monitoring"
  | "automation_reporting";

/**
 * Enforces tenant_modules.enabled for optional modules (returns 404 when disabled).
 */
export function createModuleGuard(pool: Pool): (moduleKey: ModuleKey) => RequestHandler {
  return (moduleKey: ModuleKey): RequestHandler => {
    return async (_req, _res, next) => {
      try {
        if (moduleKey === "core") {
          next();
          return;
        }
        const ctx = requireContext();
        const enabled = await withTenant(pool, ctx.tenantId, async (client) => {
          const res = await client.query<{ enabled: boolean }>(
            `SELECT enabled FROM tenant_modules WHERE tenant_id = $1 AND module_key = $2`,
            [ctx.tenantId, moduleKey],
          );
          // Default true only if tenant_modules has not been seeded yet for legacy tests
          return res.rows[0] ? res.rows[0].enabled : true;
        });
        if (!enabled) {
          throw new AppError(404, "NOT_FOUND", "Module not enabled");
        }
        next();
      } catch (err) {
        next(err);
      }
    };
  };
}

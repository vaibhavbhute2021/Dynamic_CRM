import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { authorize } from "../../middleware/authorize.js";
import { filterFields } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";

export function createSearchRouter(deps: { pool: Pool; authenticate: RequestHandler }): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/search", authorize("customers.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const q = z.string().trim().min(1).max(120).parse(req.query["q"]);
      const pattern = `%${q}%`;

      const results = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const custScope = scopePredicate(ctx, "crm_customer", "c", "customers.read", 3);
        const custRes = await client.query<{
          id: string;
          name: string;
          status_key: string;
          notes: string | null;
          custom_attributes: Record<string, unknown>;
        }>(
          `SELECT c.id, c.name, c.status_key, c.notes, c.custom_attributes
           FROM crm_customers AS c
           WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
             AND (c.name ILIKE $2 OR COALESCE(c.billing_email::text, '') ILIKE $2)
             AND ${custScope.sql}
           LIMIT 20`,
          [ctx.tenantId, pattern, ...custScope.params],
        );

        return custRes.rows.map((r) => ({
          entityType: "crm_customer",
          row: filterFields(ctx, "crm_customer", {
            id: r.id,
            name: r.name,
            statusKey: r.status_key,
            notes: r.notes,
            customAttributes: r.custom_attributes,
          }),
        }));
      });

      res.status(200).json({ data: results });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

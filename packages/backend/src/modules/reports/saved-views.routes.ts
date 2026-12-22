import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { authorize } from "../../middleware/authorize.js";
import { filterClauseSchema } from "../dynamic-engine/filter-builder.js";
import { getFieldAccess } from "../rbac/field-filter.js";

const createViewSchema = z
  .object({
    entityKey: z.string().min(1).max(80),
    name: z.string().min(1).max(80),
    visibility: z.enum(["personal", "tenant"]),
    filters: z.array(filterClauseSchema).max(20).default([]),
    columns: z.array(z.string().min(1).max(120)).min(1).max(30),
  })
  .strict();

export function createSavedViewsRouter(deps: { pool: Pool; authenticate: RequestHandler }): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/saved-views", authorize("records.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entityKey = z.string().min(1).max(80).parse(req.query["entityKey"]);
      const data = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const { rows } = await client.query<{
          id: string;
          entity_key: string;
          name: string;
          visibility: string;
          filters: unknown;
          columns: string[];
        }>(
          `SELECT id, entity_key, name, visibility, filters, columns
           FROM saved_views
           WHERE tenant_id = $1 AND entity_key = $2
             AND (visibility = 'tenant' OR owner_user_id = $3)
           ORDER BY name ASC`,
          [ctx.tenantId, entityKey, ctx.userId],
        );
        return rows.map((r) => ({
          id: r.id,
          entityKey: r.entity_key,
          name: r.name,
          visibility: r.visibility,
          filters: r.filters,
          columns: (r.columns ?? []).filter(
            (col) => getFieldAccess(ctx, entityKey, col) !== "hidden",
          ),
        }));
      });
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.post("/saved-views", authorize("records.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createViewSchema.parse(req.body);
      const created = await withTenant(deps.pool, ctx.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO saved_views (tenant_id, entity_key, owner_user_id, name, visibility, filters, columns)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
           RETURNING id`,
          [
            ctx.tenantId,
            body.entityKey,
            ctx.userId,
            body.name,
            body.visibility,
            JSON.stringify(body.filters),
            JSON.stringify(body.columns),
          ],
        );
        return { id: rows[0]!.id, ...body };
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { authorize } from "../../middleware/authorize.js";
import { listAuditLogs } from "./audit.repository.js";

const querySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().datetime().optional(),
    entityType: z.string().min(1).max(80).optional(),
  })
  .strict();

export function createAuditRouter(deps: { pool: Pool; authenticate: RequestHandler }): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/audit-logs", authorize("audit_logs.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const q = querySchema.parse(req.query);
      const result = await withTenant(deps.pool, ctx.tenantId, (client) =>
        listAuditLogs(client, ctx.tenantId, {
          limit: q.limit,
          cursor: q.cursor,
          entityType: q.entityType,
        }),
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

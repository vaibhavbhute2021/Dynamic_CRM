import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { DashboardService } from "./dashboard.service.js";

const layoutSchema = z
  .object({
    name: z.string().min(1).max(120),
    widgets: z.array(z.record(z.unknown())).max(8),
  })
  .strict();

export function createDashboardRouter(deps: {
  authenticate: RequestHandler;
  service: DashboardService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/dashboard", authorize("dashboards.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json(await deps.service.getDashboard(ctx));
    } catch (err) {
      next(err);
    }
  });

  router.put("/dashboard/layout", authorize("dashboards.edit_personal"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = layoutSchema.parse(req.body);
      res.status(200).json(await deps.service.putLayout(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

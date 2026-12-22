import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { ReportsService } from "./reports.service.js";

const createSchema = z
  .object({
    name: z.string().min(1).max(120),
    entityKey: z.string().min(1).max(80),
    visibility: z.enum(["personal", "tenant"]),
    spec: z
      .object({
        columns: z.array(z.string()).max(30).optional(),
        groupBy: z.array(z.string()).max(3).optional(),
        aggregates: z
          .array(
            z
              .object({
                field: z.string(),
                fn: z.enum(["count", "sum", "avg", "min", "max"]),
              })
              .strict(),
          )
          .max(8)
          .optional(),
        chartType: z.enum(["table", "bar", "line"]).optional(),
      })
      .strict(),
  })
  .strict();

const scheduleSchema = z
  .object({
    cronExpr: z.string().min(1).max(80),
    recipientEmails: z.array(z.string().email()).min(1).max(20),
    format: z.enum(["csv", "pdf"]),
  })
  .strict();

export function createReportsRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard?: RequestHandler;
  service: ReportsService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  if (deps.moduleGuard) {
    router.use(["/reports"], deps.moduleGuard);
  }

  router.get("/reports", authorize("reports.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json({ data: await deps.service.list(ctx) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/reports", authorize("reports.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createSchema.parse(req.body);
      res.status(201).json(await deps.service.create(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/reports/:id", authorize("reports.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      res.status(200).json(await deps.service.get(ctx, id));
    } catch (err) {
      next(err);
    }
  });

  router.post("/reports/:id/run", authorize("reports.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      res.status(200).json(await deps.service.run(ctx, id));
    } catch (err) {
      next(err);
    }
  });

  router.post("/reports/:id/schedule", authorize("reports.schedule"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = scheduleSchema.parse(req.body);
      res.status(201).json(await deps.service.schedule(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

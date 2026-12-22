import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { authorize } from "../../middleware/authorize.js";
import type { WorkflowService } from "./workflow.service.js";

const createRuleSchema = z
  .object({
    name: z.string().min(1).max(160),
    triggerEvent: z.string().min(1).max(80),
    condition: z.record(z.string(), z.unknown()).optional(),
    actions: z
      .array(
        z
          .object({
            type: z.enum(["set_priority", "require_approval", "emit_event"]),
            value: z.string().optional(),
            approverUserId: z.string().uuid().optional(),
          })
          .strict(),
      )
      .min(1),
    active: z.boolean().optional(),
  })
  .strict();

const decideApprovalSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    note: z.string().max(500).optional(),
  })
  .strict();

export function createWorkflowRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard?: RequestHandler;
  service: WorkflowService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  if (deps.moduleGuard) {
    router.use(["/workflows", "/approvals"], deps.moduleGuard);
  }

  router.get("/workflows", authorize("workflows.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listRules() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/workflows", authorize("workflows.manage"), async (req, res, next) => {
    try {
      const body = createRuleSchema.parse(req.body);
      res.status(201).json(await deps.service.createRule(body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/workflows/runs", authorize("workflows.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listRuns() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/workflows/:id", authorize("workflows.read"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.getRule(id));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/workflows/:id", authorize("workflows.manage"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const body = createRuleSchema.partial().strict().parse(req.body);
      res.json(await deps.service.updateRule(id, body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/approvals/:id/decide", authorize("workflows.manage"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const body = decideApprovalSchema.parse(req.body);
      res.json(await deps.service.decideApproval(id, body.decision, body.note));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { authorize } from "../../middleware/authorize.js";
import type { ServiceDeskService } from "./service-desk.service.js";

const createSlaSchema = z
  .object({
    name: z.string().min(1).max(160),
    customerId: z.string().uuid().optional(),
    clockMode: z.enum(["24x7", "business_hours"]),
    timezone: z.string().min(1).max(64),
    businessHours: z.record(
      z.string(),
      z.array(z.tuple([z.string(), z.string()])),
    ),
    holidays: z.array(z.string()).optional(),
    targets: z.record(
      z.string(),
      z.object({ response_minutes: z.number().int().positive(), resolution_minutes: z.number().int().positive() }),
    ),
    isDefault: z.boolean().optional(),
  })
  .strict();

const createTicketSchema = z
  .object({
    customerId: z.string().uuid(),
    title: z.string().min(1).max(200),
    description: z.string().max(10000).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    slaContractId: z.string().uuid().optional(),
  })
  .strict();

const updateStatusSchema = z
  .object({
    statusKey: z.string().min(1).max(40),
  })
  .strict();

const addCommentSchema = z
  .object({
    body: z.string().min(1).max(20000),
    visibility: z.enum(["public", "internal"]),
  })
  .strict();

export function createServiceDeskRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard?: RequestHandler;
  service: ServiceDeskService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  if (deps.moduleGuard) {
    router.use(["/sla-contracts", "/tickets"], deps.moduleGuard);
  }

  router.get("/sla-contracts", authorize("tickets.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listSlaContracts() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/sla-contracts", authorize("tickets.update"), async (req, res, next) => {
    try {
      const body = createSlaSchema.parse(req.body);
      res.status(201).json(await deps.service.createSlaContract(body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/tickets", authorize("tickets.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listTickets() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/tickets", authorize("tickets.create"), async (req, res, next) => {
    try {
      const body = createTicketSchema.parse(req.body);
      res.status(201).json(await deps.service.createTicket(body));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/tickets/:id", authorize("tickets.update"), async (req, res, next) => {
    try {
      const body = z
        .object({
          statusKey: z.string().min(1).max(40),
        })
        .strict()
        .parse(req.body);
      res.json(await deps.service.updateTicketStatus(String(req.params.id), body.statusKey));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/tickets/:id/status", authorize("tickets.update"), async (req, res, next) => {
    try {
      const body = updateStatusSchema.parse(req.body);
      res.json(await deps.service.updateTicketStatus(String(req.params.id), body.statusKey));
    } catch (err) {
      next(err);
    }
  });

  router.post("/tickets/:id/comments", authorize("tickets.update"), async (req, res, next) => {
    try {
      const body = addCommentSchema.parse(req.body);
      res.status(201).json(await deps.service.addComment(String(req.params.id), body.body, body.visibility));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

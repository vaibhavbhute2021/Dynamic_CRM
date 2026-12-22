import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { authorize } from "../../middleware/authorize.js";
import type { WebhookService } from "./webhook.service.js";

const createEndpointSchema = z
  .object({
    name: z.string().min(1).max(160),
    url: z.string().url(),
    events: z.array(z.string().min(1)).min(1),
  })
  .strict();

export function createWebhookRouter(deps: {
  authenticate: RequestHandler;
  service: WebhookService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/webhooks", authorize("webhooks.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listEndpoints() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/webhooks", authorize("webhooks.manage"), async (req, res, next) => {
    try {
      const body = createEndpointSchema.parse(req.body);
      res.status(201).json(await deps.service.createEndpoint(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/webhooks/deliveries/:id/replay", authorize("webhooks.manage"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.replayDelivery(id));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

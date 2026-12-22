import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { authorize } from "../../middleware/authorize.js";
import type { ApiKeysService } from "./api-keys.service.js";

const createApiKeySchema = z
  .object({
    name: z.string().min(1).max(120),
    scopes: z.array(z.string().min(1)).min(1),
  })
  .strict();

const notifPrefSchema = z
  .object({
    eventType: z.string().min(1).max(80),
    emailEnabled: z.boolean(),
    inAppEnabled: z.boolean(),
  })
  .strict();

export function createApiKeysRouter(deps: {
  authenticate: RequestHandler;
  service: ApiKeysService;
}): Router {
  const router = Router();

  router.get("/openapi.json", (_req, res) => {
    res.json({
      openapi: "3.1.0",
      info: {
        title: "Dynamic CRM API",
        version: "1.1.0",
      },
      paths: {
        "/api/v1/customers": { get: { summary: "List customers" }, post: { summary: "Create customer" } },
        "/api/v1/tickets": { get: { summary: "List tickets" }, post: { summary: "Create ticket" } },
        "/api/v1/products": { get: { summary: "List products" }, post: { summary: "Create product" } },
        "/api/v1/workflows": { get: { summary: "List workflow rules" }, post: { summary: "Create workflow rule" } },
        "/api/v1/webhooks": { get: { summary: "List webhook endpoints" }, post: { summary: "Create webhook endpoint" } },
      },
    });
  });

  router.use(deps.authenticate);

  router.get("/api-keys", authorize("api_keys.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listApiKeys() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/api-keys", authorize("api_keys.manage"), async (req, res, next) => {
    try {
      const body = createApiKeySchema.parse(req.body);
      res.status(201).json(await deps.service.createApiKey(body.name, body.scopes));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/api-keys/:id", authorize("api_keys.manage"), async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.revokeApiKey(id));
    } catch (err) {
      next(err);
    }
  });

  router.get("/notifications/preferences", async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listNotificationPreferences() });
    } catch (err) {
      next(err);
    }
  });

  router.put("/notifications/preferences", async (req, res, next) => {
    try {
      const body = notifPrefSchema.parse(req.body);
      res.json(await deps.service.upsertNotificationPreference(body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

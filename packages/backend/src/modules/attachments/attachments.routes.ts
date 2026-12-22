import { Router, type RequestHandler } from "express";
import express from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { AttachmentsService } from "./attachments.service.js";

const presignSchema = z
  .object({
    entityType: z.string().min(1).max(80),
    entityId: z.string().uuid(),
    customerId: z.string().uuid().nullable().optional(),
    fileName: z.string().min(1).max(200),
    mimeType: z.string().min(1).max(120),
    sizeBytes: z.number().int().positive().max(26_214_400),
  })
  .strict();

export function createAttachmentsRouter(deps: {
  authenticate: RequestHandler;
  service: AttachmentsService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.post("/attachments/presign", authorize("customers.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = presignSchema.parse(req.body);
      res.status(201).json(await deps.service.presign(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  router.put(
    "/attachments/:id/content",
    authorize("customers.update"),
    express.raw({ type: "*/*", limit: "26mb" }),
    async (req, res, next) => {
      try {
        const ctx = requireContext();
        const id = z.string().uuid().parse(req.params["id"]);
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
        res.status(200).json(await deps.service.storeContent(ctx, id, body, req.header("content-type") ?? ""));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/attachments/:id/download", authorize("customers.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const file = await deps.service.download(ctx, id);
      res.setHeader("content-type", file.mimeType);
      res.setHeader("content-disposition", `attachment; filename="${file.fileName.replace(/"/g, "")}"`);
      res.status(200).send(file.body);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { DynamicEngineService } from "./dynamic-engine.service.js";
import { filterClauseSchema } from "./filter-builder.js";

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

const createFieldSchema = z
  .object({
    targetEntity: z.enum([
      "crm_customer",
      "crm_contact",
      "crm_opportunity",
      "crm_order",
      "crm_order_line",
      "crm_ticket",
      "monitored_node",
      "custom_record",
    ]),
    customEntityId: z.string().uuid().nullable().optional(),
    key: z.string().regex(KEY_RE),
    label: z.string().min(1).max(120),
    dataType: z.enum(["text", "number", "boolean", "enum", "date", "currency", "lookup", "formula", "rollup"]),
    required: z.boolean().optional(),
    isFilterable: z.boolean().optional(),
    exposedToClient: z.boolean().optional(),
    helpText: z.string().max(400).nullable().optional(),
    enumOptions: z
      .array(
        z
          .object({
            value: z.string().min(1).max(80),
            label: z.string().min(1).max(120),
            retired: z.boolean().optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    validation: z
      .object({
        minLength: z.number().int().min(0).optional(),
        maxLength: z.number().int().min(1).max(2000).optional(),
        min: z.number().finite().optional(),
        max: z.number().finite().optional(),
        pattern: z.string().max(200).optional(),
        precision: z.number().int().min(0).max(4).optional(),
        currencyCode: z.string().length(3).optional(),
      })
      .strict()
      .optional(),
    layout: z
      .object({
        section: z.string().min(1).max(60),
        width: z.enum(["half", "full"]),
      })
      .strict()
      .optional(),
    sortOrder: z.number().int().optional(),
    formulaExpression: z.string().max(1000).optional(),
  })
  .strict();

const createEntitySchema = z
  .object({
    key: z.string().regex(KEY_RE),
    label: z.string().min(1).max(80),
    pluralLabel: z.string().min(1).max(80),
    description: z.string().max(400).nullable().optional(),
  })
  .strict();

const queryRecordsSchema = z
  .object({
    filters: z.array(filterClauseSchema).max(20).default([]),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().datetime().optional(),
  })
  .strict();

const createRecordSchema = z
  .object({
    title: z.string().min(1).max(200),
    customerId: z.string().uuid().nullable().optional(),
    customAttributes: z.record(z.unknown()).optional(),
  })
  .strict();

const updateRecordSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    customerId: z.string().uuid().nullable().optional(),
    customAttributes: z.record(z.unknown()).optional(),
  })
  .strict();

export function createDynamicEngineRouter(deps: {
  authenticate: RequestHandler;
  service: DynamicEngineService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/custom-fields", authorize("custom_fields.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const targetEntity = typeof req.query["targetEntity"] === "string" ? req.query["targetEntity"] : undefined;
      const customEntityId =
        typeof req.query["customEntityId"] === "string" ? req.query["customEntityId"] : undefined;
      const data = await deps.service.listFields(ctx, { targetEntity, customEntityId });
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.post("/custom-fields", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createFieldSchema.parse(req.body);
      const created = await deps.service.createField(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/custom-fields/:id", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = z.record(z.unknown()).parse(req.body);
      const updated = await deps.service.updateField(ctx, id, body);
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post("/custom-fields/:id/archive", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const archived = await deps.service.archiveField(ctx, id);
      res.status(200).json(archived);
    } catch (err) {
      next(err);
    }
  });

  router.get("/custom-entities", authorize("custom_fields.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      const data = await deps.service.listEntities(ctx);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.post("/custom-entities", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createEntitySchema.parse(req.body);
      const created = await deps.service.createEntity(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/custom-entities/:id", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = z
        .object({
          label: z.string().min(1).max(80).optional(),
          pluralLabel: z.string().min(1).max(80).optional(),
          description: z.string().max(400).nullable().optional(),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.service.updateEntity(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  // Generic /records/:entity endpoints (FR-DYN-04)
  router.get("/records/:entity", authorize("records.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query["limit"]);
      const cursor = typeof req.query["cursor"] === "string" ? req.query["cursor"] : undefined;
      const result = await deps.service.queryCustomRecords(ctx, entity, { filters: [], limit, cursor });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/records/:entity/query", authorize("records.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const body = queryRecordsSchema.parse(req.body);
      const result = await deps.service.queryCustomRecords(ctx, entity, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/records/:entity", authorize("records.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const body = createRecordSchema.parse(req.body);
      const created = await deps.service.createCustomRecord(ctx, entity, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/records/:entity/:id", authorize("records.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const id = z.string().uuid().parse(req.params["id"]);
      const body = updateRecordSchema.parse(req.body);
      const updated = await deps.service.updateCustomRecord(ctx, entity, id, body);
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/records/:entity/:id", authorize("records.delete"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const id = z.string().uuid().parse(req.params["id"]);
      res.status(200).json(await deps.service.deleteCustomRecord(ctx, entity, id));
    } catch (err) {
      next(err);
    }
  });

  router.post("/records/:entity/bulk", authorize("records.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(KEY_RE).parse(req.params["entity"]);
      const body = z
        .object({
          ids: z.array(z.string().uuid()).min(1).max(100),
          patch: updateRecordSchema,
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.service.bulkUpdateCustomRecords(ctx, entity, body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/status-lifecycles/:entity", authorize("custom_fields.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).parse(req.params["entity"]);
      res.status(200).json(await deps.service.getStatusLifecycle(ctx, entity));
    } catch (err) {
      next(err);
    }
  });

  router.put("/status-lifecycles/:entity", authorize("custom_fields.manage"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entity = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).parse(req.params["entity"]);
      const body = z
        .object({
          statuses: z.array(
            z
              .object({
                key: z.string().regex(KEY_RE),
                label: z.string().min(1).max(80),
                sortOrder: z.number().int(),
                category: z.enum(["open", "pending", "closed"]),
                isInitial: z.boolean(),
                isTerminal: z.boolean(),
                pausesSla: z.boolean().optional(),
              })
              .strict(),
          ),
          transitions: z.array(
            z
              .object({
                fromKey: z.string().regex(KEY_RE),
                toKey: z.string().regex(KEY_RE),
                clientAllowed: z.boolean().optional(),
              })
              .strict(),
          ),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.service.putStatusLifecycle(ctx, entity, body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import { createRateLimitMiddleware } from "../../middleware/rate-limit.js";
import { filterClauseSchema } from "../dynamic-engine/filter-builder.js";
import type { CrmService } from "./crm.service.js";

const createCustomerSchema = z
  .object({
    name: z.string().min(1).max(200),
    legalName: z.string().max(200).nullable().optional(),
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(3).max(48).nullable().optional(),
    statusKey: z.string().min(1).max(40).optional(),
    accountOwnerUserId: z.string().uuid().nullable().optional(),
    billingEmail: z.string().email().max(320).nullable().optional(),
    currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
    timezone: z.string().min(1).max(64).optional(),
    gstin: z.string().max(20).nullable().optional(),
    stateCode: z.string().length(2).nullable().optional(),
    notes: z.string().max(10000).nullable().optional(),
    customAttributes: z.record(z.unknown()).optional(),
  })
  .strict();

const createContactSchema = z
  .object({
    fullName: z.string().min(1).max(200),
    email: z.string().email().max(320).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
    jobTitle: z.string().max(120).nullable().optional(),
    isPrimary: z.boolean().optional(),
    customAttributes: z.record(z.unknown()).optional(),
  })
  .strict();

const createLeadSchema = z
  .object({
    fullName: z.string().min(1).max(200),
    companyName: z.string().max(200).nullable().optional(),
    email: z.string().email().max(320).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
    source: z.string().max(60).optional(),
    customAttributes: z.record(z.unknown()).optional(),
  })
  .strict();

const convertLeadSchema = z
  .object({
    createOpportunity: z.boolean().optional(),
    opportunityName: z.string().min(1).max(200).optional(),
    amountMinor: z.number().int().min(0).optional(),
  })
  .strict();

const webToLeadSchema = z
  .object({
    fullName: z.string().min(1).max(200),
    companyName: z.string().max(200).nullable().optional(),
    email: z.string().email().max(320).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
  })
  .strict();

const createActivitySchema = z
  .object({
    entityType: z.string().min(1).max(80),
    entityId: z.string().uuid(),
    customerId: z.string().uuid().nullable().optional(),
    kind: z.enum(["note", "task", "reminder", "call", "meeting"]),
    subject: z.string().min(1).max(200),
    body: z.string().max(10000).optional(),
    dueAt: z.string().datetime().nullable().optional(),
  })
  .strict();

export function createCrmRouter(deps: {
  authenticate: RequestHandler;
  crmService: CrmService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get("/customers", authorize("customers.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query["limit"]);
      const cursor = typeof req.query["cursor"] === "string" ? req.query["cursor"] : undefined;
      const result = await deps.crmService.listCustomers(ctx, { filters: [], limit, cursor });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/customers/query", authorize("customers.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = z
        .object({
          filters: z.array(filterClauseSchema).max(20).default([]),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          cursor: z.string().datetime().optional(),
        })
        .strict()
        .parse(req.body);
      const result = await deps.crmService.listCustomers(ctx, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/customers/:id", authorize("customers.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const data = await deps.crmService.getCustomer(ctx, id);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post("/customers", authorize("customers.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createCustomerSchema.parse(req.body);
      const created = await deps.crmService.createCustomer(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/customers/:id/contacts", authorize("contacts.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const customerId = z.string().uuid().parse(req.params["id"]);
      const body = createContactSchema.parse(req.body);
      const created = await deps.crmService.createContact(ctx, customerId, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/leads", authorize("leads.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createLeadSchema.parse(req.body);
      const created = await deps.crmService.createLead(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/leads/:id/convert", authorize("leads.convert"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = convertLeadSchema.parse(req.body);
      const result = await deps.crmService.convertLead(ctx, id, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/customers/:id", authorize("customers.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = createCustomerSchema.partial().strict().parse(req.body);
      res.status(200).json(await deps.crmService.updateCustomer(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/customers/:id", authorize("customers.delete"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      res.status(200).json(await deps.crmService.deleteCustomer(ctx, id));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/customers/:id/contacts/:contactId", authorize("contacts.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const customerId = z.string().uuid().parse(req.params["id"]);
      const contactId = z.string().uuid().parse(req.params["contactId"]);
      const body = createContactSchema.partial().strict().parse(req.body);
      res.status(200).json(await deps.crmService.updateContact(ctx, customerId, contactId, body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/customers/:id/contacts", authorize("contacts.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const customerId = z.string().uuid().parse(req.params["id"]);
      res.status(200).json({ data: await deps.crmService.listContacts(ctx, customerId) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/leads", authorize("leads.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json({ data: await deps.crmService.listLeads(ctx) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/opportunities", authorize("opportunities.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      res.status(200).json({ data: await deps.crmService.listOpportunities(ctx) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/opportunities", authorize("opportunities.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = z
        .object({
          customerId: z.string().uuid(),
          name: z.string().min(1).max(200),
          statusKey: z.string().min(1).max(40).optional(),
          amountMinor: z.number().int().min(0).nullable().optional(),
          currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
          customAttributes: z.record(z.unknown()).optional(),
        })
        .strict()
        .parse(req.body);
      res.status(201).json(await deps.crmService.createOpportunity(ctx, body));
    } catch (err) {
      next(err);
    }
  });

  router.patch("/opportunities/:id", authorize("opportunities.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = z
        .object({
          name: z.string().min(1).max(200).optional(),
          statusKey: z.string().min(1).max(40).optional(),
          amountMinor: z.number().int().min(0).nullable().optional(),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.crmService.updateOpportunity(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/activities", authorize("activities.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const entityType = typeof req.query["entityType"] === "string" ? req.query["entityType"] : undefined;
      const entityId = typeof req.query["entityId"] === "string" ? req.query["entityId"] : undefined;
      res.status(200).json({ data: await deps.crmService.listActivities(ctx, entityType, entityId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/activities", authorize("activities.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createActivitySchema.parse(req.body);
      const created = await deps.crmService.createActivity(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/activities/:id", authorize("activities.update"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = z
        .object({
          subject: z.string().min(1).max(200).optional(),
          body: z.string().max(10000).nullable().optional(),
          dueAt: z.string().datetime().nullable().optional(),
          completedAt: z.string().datetime().nullable().optional(),
        })
        .strict()
        .parse(req.body);
      res.status(200).json(await deps.crmService.updateActivity(ctx, id, body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createPublicCrmRouter(deps: { pool: Pool; crmService: CrmService }): Router {
  const router = Router();
  const webToLeadLimiter = createRateLimitMiddleware({
    pool: deps.pool,
    bucketPrefix: "web_to_lead",
    windowSeconds: 60,
    maxHits: 10,
  });

  router.post("/web-to-lead/:tenantSlug", webToLeadLimiter, async (req, res, next) => {
    try {
      const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(3).max(48).parse(req.params["tenantSlug"]);
      const body = webToLeadSchema.parse(req.body);
      const result = await deps.crmService.captureWebToLead(
        slug,
        body,
        req.ip ?? "127.0.0.1",
        String(res.locals["requestId"] ?? ""),
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

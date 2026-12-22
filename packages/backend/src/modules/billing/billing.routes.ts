import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { BillingService } from "./billing.service.js";

const signupSchema = z
  .object({
    companyName: z.string().min(1).max(200),
    slug: z
      .string()
      .min(3)
      .max(48)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    email: z.string().email(),
    fullName: z.string().min(1).max(160),
    password: z.string().min(12).max(128),
    template: z.enum(["it_services", "ops_helpdesk", "distribution_inventory"]),
    planKey: z.enum(["starter", "growth", "enterprise"]).optional(),
  })
  .strict();

const razorpayWebhookSchema = z
  .object({
    eventId: z.string().min(1),
    eventType: z.string().min(1),
    gatewaySubscriptionId: z.string().min(1),
    amountMinor: z.number().int().nonnegative().optional(),
  })
  .strict();

const stripeWebhookSchema = z
  .object({
    eventId: z.string().min(1),
    eventType: z.string().min(1),
    gatewaySubscriptionId: z.string().min(1),
    amountMinor: z.number().int().nonnegative().optional(),
  })
  .strict();

const supportGrantSchema = z
  .object({
    duration: z.enum(["1h", "4h", "24h"]),
    reason: z.string().min(3).max(500),
    allowWrite: z.boolean().optional(),
  })
  .strict();

const brandingSchema = z
  .object({
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    logoUrl: z.string().url().nullable().optional(),
    customDomain: z.string().max(120).nullable().optional(),
  })
  .strict();

export function createPublicBillingRouter(deps: { service: BillingService }): Router {
  const router = Router();

  router.post("/signup", async (req, res, next) => {
    try {
      const body = signupSchema.parse(req.body);
      res.status(201).json(await deps.service.publicSignup(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/webhooks/razorpay", async (req, res, next) => {
    try {
      const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody ?? JSON.stringify(req.body ?? {});
      const body = razorpayWebhookSchema.parse(req.body);
      res.json(
        await deps.service.handleRazorpayWebhook(
          rawBody,
          req.header("x-razorpay-signature"),
          body,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post("/webhooks/stripe", async (req, res, next) => {
    try {
      const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody ?? JSON.stringify(req.body ?? {});
      const body = stripeWebhookSchema.parse(req.body);
      res.json(
        await deps.service.handleStripeWebhook(rawBody, req.header("x-stripe-signature") ?? req.header("stripe-signature"), body),
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createTenantBillingRouter(deps: {
  authenticate: RequestHandler;
  service: BillingService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.post("/support-access-grants", async (req, res, next) => {
    try {
      const body = supportGrantSchema.parse(req.body);
      res.status(201).json(await deps.service.createSupportGrant(body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/support-access-grants", async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listSupportGrants() });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/support-access-grants/:id", async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      res.json(await deps.service.revokeSupportGrant(id));
    } catch (err) {
      next(err);
    }
  });

  router.get("/tenant/billing", async (_req, res, next) => {
    try {
      res.json(await deps.service.getTenantBilling());
    } catch (err) {
      next(err);
    }
  });

  router.patch("/tenant/branding", async (req, res, next) => {
    try {
      const body = brandingSchema.parse(req.body);
      res.json(await deps.service.updateBranding(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/tenant/export", async (_req, res, next) => {
    try {
      res.status(201).json(await deps.service.exportTenantData());
    } catch (err) {
      next(err);
    }
  });

  router.post("/tenant/delete", async (_req, res, next) => {
    try {
      res.json(await deps.service.scheduleTenantDeletion());
    } catch (err) {
      next(err);
    }
  });

  return router;
}

import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireContext } from "../../context/als.js";
import { authorize } from "../../middleware/authorize.js";
import type { OrdersBillingService } from "./orders-billing.service.js";

const createProductSchema = z
  .object({
    sku: z.string().min(1).max(80),
    name: z.string().min(1).max(200),
    description: z.string().max(1000).nullable().optional(),
    kind: z.enum(["service", "hardware", "license", "block_hours"]).default("service"),
    hsnSacCode: z.string().max(20).nullable().optional(),
    taxRateBps: z.number().int().min(0).max(10000).default(1800),
    unitOfMeasure: z.string().min(1).max(30).optional(),
    trackInventory: z.boolean().optional(),
    defaultUnitPriceMinor: z.number().int().min(0),
    currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
  })
  .strict();

const createQuoteSchema = z
  .object({
    customerId: z.string().uuid(),
    opportunityId: z.string().uuid().nullable().optional(),
    quoteNumber: z.string().min(1).max(60),
    currencyCode: z.string().regex(/^[A-Z]{3}$/).default("INR"),
    exchangeRateMicros: z.number().int().positive().optional(),
    placeOfSupplyState: z.string().length(2).nullable().optional(),
    discountType: z.enum(["none", "percent_bps", "fixed_minor"]).optional(),
    discountValue: z.number().int().min(0).optional(),
    lines: z
      .array(
        z
          .object({
            productId: z.string().uuid().nullable().optional(),
            description: z.string().min(1).max(300),
            hsnSacCode: z.string().max(20).nullable().optional(),
            quantity: z.string().regex(/^\d+(\.\d{1,4})?$/),
            unitPriceMinor: z.number().int().min(0),
            lineDiscountMinor: z.number().int().min(0).optional(),
            taxRateBps: z.number().int().min(0).max(10000),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const createInvoiceSchema = z
  .object({
    orderId: z.string().uuid(),
    invoiceNumber: z.string().min(1).max(60),
    issueImmediately: z.boolean().optional(),
  })
  .strict();

const paymentSchema = z
  .object({
    amountMinor: z.number().int().positive(),
    method: z.enum(["bank_transfer", "upi", "cheque", "cash", "other"]),
    reference: z.string().max(120).optional(),
  })
  .strict();

export function createOrdersBillingRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard?: RequestHandler;
  service: OrdersBillingService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  if (deps.moduleGuard) {
    router.use(["/products", "/quotes", "/invoices"], deps.moduleGuard);
  }

  router.get("/products", authorize("products.read"), async (_req, res, next) => {
    try {
      const ctx = requireContext();
      const data = await deps.service.listProducts(ctx);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.post("/products", authorize("products.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createProductSchema.parse(req.body);
      const created = await deps.service.createProduct(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/quotes", authorize("quotes.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createQuoteSchema.parse(req.body);
      const created = await deps.service.createQuote(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/quotes/:id/convert", authorize("orders.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const result = await deps.service.convertQuoteToOrder(ctx, id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/invoices", authorize("invoices.create"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const body = createInvoiceSchema.parse(req.body);
      const created = await deps.service.createAndIssueInvoiceFromOrder(ctx, body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post("/invoices/:id/payments", authorize("invoices.record_payment"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const body = paymentSchema.parse(req.body);
      const result = await deps.service.recordInvoicePayment(ctx, id, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/invoices/:id/pdf", authorize("invoices.read"), async (req, res, next) => {
    try {
      const ctx = requireContext();
      const id = z.string().uuid().parse(req.params["id"]);
      const pdf = await deps.service.getInvoicePdfPayload(ctx, id);
      res.setHeader("content-type", "application/pdf");
      res.status(200).send(pdf);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

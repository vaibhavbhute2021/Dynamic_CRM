import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { authorize } from "../../middleware/authorize.js";
import type { InventoryService } from "./inventory.service.js";

const createWarehouseSchema = z
  .object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(120),
    stateCode: z.string().length(2).optional(),
  })
  .strict();

const createLocationSchema = z
  .object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(120),
  })
  .strict();

const createSupplierSchema = z
  .object({
    name: z.string().min(1).max(160),
    email: z.string().email().optional(),
    phone: z.string().max(40).optional(),
    gstin: z.string().max(20).optional(),
    stateCode: z.string().length(2).optional(),
  })
  .strict();

const upsertReorderRuleSchema = z
  .object({
    productId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    reorderPoint: z.string().regex(/^\d+(\.\d{1,4})?$/),
    reorderQty: z.string().regex(/^\d+(\.\d{1,4})?$/),
    active: z.boolean().optional(),
  })
  .strict();

const createPoSchema = z
  .object({
    supplierId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    poNumber: z.string().min(1).max(64),
    currencyCode: z.string().length(3).optional(),
    lines: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            qtyOrdered: z.string().regex(/^\d+(\.\d{1,4})?$/),
            unitCostMinor: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const receiveGoodsSchema = z
  .object({
    purchaseOrderId: z.string().uuid(),
    receiptNumber: z.string().min(1).max(64),
    lines: z
      .array(
        z
          .object({
            purchaseOrderLineId: z.string().uuid(),
            locationId: z.string().uuid(),
            qtyReceived: z.string().regex(/^\d+(\.\d{1,4})?$/),
            unitCostMinor: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const reserveOrderSchema = z
  .object({
    defaultLocationId: z.string().uuid().optional(),
    lineLocations: z.record(z.string().uuid(), z.string().uuid()).optional(),
  })
  .strict();

const transferStockSchema = z
  .object({
    productId: z.string().uuid(),
    fromLocationId: z.string().uuid(),
    toLocationId: z.string().uuid(),
    qty: z.string().regex(/^\d+(\.\d{1,4})?$/),
  })
  .strict();

const adjustStockSchema = z
  .object({
    productId: z.string().uuid(),
    locationId: z.string().uuid(),
    qtyDelta: z.string().regex(/^-?\d+(\.\d{1,4})?$/),
    reasonNote: z.string().min(1).max(300),
  })
  .strict();

export function createInventoryRouter(deps: {
  authenticate: RequestHandler;
  moduleGuard?: RequestHandler;
  service: InventoryService;
}): Router {
  const router = Router();
  router.use(deps.authenticate);
  if (deps.moduleGuard) {
    router.use(
      [
        "/warehouses",
        "/suppliers",
        "/reorder-rules",
        "/stock-levels",
        "/stock-movements",
        "/purchase-orders",
        "/goods-receipts",
        "/orders/:id/reserve",
        "/orders/:id/fulfil",
        "/stock-transfers",
        "/stock-adjustments",
        "/stock-counts",
        "/inventory",
      ],
      deps.moduleGuard,
    );
  }

  router.get("/warehouses", authorize("inventory.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listWarehouses() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/warehouses", authorize("inventory.adjust"), async (req, res, next) => {
    try {
      const body = createWarehouseSchema.parse(req.body);
      res.status(201).json(await deps.service.createWarehouse(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/warehouses/:id/locations", authorize("inventory.adjust"), async (req, res, next) => {
    try {
      const body = createLocationSchema.parse(req.body);
      res.status(201).json(
        await deps.service.createLocation({
          warehouseId: String(req.params.id),
          ...body,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.get("/suppliers", authorize("purchase_orders.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listSuppliers() });
    } catch (err) {
      next(err);
    }
  });

  router.post("/suppliers", authorize("purchase_orders.create"), async (req, res, next) => {
    try {
      const body = createSupplierSchema.parse(req.body);
      res.status(201).json(await deps.service.createSupplier(body));
    } catch (err) {
      next(err);
    }
  });

  router.put("/reorder-rules", authorize("inventory.adjust"), async (req, res, next) => {
    try {
      const body = upsertReorderRuleSchema.parse(req.body);
      res.json(await deps.service.upsertReorderRule(body));
    } catch (err) {
      next(err);
    }
  });

  router.get("/stock-levels", authorize("inventory.read"), async (_req, res, next) => {
    try {
      res.json({ items: await deps.service.listStockLevels() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/stock-movements", authorize("inventory.read"), async (req, res, next) => {
    try {
      const productId = typeof req.query.productId === "string" ? req.query.productId : undefined;
      res.json({ items: await deps.service.listStockMovements(productId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/purchase-orders", authorize("purchase_orders.create"), async (req, res, next) => {
    try {
      const body = createPoSchema.parse(req.body);
      res.status(201).json(await deps.service.createPurchaseOrder(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/goods-receipts", authorize("inventory.receive"), async (req, res, next) => {
    try {
      const body = receiveGoodsSchema.parse(req.body);
      res.status(201).json(await deps.service.receiveGoods(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/:id/reserve", authorize("inventory.reserve"), async (req, res, next) => {
    try {
      const body = reserveOrderSchema.parse(req.body);
      res.json({
        reservations: await deps.service.reserveOrderStock({
          orderId: String(req.params.id),
          ...body,
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/:id/fulfil", authorize("inventory.reserve"), async (req, res, next) => {
    try {
      res.json(await deps.service.fulfilOrderStock(String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  router.post("/stock-transfers", authorize("inventory.transfer"), async (req, res, next) => {
    try {
      const body = transferStockSchema.parse(req.body);
      res.status(201).json(await deps.service.transferStock(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/stock-adjustments", authorize("inventory.adjust"), async (req, res, next) => {
    try {
      const body = adjustStockSchema.parse(req.body);
      res.status(201).json(await deps.service.adjustStock(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/stock-counts", authorize("inventory.count"), async (req, res, next) => {
    try {
      const body = z
        .object({
          warehouseId: z.string().uuid(),
          lines: z
            .array(
              z
                .object({
                  productId: z.string().uuid(),
                  locationId: z.string().uuid(),
                  countedQty: z.string().regex(/^\d+(\.\d{1,4})?$/),
                })
                .strict(),
            )
            .min(1),
        })
        .strict()
        .parse(req.body);
      res.status(201).json(await deps.service.createStockCount(body));
    } catch (err) {
      next(err);
    }
  });

  router.post("/inventory/reconcile", authorize("inventory.read"), async (_req, res, next) => {
    try {
      res.json(await deps.service.reconcileLedger());
    } catch (err) {
      next(err);
    }
  });

  return router;
}

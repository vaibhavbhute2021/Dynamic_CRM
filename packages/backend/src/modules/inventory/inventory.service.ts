import type { Pool, PoolClient } from "pg";
import { roundHalfUp } from "@dynamic-crm/shared-types";
import { requireContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";

/** Scale a decimal string with up to 4 fractional digits to integer ten-thousandths. */
export function qtyToTenThousandths(qty: string | number): bigint {
  const str = typeof qty === "number" ? qty.toFixed(4) : qty.trim();
  const neg = str.startsWith("-");
  const abs = neg ? str.slice(1) : str;
  const [intPart = "0", fracPart = ""] = abs.split(".");
  const padded = (fracPart + "0000").slice(0, 4);
  const val = BigInt(intPart || "0") * 10000n + BigInt(padded);
  return neg ? -val : val;
}

export function tenThousandthsToDecimal(val: bigint): string {
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 10000n;
  const frac = (abs % 10000n).toString().padStart(4, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}

export interface CreateWarehouseInput {
  code: string;
  name: string;
  stateCode?: string | undefined;
}

export interface CreateLocationInput {
  warehouseId: string;
  code: string;
  name: string;
}

export interface CreateSupplierInput {
  name: string;
  email?: string | undefined;
  phone?: string | undefined;
  gstin?: string | undefined;
  stateCode?: string | undefined;
}

export interface UpsertReorderRuleInput {
  productId: string;
  warehouseId: string;
  reorderPoint: string;
  reorderQty: string;
  active?: boolean | undefined;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  warehouseId: string;
  poNumber: string;
  currencyCode?: string | undefined;
  lines: Array<{
    productId: string;
    qtyOrdered: string;
    unitCostMinor: string | number;
  }>;
}

export interface ReceiveGoodsInput {
  purchaseOrderId: string;
  receiptNumber: string;
  lines: Array<{
    purchaseOrderLineId: string;
    locationId: string;
    qtyReceived: string;
    unitCostMinor?: string | number | undefined;
  }>;
}

export interface ReserveOrderInput {
  orderId: string;
  defaultLocationId?: string | undefined;
  lineLocations?: Record<string, string> | undefined;
}

export interface TransferStockInput {
  productId: string;
  fromLocationId: string;
  toLocationId: string;
  qty: string;
}

export interface AdjustStockInput {
  productId: string;
  locationId: string;
  qtyDelta: string;
  reasonNote: string;
}

export class InventoryService {
  constructor(private readonly pool: Pool) {}

  async createWarehouse(input: CreateWarehouseInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO warehouses (tenant_id, code, name, state_code)
         VALUES ($1, $2, $3, $4)
         RETURNING id, code, name, state_code, active, created_at`,
        [ctx.tenantId, input.code, input.name, input.stateCode ?? null],
      );
      const row = res.rows[0];
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "warehouse.create",
        entityType: "warehouses",
        entityId: row.id,
        beforeState: null,
        afterState: row,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return row;
    });
  }

  async listWarehouses() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT w.id, w.code, w.name, w.state_code, w.active,
                COALESCE(json_agg(json_build_object('id', l.id, 'code', l.code, 'name', l.name, 'active', l.active))
                  FILTER (WHERE l.id IS NOT NULL), '[]'::json) AS locations
         FROM warehouses w
         LEFT JOIN warehouse_locations l ON l.warehouse_id = w.id AND l.tenant_id = w.tenant_id
         WHERE w.tenant_id = $1
         GROUP BY w.id
         ORDER BY w.code ASC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async createLocation(input: CreateLocationInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO warehouse_locations (tenant_id, warehouse_id, code, name)
         VALUES ($1, $2, $3, $4)
         RETURNING id, warehouse_id, code, name, active, created_at`,
        [ctx.tenantId, input.warehouseId, input.code, input.name],
      );
      return res.rows[0];
    });
  }

  async createSupplier(input: CreateSupplierInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO suppliers (tenant_id, name, email, phone, gstin, state_code)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, email, phone, gstin, state_code, created_at`,
        [ctx.tenantId, input.name, input.email ?? null, input.phone ?? null, input.gstin ?? null, input.stateCode ?? null],
      );
      return res.rows[0];
    });
  }

  async listSuppliers() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, email, phone, gstin, state_code, created_at
         FROM suppliers
         WHERE tenant_id = $1 AND deleted_at IS NULL
         ORDER BY name ASC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async upsertReorderRule(input: UpsertReorderRuleInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO reorder_rules (tenant_id, product_id, warehouse_id, reorder_point, reorder_qty, active)
         VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6)
         ON CONFLICT (tenant_id, product_id, warehouse_id)
         DO UPDATE SET reorder_point = EXCLUDED.reorder_point,
                       reorder_qty = EXCLUDED.reorder_qty,
                       active = EXCLUDED.active
         RETURNING id, product_id, warehouse_id, reorder_point, reorder_qty, active`,
        [ctx.tenantId, input.productId, input.warehouseId, input.reorderPoint, input.reorderQty, input.active ?? true],
      );
      await this.evaluateLowStockAlert(client, ctx.tenantId, input.productId, input.warehouseId);
      return res.rows[0];
    });
  }

  async listStockLevels() {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT sl.id, sl.product_id, p.sku, p.name AS product_name, p.avg_cost_minor::text,
                sl.warehouse_id, w.code AS warehouse_code,
                sl.location_id, wl.code AS location_code,
                sl.on_hand::text, sl.reserved::text,
                (sl.on_hand - sl.reserved)::text AS available,
                sl.updated_at
         FROM stock_levels sl
         JOIN products p ON p.id = sl.product_id AND p.tenant_id = sl.tenant_id
         JOIN warehouses w ON w.id = sl.warehouse_id AND w.tenant_id = sl.tenant_id
         JOIN warehouse_locations wl ON wl.id = sl.location_id AND wl.tenant_id = sl.tenant_id
         WHERE sl.tenant_id = $1
         ORDER BY p.sku ASC, w.code ASC, wl.code ASC`,
        [ctx.tenantId],
      );
      return res.rows;
    });
  }

  async listStockMovements(productId?: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT sm.id, sm.product_id, p.sku, sm.warehouse_id, sm.location_id,
                sm.qty_delta::text, sm.unit_cost_minor::text, sm.reason,
                sm.source_entity, sm.source_id, sm.created_at
         FROM stock_movements sm
         JOIN products p ON p.id = sm.product_id AND p.tenant_id = sm.tenant_id
         WHERE sm.tenant_id = $1
           AND ($2::uuid IS NULL OR sm.product_id = $2::uuid)
         ORDER BY sm.created_at DESC
         LIMIT 200`,
        [ctx.tenantId, productId ?? null],
      );
      return res.rows;
    });
  }

  async createPurchaseOrder(input: CreatePurchaseOrderInput) {
    const ctx = requireContext();
    if (input.lines.length === 0) {
      throw new AppError(400, "VALIDATION_ERROR", "Purchase order requires at least one line");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      let totalMinor = 0n;
      for (const line of input.lines) {
        const qtyScaled = qtyToTenThousandths(line.qtyOrdered);
        const unitCost = BigInt(line.unitCostMinor);
        totalMinor += roundHalfUp(qtyScaled * unitCost, 10000n);
      }

      const poRes = await client.query(
        `INSERT INTO purchase_orders (tenant_id, supplier_id, warehouse_id, po_number, status, currency_code, total_minor, created_by)
         VALUES ($1, $2, $3, $4, 'ordered', $5, $6, $7)
         RETURNING id, po_number, supplier_id, warehouse_id, status, currency_code, total_minor::text, created_at`,
        [
          ctx.tenantId,
          input.supplierId,
          input.warehouseId,
          input.poNumber,
          input.currencyCode ?? "INR",
          totalMinor.toString(),
          ctx.userId,
        ],
      );
      const po = poRes.rows[0];
      const insertedLines = [];
      for (const line of input.lines) {
        const lRes = await client.query(
          `INSERT INTO purchase_order_lines (tenant_id, purchase_order_id, product_id, qty_ordered, unit_cost_minor)
           VALUES ($1, $2, $3, $4::numeric, $5)
           RETURNING id, product_id, qty_ordered::text, qty_received::text, unit_cost_minor::text`,
          [ctx.tenantId, po.id, line.productId, line.qtyOrdered, BigInt(line.unitCostMinor).toString()],
        );
        insertedLines.push(lRes.rows[0]);
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "purchase_order.create",
        entityType: "purchase_orders",
        entityId: po.id,
        beforeState: null,
        afterState: { po, lines: insertedLines },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return { ...po, lines: insertedLines };
    });
  }

  async receiveGoods(input: ReceiveGoodsInput) {
    const ctx = requireContext();
    if (input.lines.length === 0) {
      throw new AppError(400, "VALIDATION_ERROR", "Goods receipt requires at least one line");
    }

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const poRes = await client.query(
        `SELECT id, warehouse_id, status FROM purchase_orders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, input.purchaseOrderId],
      );
      const po = poRes.rows[0];
      if (!po) {
        throw new AppError(404, "NOT_FOUND", "Purchase order not found");
      }
      if (po.status === "cancelled" || po.status === "received") {
        throw new AppError(409, "CONFLICT", `Cannot receive goods for PO in status ${po.status}`);
      }

      const grRes = await client.query(
        `INSERT INTO goods_receipts (tenant_id, purchase_order_id, receipt_number, received_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, purchase_order_id, receipt_number, received_at`,
        [ctx.tenantId, po.id, input.receiptNumber, ctx.userId],
      );
      const receipt = grRes.rows[0];

      const affectedWarehouses = new Set<string>();
      const affectedProducts = new Set<string>();

      for (const line of input.lines) {
        const polRes = await client.query(
          `SELECT id, product_id, qty_ordered, qty_received, unit_cost_minor
           FROM purchase_order_lines
           WHERE tenant_id = $1 AND id = $2 AND purchase_order_id = $3
           FOR UPDATE`,
          [ctx.tenantId, line.purchaseOrderLineId, po.id],
        );
        const pol = polRes.rows[0];
        if (!pol) {
          throw new AppError(404, "NOT_FOUND", `Purchase order line ${line.purchaseOrderLineId} not found`);
        }

        const locRes = await client.query(
          `SELECT id, warehouse_id FROM warehouse_locations WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, line.locationId],
        );
        const loc = locRes.rows[0];
        if (!loc) {
          throw new AppError(404, "NOT_FOUND", `Location ${line.locationId} not found`);
        }

        const qtyInScaled = qtyToTenThousandths(line.qtyReceived);
        if (qtyInScaled <= 0n) {
          throw new AppError(400, "VALIDATION_ERROR", "Received quantity must be positive");
        }
        const unitCostMinor = BigInt(line.unitCostMinor ?? pol.unit_cost_minor);

        // Lock product row and compute weighted-average cost BEFORE updating stock_levels
        const prodRes = await client.query(
          `SELECT id, avg_cost_minor FROM products WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [ctx.tenantId, pol.product_id],
        );
        const prod = prodRes.rows[0];
        const prevCostMinor = BigInt(prod.avg_cost_minor ?? 0);

        const prevQtyRes = await client.query(
          `SELECT COALESCE(SUM(on_hand), 0)::text AS total_on_hand
           FROM stock_levels
           WHERE tenant_id = $1 AND product_id = $2`,
          [ctx.tenantId, pol.product_id],
        );
        const prevQtyScaled = qtyToTenThousandths(prevQtyRes.rows[0].total_on_hand);
        const newAvgCost =
          prevQtyScaled + qtyInScaled <= 0n
            ? unitCostMinor
            : roundHalfUp(prevQtyScaled * prevCostMinor + qtyInScaled * unitCostMinor, prevQtyScaled + qtyInScaled);

        await client.query(
          `UPDATE products SET avg_cost_minor = $1 WHERE tenant_id = $2 AND id = $3`,
          [newAvgCost.toString(), ctx.tenantId, pol.product_id],
        );

        await client.query(
          `INSERT INTO goods_receipt_lines (tenant_id, goods_receipt_id, purchase_order_line_id, location_id, qty_received, unit_cost_minor)
           VALUES ($1, $2, $3, $4, $5::numeric, $6)`,
          [ctx.tenantId, receipt.id, pol.id, loc.id, line.qtyReceived, unitCostMinor.toString()],
        );

        await client.query(
          `UPDATE purchase_order_lines
           SET qty_received = qty_received + $1::numeric
           WHERE tenant_id = $2 AND id = $3`,
          [line.qtyReceived, ctx.tenantId, pol.id],
        );

        await this.ensureAndLockStockLevel(client, ctx.tenantId, pol.product_id, loc.warehouse_id, loc.id);
        await client.query(
          `UPDATE stock_levels
           SET on_hand = on_hand + $1::numeric
           WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
          [line.qtyReceived, ctx.tenantId, pol.product_id, loc.id],
        );

        await client.query(
          `INSERT INTO stock_movements (tenant_id, product_id, warehouse_id, location_id, qty_delta, unit_cost_minor, reason, source_entity, source_id, actor_user_id)
           VALUES ($1, $2, $3, $4, $5::numeric, $6, 'goods_receipt', 'goods_receipt', $7, $8)`,
          [
            ctx.tenantId,
            pol.product_id,
            loc.warehouse_id,
            loc.id,
            line.qtyReceived,
            unitCostMinor.toString(),
            receipt.id,
            ctx.userId,
          ],
        );

        affectedWarehouses.add(loc.warehouse_id);
        affectedProducts.add(pol.product_id);
      }

      const remRes = await client.query(
        `SELECT COUNT(*)::int AS remaining
         FROM purchase_order_lines
         WHERE tenant_id = $1 AND purchase_order_id = $2 AND qty_received < qty_ordered`,
        [ctx.tenantId, po.id],
      );
      const nextStatus = remRes.rows[0].remaining === 0 ? "received" : "partially_received";
      await client.query(
        `UPDATE purchase_orders SET status = $1 WHERE tenant_id = $2 AND id = $3`,
        [nextStatus, ctx.tenantId, po.id],
      );

      for (const productId of affectedProducts) {
        for (const warehouseId of affectedWarehouses) {
          await this.evaluateLowStockAlert(client, ctx.tenantId, productId, warehouseId);
        }
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "goods_receipt.create",
        entityType: "goods_receipts",
        entityId: receipt.id,
        beforeState: null,
        afterState: { receipt, poStatus: nextStatus },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });

      return { ...receipt, poStatus: nextStatus };
    });
  }

  async reserveOrderStock(input: ReserveOrderInput) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const tenantRes = await client.query(
        `SELECT allow_negative_stock FROM tenants WHERE id = $1`,
        [ctx.tenantId],
      );
      const allowNegative = Boolean(tenantRes.rows[0]?.allow_negative_stock);

      const orderRes = await client.query(
        `SELECT id, status_key FROM crm_orders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, input.orderId],
      );
      if (!orderRes.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "Order not found");
      }

      const linesRes = await client.query(
        `SELECT id, product_id, quantity::text AS qty
         FROM crm_order_lines
         WHERE tenant_id = $1 AND order_id = $2 AND product_id IS NOT NULL`,
        [ctx.tenantId, input.orderId],
      );
      if (linesRes.rows.length === 0) {
        throw new AppError(400, "VALIDATION_ERROR", "Order has no product lines to reserve");
      }

      const targets = linesRes.rows
        .map((line) => {
          const locationId = input.lineLocations?.[line.id] ?? input.defaultLocationId;
          if (!locationId) {
            throw new AppError(400, "VALIDATION_ERROR", `Location missing for order line ${line.id}`);
          }
          return {
            orderLineId: line.id as string,
            productId: line.product_id as string,
            locationId,
            qty: line.qty as string,
          };
        })
        .sort((a, b) =>
          a.productId === b.productId
            ? a.locationId.localeCompare(b.locationId)
            : a.productId.localeCompare(b.productId),
        );

      const reservations = [];
      for (const target of targets) {
        const locRes = await client.query(
          `SELECT id, warehouse_id FROM warehouse_locations WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, target.locationId],
        );
        const loc = locRes.rows[0];
        if (!loc) {
          throw new AppError(404, "NOT_FOUND", `Location ${target.locationId} not found`);
        }

        const level = await this.ensureAndLockStockLevel(
          client,
          ctx.tenantId,
          target.productId,
          loc.warehouse_id,
          loc.id,
        );

        const onHandScaled = qtyToTenThousandths(level.on_hand);
        const reservedScaled = qtyToTenThousandths(level.reserved);
        const reqScaled = qtyToTenThousandths(target.qty);
        const availableScaled = onHandScaled - reservedScaled;

        if (!allowNegative && availableScaled < reqScaled) {
          throw new AppError(409, "INSUFFICIENT_STOCK", "Insufficient available stock for reservation", [
            {
              code: "INSUFFICIENT_STOCK",
              path: target.productId,
              message: `Available ${tenThousandthsToDecimal(availableScaled)}, requested ${target.qty}`,
            },
          ]);
        }

        await client.query(
          `UPDATE stock_levels
           SET reserved = reserved + $1::numeric
           WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
          [target.qty, ctx.tenantId, target.productId, target.locationId],
        );

        const resRow = await client.query(
          `INSERT INTO stock_reservations (tenant_id, order_line_id, product_id, location_id, qty_reserved, status)
           VALUES ($1, $2, $3, $4, $5::numeric, 'active')
           RETURNING id, order_line_id, product_id, location_id, qty_reserved::text, status`,
          [ctx.tenantId, target.orderLineId, target.productId, target.locationId, target.qty],
        );
        reservations.push(resRow.rows[0]);
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "inventory.reserve",
        entityType: "crm_orders",
        entityId: input.orderId,
        beforeState: null,
        afterState: { reservations },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });

      return reservations;
    });
  }

  async fulfilOrderStock(orderId: string) {
    const ctx = requireContext();
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const orderRes = await client.query(
        `SELECT id, status_key FROM crm_orders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, orderId],
      );
      if (!orderRes.rows[0]) {
        throw new AppError(404, "NOT_FOUND", "Order not found");
      }

      const resRows = await client.query(
        `SELECT sr.id, sr.order_line_id, sr.product_id, sr.location_id, sr.qty_reserved::text,
                wl.warehouse_id, p.avg_cost_minor::text
         FROM stock_reservations sr
         JOIN crm_order_lines ol ON ol.id = sr.order_line_id AND ol.tenant_id = sr.tenant_id
         JOIN warehouse_locations wl ON wl.id = sr.location_id AND wl.tenant_id = sr.tenant_id
         JOIN products p ON p.id = sr.product_id AND p.tenant_id = sr.tenant_id
         WHERE sr.tenant_id = $1 AND ol.order_id = $2 AND sr.status = 'active'
         ORDER BY sr.product_id ASC, sr.location_id ASC
         FOR UPDATE OF sr`,
        [ctx.tenantId, orderId],
      );
      if (resRows.rows.length === 0) {
        throw new AppError(409, "CONFLICT", "No active stock reservations found for order");
      }

      const affected = new Set<string>();
      for (const r of resRows.rows) {
        await this.ensureAndLockStockLevel(client, ctx.tenantId, r.product_id, r.warehouse_id, r.location_id);
        await client.query(
          `UPDATE stock_levels
           SET on_hand = on_hand - $1::numeric,
               reserved = reserved - $1::numeric
           WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
          [r.qty_reserved, ctx.tenantId, r.product_id, r.location_id],
        );

        await client.query(
          `INSERT INTO stock_movements (tenant_id, product_id, warehouse_id, location_id, qty_delta, unit_cost_minor, reason, source_entity, source_id, actor_user_id)
           VALUES ($1, $2, $3, $4, -($5::numeric), $6, 'sales_issue', 'crm_order', $7, $8)`,
          [
            ctx.tenantId,
            r.product_id,
            r.warehouse_id,
            r.location_id,
            r.qty_reserved,
            r.avg_cost_minor,
            orderId,
            ctx.userId,
          ],
        );

        await client.query(
          `UPDATE stock_reservations SET status = 'fulfilled' WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, r.id],
        );
        affected.add(`${r.product_id}:${r.warehouse_id}`);
      }

      await client.query(
        `UPDATE crm_orders SET status_key = 'active' WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, orderId],
      );

      for (const key of affected) {
        const [productId, warehouseId] = key.split(":");
        if (productId && warehouseId) {
          await this.evaluateLowStockAlert(client, ctx.tenantId, productId, warehouseId);
        }
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "inventory.fulfil",
        entityType: "crm_orders",
        entityId: orderId,
        beforeState: null,
        afterState: { fulfilledCount: resRows.rows.length },
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });

      return { orderId, status: "active", fulfilledReservations: resRows.rows.length };
    });
  }

  async transferStock(input: TransferStockInput) {
    const ctx = requireContext();
    if (input.fromLocationId === input.toLocationId) {
      throw new AppError(400, "VALIDATION_ERROR", "Source and destination locations must differ");
    }
    const qtyScaled = qtyToTenThousandths(input.qty);
    if (qtyScaled <= 0n) {
      throw new AppError(400, "VALIDATION_ERROR", "Transfer quantity must be positive");
    }

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const tenantRes = await client.query(`SELECT allow_negative_stock FROM tenants WHERE id = $1`, [ctx.tenantId]);
      const allowNegative = Boolean(tenantRes.rows[0]?.allow_negative_stock);

      const locRes = await client.query(
        `SELECT id, warehouse_id FROM warehouse_locations WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
        [ctx.tenantId, [input.fromLocationId, input.toLocationId]],
      );
      const fromLoc = locRes.rows.find((l) => l.id === input.fromLocationId);
      const toLoc = locRes.rows.find((l) => l.id === input.toLocationId);
      if (!fromLoc || !toLoc) {
        throw new AppError(404, "NOT_FOUND", "Transfer location not found");
      }

      // Deterministic lock ordering
      const ordered = [fromLoc, toLoc].sort((a, b) => a.id.localeCompare(b.id));
      for (const loc of ordered) {
        await this.ensureAndLockStockLevel(client, ctx.tenantId, input.productId, loc.warehouse_id, loc.id);
      }

      const fromLevelRes = await client.query(
        `SELECT on_hand::text, reserved::text FROM stock_levels WHERE tenant_id = $1 AND product_id = $2 AND location_id = $3`,
        [ctx.tenantId, input.productId, fromLoc.id],
      );
      const fromLevel = fromLevelRes.rows[0];
      const available = qtyToTenThousandths(fromLevel.on_hand) - qtyToTenThousandths(fromLevel.reserved);
      if (!allowNegative && available < qtyScaled) {
        throw new AppError(409, "INSUFFICIENT_STOCK", "Insufficient available stock for transfer");
      }

      const prodRes = await client.query(
        `SELECT avg_cost_minor::text FROM products WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, input.productId],
      );
      const avgCost = prodRes.rows[0]?.avg_cost_minor ?? "0";

      const trRes = await client.query(
        `INSERT INTO stock_transfers (tenant_id, product_id, from_location_id, to_location_id, qty, status, actor_user_id)
         VALUES ($1, $2, $3, $4, $5::numeric, 'completed', $6)
         RETURNING id, product_id, from_location_id, to_location_id, qty::text, status, created_at`,
        [ctx.tenantId, input.productId, fromLoc.id, toLoc.id, input.qty, ctx.userId],
      );
      const transfer = trRes.rows[0];

      await client.query(
        `UPDATE stock_levels SET on_hand = on_hand - $1::numeric WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
        [input.qty, ctx.tenantId, input.productId, fromLoc.id],
      );
      await client.query(
        `UPDATE stock_levels SET on_hand = on_hand + $1::numeric WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
        [input.qty, ctx.tenantId, input.productId, toLoc.id],
      );

      await client.query(
        `INSERT INTO stock_movements (tenant_id, product_id, warehouse_id, location_id, qty_delta, unit_cost_minor, reason, source_entity, source_id, actor_user_id)
         VALUES
           ($1, $2, $3, $4, -($5::numeric), $6, 'transfer_out', 'stock_transfer', $7, $8),
           ($1, $2, $9, $10, $5::numeric, $6, 'transfer_in', 'stock_transfer', $7, $8)`,
        [
          ctx.tenantId,
          input.productId,
          fromLoc.warehouse_id,
          fromLoc.id,
          input.qty,
          avgCost,
          transfer.id,
          ctx.userId,
          toLoc.warehouse_id,
          toLoc.id,
        ],
      );

      await this.evaluateLowStockAlert(client, ctx.tenantId, input.productId, fromLoc.warehouse_id);
      if (toLoc.warehouse_id !== fromLoc.warehouse_id) {
        await this.evaluateLowStockAlert(client, ctx.tenantId, input.productId, toLoc.warehouse_id);
      }

      return transfer;
    });
  }

  async adjustStock(input: AdjustStockInput) {
    const ctx = requireContext();
    if (!ctx.userId) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }
    const deltaScaled = qtyToTenThousandths(input.qtyDelta);
    if (deltaScaled === 0n) {
      throw new AppError(400, "VALIDATION_ERROR", "Adjustment delta cannot be zero");
    }

    return withTenant(this.pool, ctx.tenantId, async (client) => {
      return this.applyAdjustment(client, ctx.tenantId, ctx.userId!, ctx.ip, ctx.requestId, input);
    });
  }

  async createStockCount(input: {
    warehouseId: string;
    lines: Array<{ productId: string; locationId: string; countedQty: string }>;
  }) {
    const ctx = requireContext();
    if (!ctx.userId) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const countRes = await client.query<{ id: string }>(
        `INSERT INTO stock_counts (tenant_id, warehouse_id, status, created_by)
         VALUES ($1, $2, 'posted', $3) RETURNING id`,
        [ctx.tenantId, input.warehouseId, ctx.userId],
      );
      const countId = countRes.rows[0]!.id;
      for (const line of input.lines) {
        const level = await client.query<{ on_hand: string }>(
          `SELECT on_hand::text FROM stock_levels
           WHERE tenant_id = $1 AND product_id = $2 AND location_id = $3`,
          [ctx.tenantId, line.productId, line.locationId],
        );
        const onHand = qtyToTenThousandths(level.rows[0]?.on_hand ?? "0");
        const counted = qtyToTenThousandths(line.countedQty);
        const delta = counted - onHand;
        if (delta !== 0n) {
          await this.applyAdjustment(client, ctx.tenantId, ctx.userId!, ctx.ip, ctx.requestId, {
            productId: line.productId,
            locationId: line.locationId,
            qtyDelta: tenThousandthsToDecimal(delta),
            reasonNote: `Stock count ${countId}`,
          });
        }
      }
      await client.query(`UPDATE stock_counts SET posted_at = now() WHERE tenant_id = $1 AND id = $2`, [
        ctx.tenantId,
        countId,
      ]);
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "inventory.count",
        entityType: "stock_counts",
        entityId: countId,
        beforeState: null,
        afterState: input,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId,
      });
      return { id: countId, status: "posted" };
    });
  }

  async reconcileLedger(tenantIdOverride?: string) {
    const tenantId = tenantIdOverride ?? requireContext().tenantId;
    return withTenant(this.pool, tenantId, async (client) => {
      const res = await client.query(
        `SELECT l.product_id,
                l.location_id,
                l.on_hand::text AS cached_on_hand,
                COALESCE(SUM(m.qty_delta), 0)::text AS ledger_sum
         FROM stock_levels l
         LEFT JOIN stock_movements m
           ON m.tenant_id = l.tenant_id
          AND m.product_id = l.product_id
          AND m.location_id = l.location_id
         WHERE l.tenant_id = $1
         GROUP BY l.product_id, l.location_id, l.on_hand
         HAVING l.on_hand <> COALESCE(SUM(m.qty_delta), 0)`,
        [tenantId],
      );
      return {
        balanced: res.rows.length === 0,
        mismatches: res.rows,
      };
    });
  }

  private async applyAdjustment(
    client: PoolClient,
    tenantId: string,
    userId: string,
    ip: string,
    requestId: string,
    input: AdjustStockInput,
  ) {
    const deltaScaled = qtyToTenThousandths(input.qtyDelta);
    if (deltaScaled === 0n) {
      throw new AppError(400, "VALIDATION_ERROR", "Adjustment delta cannot be zero");
    }
    const tenantRes = await client.query(`SELECT allow_negative_stock FROM tenants WHERE id = $1`, [tenantId]);
    const allowNegative = Boolean(tenantRes.rows[0]?.allow_negative_stock);

    const locRes = await client.query(
      `SELECT id, warehouse_id FROM warehouse_locations WHERE tenant_id = $1 AND id = $2`,
      [tenantId, input.locationId],
    );
    const loc = locRes.rows[0];
    if (!loc) {
      throw new AppError(404, "NOT_FOUND", "Location not found");
    }

    const level = await this.ensureAndLockStockLevel(client, tenantId, input.productId, loc.warehouse_id, loc.id);
    const nextOnHand = qtyToTenThousandths(level.on_hand) + deltaScaled;
    if (!allowNegative && nextOnHand < qtyToTenThousandths(level.reserved)) {
      throw new AppError(409, "INSUFFICIENT_STOCK", "Adjustment would breach reserved stock");
    }

    const prodRes = await client.query(
      `SELECT avg_cost_minor::text FROM products WHERE tenant_id = $1 AND id = $2`,
      [tenantId, input.productId],
    );
    const avgCost = prodRes.rows[0]?.avg_cost_minor ?? "0";

    const adjRes = await client.query(
      `INSERT INTO stock_adjustments (tenant_id, product_id, location_id, qty_delta, reason_note, actor_user_id)
       VALUES ($1, $2, $3, $4::numeric, $5, $6)
       RETURNING id, product_id, location_id, qty_delta::text, reason_note, created_at`,
      [tenantId, input.productId, loc.id, input.qtyDelta, input.reasonNote, userId],
    );
    const adjustment = adjRes.rows[0];

    await client.query(
      `UPDATE stock_levels SET on_hand = on_hand + $1::numeric WHERE tenant_id = $2 AND product_id = $3 AND location_id = $4`,
      [input.qtyDelta, tenantId, input.productId, loc.id],
    );

    await client.query(
      `INSERT INTO stock_movements (tenant_id, product_id, warehouse_id, location_id, qty_delta, unit_cost_minor, reason, source_entity, source_id, actor_user_id)
       VALUES ($1, $2, $3, $4, $5::numeric, $6, 'adjustment', 'stock_adjustment', $7, $8)`,
      [tenantId, input.productId, loc.warehouse_id, loc.id, input.qtyDelta, avgCost, adjustment.id, userId],
    );

    await this.evaluateLowStockAlert(client, tenantId, input.productId, loc.warehouse_id);

    await insertAuditLog(client, {
      tenantId,
      actorUserId: userId,
      action: "inventory.adjust",
      entityType: "stock_adjustments",
      entityId: adjustment.id,
      beforeState: null,
      afterState: adjustment,
      ip,
      requestId,
    });

    return adjustment;
  }

  private async ensureAndLockStockLevel(
    client: PoolClient,
    tenantId: string,
    productId: string,
    warehouseId: string,
    locationId: string,
  ): Promise<{ id: string; on_hand: string; reserved: string }> {
    await client.query(
      `INSERT INTO stock_levels (tenant_id, product_id, warehouse_id, location_id, on_hand, reserved)
       VALUES ($1, $2, $3, $4, 0, 0)
       ON CONFLICT (tenant_id, product_id, location_id) DO NOTHING`,
      [tenantId, productId, warehouseId, locationId],
    );
    const res = await client.query(
      `SELECT id, on_hand::text, reserved::text
       FROM stock_levels
       WHERE tenant_id = $1 AND product_id = $2 AND location_id = $3
       FOR UPDATE`,
      [tenantId, productId, locationId],
    );
    return res.rows[0];
  }

  private async evaluateLowStockAlert(
    client: PoolClient,
    tenantId: string,
    productId: string,
    warehouseId: string,
  ): Promise<void> {
    const ruleRes = await client.query(
      `SELECT reorder_point::text, reorder_qty::text, active
       FROM reorder_rules
       WHERE tenant_id = $1 AND product_id = $2 AND warehouse_id = $3`,
      [tenantId, productId, warehouseId],
    );
    const rule = ruleRes.rows[0];
    if (!rule || !rule.active) {
      return;
    }

    const totalRes = await client.query(
      `SELECT COALESCE(SUM(on_hand), 0)::text AS total_on_hand
       FROM stock_levels
       WHERE tenant_id = $1 AND product_id = $2 AND warehouse_id = $3`,
      [tenantId, productId, warehouseId],
    );
    const totalOnHandScaled = qtyToTenThousandths(totalRes.rows[0].total_on_hand);
    const reorderPointScaled = qtyToTenThousandths(rule.reorder_point);

    if (totalOnHandScaled <= reorderPointScaled) {
      await client.query(
        `INSERT INTO alert_incidents (tenant_id, source, severity, status, summary, last_value, product_id, warehouse_id)
         VALUES ($1, 'low_stock', 'warning', 'open', $2, $3, $4, $5)
         ON CONFLICT (tenant_id, product_id, warehouse_id)
           WHERE status <> 'resolved' AND source = 'low_stock'
         DO UPDATE SET summary = EXCLUDED.summary, last_value = EXCLUDED.last_value`,
        [
          tenantId,
          `Low stock: on hand ${totalRes.rows[0].total_on_hand} <= reorder point ${rule.reorder_point}`,
          Number(totalRes.rows[0].total_on_hand),
          productId,
          warehouseId,
        ],
      );
    } else {
      await client.query(
        `UPDATE alert_incidents
         SET status = 'resolved', resolved_at = now()
         WHERE tenant_id = $1
           AND product_id = $2
           AND warehouse_id = $3
           AND source = 'low_stock'
           AND status <> 'resolved'`,
        [tenantId, productId, warehouseId],
      );
    }
  }
}

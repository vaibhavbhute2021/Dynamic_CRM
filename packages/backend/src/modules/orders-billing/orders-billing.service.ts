import type { Pool } from "pg";
import type { RequestContext } from "../../context/als.js";
import { withTenant } from "../../db/with-tenant.js";
import { AppError } from "../../errors/app-error.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { filterFields } from "../rbac/field-filter.js";
import { scopePredicate } from "../rbac/scope-predicate.js";
import { calculateDocumentGst, decimalQtyToMicros } from "./gst-calculator.js";

export class OrdersBillingService {
  constructor(private readonly pool: Pool) {}

  async listProducts(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, sku, name, description, kind, hsn_sac_code, tax_rate_bps,
                unit_of_measure, track_inventory, default_unit_price_minor, currency_code, avg_cost_minor, active
         FROM products
         WHERE tenant_id = $1 AND deleted_at IS NULL
         ORDER BY name ASC`,
        [ctx.tenantId],
      );
      return rows.map((r) =>
        filterFields(ctx, "products", {
          id: r.id,
          sku: r.sku,
          name: r.name,
          description: r.description,
          kind: r.kind,
          hsnSacCode: r.hsn_sac_code,
          taxRateBps: r.tax_rate_bps,
          unitOfMeasure: r.unit_of_measure,
          trackInventory: r.track_inventory,
          defaultUnitPriceMinor: Number(r.default_unit_price_minor),
          currencyCode: r.currency_code,
          avgCostMinor: Number(r.avg_cost_minor),
          active: r.active,
        }),
      );
    });
  }

  async listQuotes(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, quote_number, customer_id, status, currency_code, grand_total_minor, created_at
         FROM crm_quotes WHERE tenant_id = $1 AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 200`,
        [ctx.tenantId],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_quote", {
          id: r.id,
          quoteNumber: r.quote_number,
          customerId: r.customer_id,
          status: r.status,
          currencyCode: r.currency_code,
          grandTotalMinor: Number(r.grand_total_minor),
        }),
      );
    });
  }

  async listOrders(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_order", "o", "orders.read", 2);
      const { rows } = await client.query(
        `SELECT o.id, o.customer_id, o.status_key, o.currency_code, o.grand_total_minor, o.created_at
         FROM crm_orders AS o
         WHERE o.tenant_id = $1 AND o.deleted_at IS NULL AND ${scope.sql}
         ORDER BY o.created_at DESC LIMIT 200`,
        [ctx.tenantId, ...scope.params],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_order", {
          id: r.id,
          customerId: r.customer_id,
          statusKey: r.status_key,
          currencyCode: r.currency_code,
          grandTotalMinor: Number(r.grand_total_minor),
        }),
      );
    });
  }

  async listInvoices(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, invoice_number, status, currency_code, grand_total_minor, amount_paid_minor
         FROM crm_invoices WHERE tenant_id = $1
         ORDER BY created_at DESC LIMIT 200`,
        [ctx.tenantId],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_invoice", {
          id: r.id,
          invoiceNumber: r.invoice_number,
          status: r.status,
          currencyCode: r.currency_code,
          grandTotalMinor: Number(r.grand_total_minor),
          amountPaidMinor: Number(r.amount_paid_minor),
        }),
      );
    });
  }

  async listPriceBooks(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT id, name, currency_code, is_default, active FROM price_books WHERE tenant_id = $1 ORDER BY name ASC`,
        [ctx.tenantId],
      );
      return rows;
    });
  }

  async createPriceBook(
    ctx: RequestContext,
    input: { name: string; currencyCode: string; isDefault?: boolean | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO price_books (tenant_id, name, currency_code, is_default)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ctx.tenantId, input.name, input.currencyCode, input.isDefault ?? false],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.price_book.create",
        entityType: "price_book",
        entityId: rows[0]!.id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id: rows[0]!.id, ...input };
    });
  }

  async createProduct(
    ctx: RequestContext,
    input: {
      sku: string;
      name: string;
      description?: string | null | undefined;
      kind: "service" | "hardware" | "license" | "block_hours";
      hsnSacCode?: string | null | undefined;
      taxRateBps: number;
      unitOfMeasure?: string | undefined;
      trackInventory?: boolean | undefined;
      defaultUnitPriceMinor: number;
      currencyCode?: string | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO products (
           tenant_id, sku, name, description, kind, hsn_sac_code, tax_rate_bps,
           unit_of_measure, track_inventory, default_unit_price_minor, currency_code
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          ctx.tenantId,
          input.sku,
          input.name,
          input.description ?? null,
          input.kind,
          input.hsnSacCode ?? null,
          input.taxRateBps,
          input.unitOfMeasure ?? "unit",
          input.trackInventory ?? input.kind === "hardware",
          input.defaultUnitPriceMinor,
          input.currencyCode ?? "INR",
        ],
      );
      const id = rows[0]!.id;
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.product.create",
        entityType: "product",
        entityId: id,
        beforeState: null,
        afterState: input,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, ...input };
    });
  }

  async createQuote(
    ctx: RequestContext,
    input: {
      customerId: string;
      opportunityId?: string | null | undefined;
      quoteNumber: string;
      currencyCode: string;
      exchangeRateMicros?: number | undefined;
      placeOfSupplyState?: string | null | undefined;
      discountType?: "none" | "percent_bps" | "fixed_minor" | undefined;
      discountValue?: number | undefined;
      lines: Array<{
        productId?: string | null | undefined;
        description: string;
        hsnSacCode?: string | null | undefined;
        quantity: string;
        unitPriceMinor: number;
        lineDiscountMinor?: number | undefined;
        taxRateBps: number;
      }>;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const tRes = await client.query<{ state_code: string | null }>(
        "SELECT state_code FROM tenants WHERE id = $1",
        [ctx.tenantId],
      );
      const sellerState = tRes.rows[0]?.state_code ?? null;

      const gst = calculateDocumentGst({
        sellerStateCode: sellerState,
        placeOfSupplyState: input.placeOfSupplyState ?? null,
        lines: input.lines.map((l) => ({
          quantityMicros: decimalQtyToMicros(l.quantity),
          unitPriceMinor: BigInt(l.unitPriceMinor),
          lineDiscountMinor: BigInt(l.lineDiscountMinor ?? 0),
          taxRateBps: l.taxRateBps,
        })),
        discount: {
          type: input.discountType ?? "none",
          value: BigInt(input.discountValue ?? 0),
        },
        exchangeRateMicros: BigInt(input.exchangeRateMicros ?? 1_000_000),
      });

      const qRes = await client.query<{ id: string }>(
        `INSERT INTO crm_quotes (
           tenant_id, customer_id, opportunity_id, quote_number, currency_code,
           exchange_rate_micros, place_of_supply_state, discount_type, discount_value,
           subtotal_minor, tax_total_minor, grand_total_minor, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [
          ctx.tenantId,
          input.customerId,
          input.opportunityId ?? null,
          input.quoteNumber,
          input.currencyCode,
          input.exchangeRateMicros ?? 1_000_000,
          input.placeOfSupplyState ?? null,
          input.discountType ?? "none",
          input.discountValue ?? 0,
          gst.subtotalMinor.toString(),
          gst.taxTotalMinor.toString(),
          gst.grandTotalMinor.toString(),
          ctx.userId,
        ],
      );
      const quoteId = qRes.rows[0]!.id;

      for (let i = 0; i < input.lines.length; i++) {
        const l = input.lines[i]!;
        const c = gst.lines[i]!;
        await client.query(
          `INSERT INTO crm_quote_lines (
             tenant_id, quote_id, product_id, description, hsn_sac_code, quantity,
             unit_price_minor, line_discount_minor, tax_rate_bps,
             cgst_minor, sgst_minor, igst_minor, line_total_minor
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            ctx.tenantId,
            quoteId,
            l.productId ?? null,
            l.description,
            l.hsnSacCode ?? null,
            l.quantity,
            l.unitPriceMinor,
            l.lineDiscountMinor ?? 0,
            l.taxRateBps,
            c.cgstMinor.toString(),
            c.sgstMinor.toString(),
            c.igstMinor.toString(),
            c.lineTotalMinor.toString(),
          ],
        );
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.quote.create",
        entityType: "crm_quote",
        entityId: quoteId,
        beforeState: null,
        afterState: { quoteNumber: input.quoteNumber, grandTotalMinor: gst.grandTotalMinor.toString() },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return {
        id: quoteId,
        quoteNumber: input.quoteNumber,
        subtotalMinor: Number(gst.subtotalMinor),
        taxTotalMinor: Number(gst.taxTotalMinor),
        grandTotalMinor: Number(gst.grandTotalMinor),
      };
    });
  }

  async convertQuoteToOrder(ctx: RequestContext, quoteId: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const qRes = await client.query<{
        id: string;
        customer_id: string;
        opportunity_id: string | null;
        status: string;
        currency_code: string;
        exchange_rate_micros: string;
        place_of_supply_state: string | null;
        subtotal_minor: string;
        tax_total_minor: string;
        grand_total_minor: string;
      }>(
        `SELECT id, customer_id, opportunity_id, status, currency_code,
                exchange_rate_micros, place_of_supply_state, subtotal_minor, tax_total_minor, grand_total_minor
         FROM crm_quotes WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [ctx.tenantId, quoteId],
      );
      const q = qRes.rows[0];
      if (!q) {
        throw new AppError(404, "NOT_FOUND", "Quote not found");
      }
      if (q.status === "converted") {
        throw new AppError(409, "CONFLICT", "Quote already converted");
      }

      const linesRes = await client.query<{
        product_id: string | null;
        description: string;
        quantity: string;
        unit_price_minor: string;
        line_discount_minor: string;
        tax_rate_bps: number;
      }>(
        `SELECT product_id, description, quantity, unit_price_minor, line_discount_minor, tax_rate_bps
         FROM crm_quote_lines WHERE tenant_id = $1 AND quote_id = $2`,
        [ctx.tenantId, quoteId],
      );

      const orderRes = await client.query<{ id: string }>(
        `INSERT INTO crm_orders (
           tenant_id, customer_id, opportunity_id, quote_id, status_key, billing_interval,
           currency_code, exchange_rate_micros, place_of_supply_state,
           subtotal_minor, tax_total_minor, grand_total_minor, created_by
         ) VALUES ($1, $2, $3, $4, 'draft', 'one_time', $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          ctx.tenantId,
          q.customer_id,
          q.opportunity_id,
          quoteId,
          q.currency_code,
          q.exchange_rate_micros,
          q.place_of_supply_state,
          q.subtotal_minor,
          q.tax_total_minor,
          q.grand_total_minor,
          ctx.userId,
        ],
      );
      const orderId = orderRes.rows[0]!.id;

      for (const l of linesRes.rows) {
        let kind: "service" | "hardware" | "license" | "block_hours" = "service";
        let sku: string | null = null;
        if (l.product_id) {
          const pRes = await client.query<{ kind: "service" | "hardware" | "license" | "block_hours"; sku: string }>(
            "SELECT kind, sku FROM products WHERE tenant_id = $1 AND id = $2",
            [ctx.tenantId, l.product_id],
          );
          if (pRes.rows[0]) {
            kind = pRes.rows[0].kind;
            sku = pRes.rows[0].sku;
          }
        }
        const procStatus = kind === "hardware" || kind === "license" ? "to_order" : "not_required";
        await client.query(
          `INSERT INTO crm_order_lines (
             tenant_id, order_id, product_id, kind, sku, description, quantity,
             unit_amount_minor, currency_code, procurement_status, tax_rate_bps, line_discount_minor
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            ctx.tenantId,
            orderId,
            l.product_id,
            kind,
            sku,
            l.description,
            Number(l.quantity),
            l.unit_price_minor,
            q.currency_code,
            procStatus,
            l.tax_rate_bps,
            l.line_discount_minor,
          ],
        );
      }

      await client.query(
        "UPDATE crm_quotes SET status = 'converted' WHERE tenant_id = $1 AND id = $2",
        [ctx.tenantId, quoteId],
      );

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.quote.convert",
        entityType: "crm_order",
        entityId: orderId,
        beforeState: { quoteId },
        afterState: { orderId },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return { id: orderId, orderId };
    });
  }

  async createAndIssueInvoiceFromOrder(
    ctx: RequestContext,
    input: { orderId: string; invoiceNumber: string; issueImmediately?: boolean | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const oRes = await client.query<{
        id: string;
        customer_id: string;
        currency_code: string;
        exchange_rate_micros: string;
        place_of_supply_state: string | null;
      }>(
        `SELECT id, customer_id, currency_code, exchange_rate_micros, place_of_supply_state
         FROM crm_orders WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [ctx.tenantId, input.orderId],
      );
      const order = oRes.rows[0];
      if (!order) {
        throw new AppError(404, "NOT_FOUND", "Order not found");
      }

      const [tRes, cRes, linesRes] = await Promise.all([
        client.query<{ gstin: string | null; state_code: string | null }>(
          "SELECT gstin, state_code FROM tenants WHERE id = $1",
          [ctx.tenantId],
        ),
        client.query<{ gstin: string | null; state_code: string | null }>(
          "SELECT gstin, state_code FROM crm_customers WHERE tenant_id = $1 AND id = $2",
          [ctx.tenantId, order.customer_id],
        ),
        client.query<{
          product_id: string | null;
          description: string;
          quantity: string;
          unit_amount_minor: string;
          line_discount_minor: string;
          tax_rate_bps: number;
        }>(
          `SELECT product_id, description, quantity, unit_amount_minor, line_discount_minor, tax_rate_bps
           FROM crm_order_lines WHERE tenant_id = $1 AND order_id = $2`,
          [ctx.tenantId, order.id],
        ),
      ]);

      const sellerState = tRes.rows[0]?.state_code ?? null;
      const placeOfSupply = order.place_of_supply_state ?? cRes.rows[0]?.state_code ?? null;

      const gst = calculateDocumentGst({
        sellerStateCode: sellerState,
        placeOfSupplyState: placeOfSupply,
        lines: linesRes.rows.map((l) => ({
          quantityMicros: decimalQtyToMicros(l.quantity),
          unitPriceMinor: BigInt(l.unit_amount_minor),
          lineDiscountMinor: BigInt(l.line_discount_minor ?? 0),
          taxRateBps: l.tax_rate_bps ?? 1800,
        })),
        discount: { type: "none", value: 0n },
        exchangeRateMicros: BigInt(order.exchange_rate_micros),
      });

      const status = input.issueImmediately ? "issued" : "draft";
      const invRes = await client.query<{ id: string }>(
        `INSERT INTO crm_invoices (
           tenant_id, customer_id, order_id, invoice_number, status, currency_code,
           exchange_rate_micros, seller_gstin, seller_state_code, buyer_gstin, place_of_supply_state,
           subtotal_minor, discount_total_minor, cgst_total_minor, sgst_total_minor, igst_total_minor,
           rounding_minor, grand_total_minor, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         RETURNING id`,
        [
          ctx.tenantId,
          order.customer_id,
          order.id,
          input.invoiceNumber,
          status,
          order.currency_code,
          order.exchange_rate_micros,
          tRes.rows[0]?.gstin ?? null,
          sellerState,
          cRes.rows[0]?.gstin ?? null,
          placeOfSupply,
          gst.subtotalMinor.toString(),
          gst.discountTotalMinor.toString(),
          gst.cgstTotalMinor.toString(),
          gst.sgstTotalMinor.toString(),
          gst.igstTotalMinor.toString(),
          gst.roundingMinor.toString(),
          gst.grandTotalMinor.toString(),
          ctx.userId,
        ],
      );
      const invoiceId = invRes.rows[0]!.id;

      for (let i = 0; i < linesRes.rows.length; i++) {
        const l = linesRes.rows[i]!;
        const c = gst.lines[i]!;
        await client.query(
          `INSERT INTO crm_invoice_lines (
             tenant_id, invoice_id, product_id, description, quantity, unit_price_minor,
             taxable_value_minor, tax_rate_bps, cgst_minor, sgst_minor, igst_minor, line_total_minor
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            ctx.tenantId,
            invoiceId,
            l.product_id,
            l.description,
            l.quantity,
            l.unit_amount_minor,
            c.taxableValueMinor.toString(),
            l.tax_rate_bps ?? 1800,
            c.cgstMinor.toString(),
            c.sgstMinor.toString(),
            c.igstMinor.toString(),
            c.lineTotalMinor.toString(),
          ],
        );
      }

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.invoice.create",
        entityType: "crm_invoice",
        entityId: invoiceId,
        beforeState: null,
        afterState: { invoiceNumber: input.invoiceNumber, status, grandTotalMinor: gst.grandTotalMinor.toString() },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return {
        id: invoiceId,
        invoiceNumber: input.invoiceNumber,
        status,
        subtotalMinor: Number(gst.subtotalMinor),
        cgstTotalMinor: Number(gst.cgstTotalMinor),
        sgstTotalMinor: Number(gst.sgstTotalMinor),
        igstTotalMinor: Number(gst.igstTotalMinor),
        grandTotalMinor: Number(gst.grandTotalMinor),
      };
    });
  }

  async recordInvoicePayment(
    ctx: RequestContext,
    invoiceId: string,
    input: { amountMinor: number; method: "bank_transfer" | "upi" | "cheque" | "cash" | "other"; reference?: string | undefined },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const invRes = await client.query<{
        id: string;
        status: string;
        grand_total_minor: string;
        amount_paid_minor: string;
      }>(
        `SELECT id, status, grand_total_minor, amount_paid_minor
         FROM crm_invoices WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, invoiceId],
      );
      const inv = invRes.rows[0];
      if (!inv) {
        throw new AppError(404, "NOT_FOUND", "Invoice not found");
      }
      if (inv.status === "void" || inv.status === "draft") {
        throw new AppError(409, "CONFLICT", `Cannot record payment on ${inv.status} invoice`);
      }

      const grandTotal = BigInt(inv.grand_total_minor);
      const alreadyPaid = BigInt(inv.amount_paid_minor);
      const nextPaid = alreadyPaid + BigInt(input.amountMinor);
      if (nextPaid > grandTotal) {
        throw new AppError(422, "VALIDATION_ERROR", "Payment exceeds invoice balance due");
      }

      await client.query(
        `INSERT INTO invoice_payments (tenant_id, invoice_id, amount_minor, method, reference, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [ctx.tenantId, invoiceId, input.amountMinor, input.method, input.reference ?? null, ctx.userId],
      );

      const nextStatus = nextPaid === grandTotal ? "paid" : "partially_paid";
      await client.query(
        `UPDATE crm_invoices SET amount_paid_minor = $3, status = $4 WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, invoiceId, nextPaid.toString(), nextStatus],
      );

      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.invoice.payment",
        entityType: "crm_invoice",
        entityId: invoiceId,
        beforeState: { status: inv.status, amountPaidMinor: inv.amount_paid_minor },
        afterState: { status: nextStatus, amountPaidMinor: nextPaid.toString() },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });

      return {
        invoiceId,
        status: nextStatus,
        invoiceStatus: nextStatus,
        amountPaidMinor: Number(nextPaid),
        balanceDueMinor: Number(grandTotal - nextPaid),
      };
    });
  }

  async getInvoicePdfPayload(ctx: RequestContext, invoiceId: string): Promise<Buffer> {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_order", "i", "invoices.read", 3);
      const { rows } = await client.query<{
        id: string;
        invoice_number: string;
        status: string;
        currency_code: string;
        subtotal_minor: string;
        cgst_total_minor: string;
        sgst_total_minor: string;
        igst_total_minor: string;
        grand_total_minor: string;
        amount_paid_minor: string;
        custom_attributes: Record<string, unknown>;
      }>(
        `SELECT i.id, i.invoice_number, i.status, i.currency_code, i.subtotal_minor,
                i.cgst_total_minor, i.sgst_total_minor, i.igst_total_minor,
                i.grand_total_minor, i.amount_paid_minor, i.custom_attributes
         FROM crm_invoices AS i
         WHERE i.tenant_id = $1 AND i.id = $2 AND ${scope.sql}`,
        [ctx.tenantId, invoiceId, ...scope.params],
      );
      const r = rows[0];
      if (!r) {
        throw new AppError(404, "NOT_FOUND", "Invoice not found");
      }

      const filteredCustom = filterFields(ctx, "crm_invoices", r.custom_attributes);
      const filtered = filterFields(ctx, "crm_invoices", {
        id: r.id,
        invoiceNumber: r.invoice_number,
        status: r.status,
        currencyCode: r.currency_code,
        subtotalMinor: Number(r.subtotal_minor),
        cgstTotalMinor: Number(r.cgst_total_minor),
        sgstTotalMinor: Number(r.sgst_total_minor),
        igstTotalMinor: Number(r.igst_total_minor),
        grandTotalMinor: Number(r.grand_total_minor),
        amountPaidMinor: Number(r.amount_paid_minor),
        customAttributes: filteredCustom,
      });

      const content = [
        "%PDF-1.4",
        `% Dynamic CRM GST Invoice ${String(filtered.invoiceNumber ?? r.id)}`,
        `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`,
        `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj`,
        `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj`,
        `4 0 obj << /Length ${JSON.stringify(filtered).length} >> stream`,
        JSON.stringify(filtered),
        "endstream endobj",
        "%%EOF",
      ].join("\n");

      return Buffer.from(content, "utf8");
    });
  }

  async updateProduct(
    ctx: RequestContext,
    id: string,
    input: {
      name?: string | undefined;
      description?: string | null | undefined;
      hsnSacCode?: string | null | undefined;
      taxRateBps?: number | undefined;
      defaultUnitPriceMinor?: number | undefined;
      active?: boolean | undefined;
      sku?: string | undefined;
      kind?: string | undefined;
      unitOfMeasure?: string | undefined;
      trackInventory?: boolean | undefined;
      currencyCode?: string | undefined;
    },
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT id, name, description, hsn_sac_code, tax_rate_bps, default_unit_price_minor, active
         FROM products WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [ctx.tenantId, id],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Product not found");
      const { rows } = await client.query(
        `UPDATE products
         SET name = $3, description = $4, hsn_sac_code = $5, tax_rate_bps = $6,
             default_unit_price_minor = $7, active = $8
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, sku, name, description, hsn_sac_code, tax_rate_bps, default_unit_price_minor, active`,
        [
          ctx.tenantId,
          id,
          input.name ?? row.name,
          input.description === undefined ? row.description : input.description,
          input.hsnSacCode === undefined ? row.hsn_sac_code : input.hsnSacCode,
          input.taxRateBps ?? row.tax_rate_bps,
          input.defaultUnitPriceMinor ?? row.default_unit_price_minor,
          input.active ?? row.active,
        ],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.product.update",
        entityType: "product",
        entityId: id,
        beforeState: row,
        afterState: rows[0],
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return rows[0];
    });
  }

  async listOrderLines(ctx: RequestContext, orderId: string) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_order", "o", "orders.read", 3);
      const order = await client.query(
        `SELECT o.id FROM crm_orders AS o
         WHERE o.tenant_id = $1 AND o.id = $2 AND o.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, orderId, ...scope.params],
      );
      if (!order.rows[0]) throw new AppError(404, "NOT_FOUND", "Order not found");
      const { rows } = await client.query(
        `SELECT id, kind, sku, description, quantity, unit_amount_minor, currency_code, procurement_status
         FROM crm_order_lines WHERE tenant_id = $1 AND order_id = $2
         ORDER BY created_at ASC`,
        [ctx.tenantId, orderId],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_order_line", {
          id: r.id,
          kind: r.kind,
          sku: r.sku,
          description: r.description,
          quantity: r.quantity,
          unitAmountMinor: Number(r.unit_amount_minor),
          currencyCode: r.currency_code,
          procurementStatus: r.procurement_status,
        }),
      );
    });
  }

  async updateOrder(ctx: RequestContext, id: string, input: { statusKey: string }) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const scope = scopePredicate(ctx, "crm_order", "o", "orders.update", 3);
      const existing = await client.query<{ id: string; status_key: string }>(
        `SELECT o.id, o.status_key FROM crm_orders AS o
         WHERE o.tenant_id = $1 AND o.id = $2 AND o.deleted_at IS NULL AND ${scope.sql}`,
        [ctx.tenantId, id, ...scope.params],
      );
      const row = existing.rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND", "Order not found");
      const allowed = await client.query(
        `SELECT 1 FROM status_transitions
         WHERE tenant_id = $1 AND entity_type = 'crm_order' AND from_key = $2 AND to_key = $3`,
        [ctx.tenantId, row.status_key, input.statusKey],
      );
      if ((allowed.rowCount ?? 0) === 0 && row.status_key !== input.statusKey) {
        throw new AppError(422, "VALIDATION_ERROR", "Invalid status transition");
      }
      await client.query(
        `UPDATE crm_orders SET status_key = $3 WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id, input.statusKey],
      );
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.update",
        entityType: "crm_order",
        entityId: id,
        beforeState: { statusKey: row.status_key },
        afterState: { statusKey: input.statusKey },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id, statusKey: input.statusKey };
    });
  }

  async listProcurement(ctx: RequestContext) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT l.id, l.order_id, l.kind, l.sku, l.description, l.quantity, l.procurement_status, o.customer_id
         FROM crm_order_lines AS l
         JOIN crm_orders AS o ON o.id = l.order_id AND o.tenant_id = l.tenant_id
         WHERE l.tenant_id = $1 AND l.procurement_status IN ('to_order', 'ordered')
         ORDER BY l.created_at ASC
         LIMIT 200`,
        [ctx.tenantId],
      );
      return rows.map((r) =>
        filterFields(ctx, "crm_order_line", {
          id: r.id,
          orderId: r.order_id,
          kind: r.kind,
          sku: r.sku,
          description: r.description,
          quantity: r.quantity,
          procurementStatus: r.procurement_status,
          customerId: r.customer_id,
        }),
      );
    });
  }

  async updateProcurement(
    ctx: RequestContext,
    lineId: string,
    status: "to_order" | "ordered" | "received" | "deployed",
  ) {
    return withTenant(this.pool, ctx.tenantId, async (client) => {
      const { rows } = await client.query(
        `UPDATE crm_order_lines
         SET procurement_status = $3
         WHERE tenant_id = $1 AND id = $2 AND kind IN ('hardware', 'license')
         RETURNING id, procurement_status`,
        [ctx.tenantId, lineId, status],
      );
      if (!rows[0]) throw new AppError(404, "NOT_FOUND", "Procurement line not found");
      await insertAuditLog(client, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: "orders.procurement.update",
        entityType: "crm_order_line",
        entityId: lineId,
        beforeState: null,
        afterState: { procurementStatus: status },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return { id: rows[0].id, procurementStatus: rows[0].procurement_status };
    });
  }
}

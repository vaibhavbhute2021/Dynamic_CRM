# Dynamic CRM — Inventory & Stock Ledger Specification (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Module | `inventory` (`FR-INV-01`..`07`, Phase 3) |

---

## 1. Entities & Relationships

- **Products (`products`):** `sku` (unique per tenant among live rows), `name`, `unit_of_measure`, `track_inventory` (`boolean`), `tracking_mode` (`none` | `batch` | `serial`), `avg_cost_minor`, `active`.
- **Warehouses (`warehouses`) & Locations (`warehouse_locations`):** Multi-warehouse hierarchy (e.g., `WH-MUM` → `BIN-A1`).
- **Suppliers (`suppliers`):** Vendors with GSTIN and state code.
- **Purchase Orders (`purchase_orders`, `purchase_order_lines`) & Goods Receipts (`goods_receipts`, `goods_receipt_lines`).**
- **Stock Levels (`stock_levels`):** Current `(on_hand, reserved)` per `(tenant_id, product_id, location_id)`. `available = on_hand - reserved`.
- **Stock Movements (`stock_movements`):** Append-only ledger. Runtime DB role has `UPDATE` and `DELETE` revoked.
- **Stock Reservations (`stock_reservations`):** Active holds linked to `crm_order_lines`.
- **Transfers (`stock_transfers`), Adjustments (`stock_adjustments`), Stock Counts (`stock_counts`), Reorder Rules (`reorder_rules`).**

Quantities everywhere are **`numeric(18,4)`** (never JS/SQL floating point). Valuation costs are **`bigint` integer minor units**.

---

## 2. Append-Only Ledger Invariant

Every stock quantity change MUST execute inside one `withTenant` transaction that:
1. Locks target `stock_levels` row(s) in deterministic `(product_id, location_id)` ascending order with `SELECT ... FOR UPDATE` (inserting zero-row `ON CONFLICT DO NOTHING` first if absent, then locking).
2. Inserts immutable row(s) into `stock_movements` (`qty_delta`, `unit_cost_minor`, `reason`, `source_entity`, `source_id`, `actor_user_id`).
3. Updates `stock_levels.on_hand = on_hand + qty_delta` (and `reserved` where applicable).
4. Evaluates `reorder_rules` for `(product_id, warehouse_id)` and opens/resolves `alert_incidents` (`source = 'low_stock'`).
5. Writes `audit_logs` in the same transaction.

Corrections are **reversing movements** (`reason = 'reversal'`). Existing `stock_movements` rows are never edited or deleted.

---

## 3. Concurrency & Reservation Rules

1. **Reserve (`POST /orders/:id/reserve` or line reserve):**
   - Acquires `FOR UPDATE` on `stock_levels` row for `(product_id, location_id)`.
   - Checks `available = on_hand - reserved`.
   - If `!tenant.allow_negative_stock` and `available < qtyRequested`, throws `409 CONFLICT` (`INSUFFICIENT_STOCK`).
   - Increments `stock_levels.reserved += qtyRequested` and inserts `stock_reservations` (`status = 'active'`).
   - Tested with **two concurrent transactions racing for the last `1.0000` unit**: exactly one commits and one rolls back with `409`.
2. **Fulfilment Issue:**
   - Locks `stock_levels` `FOR UPDATE`, marks `stock_reservations.status = 'fulfilled'`, decrements `reserved` and `on_hand` by `qty`, and appends `stock_movements` (`reason = 'sales_issue'`, `qty_delta = -qty`, `unit_cost_minor = product.avg_cost_minor`).

---

## 4. Valuation (Weighted Average — P0)

FIFO is deferred to P2 (`FR-INV-08`). On `goods_receipts` (`qtyIn > 0` at `receiptUnitCostMinor`):
- Let `prevQty = SUM(on_hand)` across all warehouses for `product_id` (clamped `>= 0`).
- Let `prevCost = product.avg_cost_minor`.
- New weighted average cost (rounded half-up to nearest integer minor unit):
  `newAvgCost = roundHalfUp((prevQty * prevCost + qtyIn * receiptUnitCostMinor) / (prevQty + qtyIn))`
- Update `products.avg_cost_minor = newAvgCost` inside the same receipt transaction.

---

## 5. Cross-Module Links

- **Sales Orders (`orders_billing`):** Order lines referencing inventory-tracked products create `stock_reservations` and issue stock on fulfilment.
- **Alerts (`alerts`):** When `SUM(on_hand - reserved)` in a warehouse drops to `<= reorder_rule.reorder_point`, service upserts an open `alert_incidents` row (`source = 'low_stock'`, partial unique index `(tenant_id, product_id, warehouse_id)`). Receiving stock above `reorder_point` auto-resolves the incident.

---

## 6. Nightly Integrity Reconciliation Job

`pg-boss` schedule `inventory.reconcile` runs nightly across active tenants with `inventory` enabled:
```sql
SELECT l.product_id, l.location_id, l.on_hand, COALESCE(SUM(m.qty_delta), 0) AS ledger_sum
FROM stock_levels AS l
LEFT JOIN stock_movements AS m
  ON m.tenant_id = l.tenant_id
 AND m.product_id = l.product_id
 AND m.location_id = l.location_id
GROUP BY l.product_id, l.location_id, l.on_hand
HAVING l.on_hand <> COALESCE(SUM(m.qty_delta), 0);
```
Any non-zero row emits a critical operator alert and `audit_logs` integrity anomaly event.

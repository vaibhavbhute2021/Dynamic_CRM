# Dynamic CRM — Orders, Invoicing & India GST Specification (v1.1)

| | |
| --- | --- |
| Status | Approved v1.1 Specification |
| Version | 1.1 |
| Date | 2026-12-02 (Asia/Calcutta) |
| Module | `orders_billing` (`FR-ORD-01`..`06`, Phase 3) |

---

## 1. Document Chain & State Machines

Traceable chain: **Opportunity (`crm`) → Quote (`crm_quotes`) → Sales Order (`crm_orders`) → Invoice (`crm_invoices`) → Payments (`invoice_payments`)**.

- **Quote:** `draft` → `sent` → `accepted` → `converted` (terminal) | `rejected` (terminal) | `expired` (terminal). Converting creates a `crm_orders` row referencing `quote_id`.
- **Sales Order:** Tenant-configurable via `status_definitions` (`draft`, `quoted`, `approved`, `active`, `expired`, `cancelled`). Supports `one_time`, `monthly`, `quarterly`, `annual`, `block_hours`.
- **Invoice:** `draft` → `issued` (immutable amounts/tax snapshot) → `partially_paid` → `paid` (terminal) | `void` (terminal from `draft`/`issued` with zero payments).

---

## 2. India GST Calculation Rules (`FR-ORD-04`)

All money inputs and outputs are **`bigint` integer minor units** (e.g., `100` paise = `₹1.00`, `100` cents = `$1.00`). Tax rates are **basis points** (`1800` = `18.00%`). Rounding uses **half-up** (`roundHalfUp(num, den)`).

1. **Taxable Amount Before Doc Discount:**
   `lineGross = roundHalfUp(quantity * unitPriceMinor)` (using exact decimal `numeric` scaling before rounding to integer minor unit).
   `lineNet = lineGross - lineDiscountMinor` (must be `>= 0`).
2. **Document Discount Allocation (Pro-Rata):**
   - If `docDiscount` is `percent_bps`, `docDiscountMinor = roundHalfUp(sum(lineNet) * bps, 10000)`.
   - Allocate `docDiscountMinor` across lines proportional to `lineNet` using largest-remainder distribution so `SUM(allocatedLineDocDiscount) === docDiscountMinor` exactly.
   - `taxableValueMinor = lineNet - allocatedLineDocDiscount`.
3. **Intra-State vs Inter-State Determination:**
   - **Intra-state** (`sellerStateCode === placeOfSupplyState`): split `taxRateBps` into `halfBps = taxRateBps / 2`. Compute `cgstMinor = roundHalfUp(taxableValueMinor * halfBps, 10000)` and `sgstMinor = cgstMinor`, `igstMinor = 0`. (Ensures `CGST === SGST` identically on every line.)
   - **Inter-state** (`sellerStateCode !== placeOfSupplyState`): `igstMinor = roundHalfUp(taxableValueMinor * taxRateBps, 10000)`, `cgstMinor = 0`, `sgstMinor = 0`.
4. **Line & Invoice Totals:**
   `lineTotalMinor = taxableValueMinor + cgstMinor + sgstMinor + igstMinor`.
   Invoice `grandTotalMinor = SUM(lineTotalMinor) + roundingMinor` (optional whole-rupee rounding adjustment stored explicitly in `rounding_minor`, default `0`).
5. **Multi-Currency:**
   Invoice/order stores `currency_code` and `exchange_rate_micros` (`1 unit = rate / 1_000_000` tenant base currency) at issue time for accounting summaries.

---

## 3. Worked Numeric Examples (Verified to the Minor Unit)

### Example 1 — Intra-State 18% GST (MH → MH, INR)
- Seller: `27` (MH), Place of supply: `27` (MH).
- Line 1: `qty = 2`, `unitPriceMinor = 100000` (₹1,000.00), `lineDiscountMinor = 0`, `taxRateBps = 1800` (18%).
- `taxableValueMinor = 200000`
- `cgstMinor = roundHalfUp(200000 * 900, 10000) = 18000` (₹180.00)
- `sgstMinor = 18000` (₹180.00), `igstMinor = 0`
- `lineTotalMinor = 236000` (₹2,360.00). **Grand Total = `236000` paise (₹2,360.00).**

### Example 2 — Inter-State 18% IGST (MH → KA, INR)
- Seller: `27` (MH), Place of supply: `29` (KA).
- Line 1: `qty = 5`, `unitPriceMinor = 250000` (₹2,500.00), `taxRateBps = 1800`.
- `taxableValueMinor = 1250000`
- `igstMinor = roundHalfUp(1250000 * 1800, 10000) = 225000` (₹2,250.00); `cgstMinor = 0`, `sgstMinor = 0`.
- **Grand Total = `1475000` paise (₹14,750.00).**

### Example 3 — Line Discount Before Tax (Intra-State 12% GST)
- Seller: `27`, Place of supply: `27`.
- Line 1: `qty = 3`, `unitPriceMinor = 150000`, `lineGross = 450000`, `lineDiscountMinor = 50000` (₹500.00), `taxRateBps = 1200` (12%).
- `taxableValueMinor = 450000 - 50000 = 400000` (₹4,000.00)
- `cgstMinor = roundHalfUp(400000 * 600, 10000) = 24000`, `sgstMinor = 24000`, `igstMinor = 0`.
- **Grand Total = `448000` paise (₹4,480.00).**

### Example 4 — Document-Level Discount Across Mixed Slabs (Inter-State 18% + 5%)
- Seller: `27`, Place of supply: `07` (Delhi → IGST).
- Line A (18%): `1 × 600000` (`600000`); Line B (5%): `1 × 400000` (`400000`). Pre-doc subtotal = `1000000`.
- Document discount = `100000` (₹1,000.00) allocated pro-rata: Line A = `60000`, Line B = `40000`.
- Line A: `taxableValueMinor = 540000`, `igstMinor = roundHalfUp(540000 * 1800, 10000) = 97200`, `lineTotalMinor = 637200`.
- Line B: `taxableValueMinor = 360000`, `igstMinor = roundHalfUp(360000 * 500, 10000) = 18000`, `lineTotalMinor = 378000`.
- **Subtotal = `900000`, Tax Total = `115200`, Grand Total = `1015200` paise (₹10,152.00).**

### Example 5 — Half-Up Rounding & CGST/SGST Symmetry
- Seller: `27`, Place of supply: `27`.
- Line 1: `1 × 10020` (₹100.20) at 5% GST (`500` bps → `250` bps per half).
- `cgstMinor = roundHalfUp(10020 * 250, 10000) = roundHalfUp(2505000, 10000) = 251` paise (`250.5` rounds up).
- `sgstMinor = 251` paise; `igstMinor = 0`.
- `taxTotalMinor = 502` paise; **Grand Total = `10522` paise (₹105.22).**

### Example 6 — Multi-Currency Export Invoice (USD Document, INR Base Snapshot)
- Document currency: `USD`, `exchangeRateMicros = 84500000` (`1 USD = 84.50 INR`). Export under LUT (`taxRateBps = 0`).
- Line 1: `10 × 15000` cents (`$150.00`) = `150000` cents (`$1,500.00`).
- `cgstMinor = 0`, `sgstMinor = 0`, `igstMinor = 0`.
- **Document Grand Total = `150000` cents (`$1,500.00`).**
- **Base INR Equivalent (reporting snapshot):** `roundHalfUp(150000 * 84500000, 1000000) = 12675000` paise (₹1,26,750.00).

---

## 4. Payments & PDF Output

- Recording a payment (`POST /invoices/:id/payments`) locks the `crm_invoices` row `FOR UPDATE`, verifies `amountPaidMinor + paymentMinor <= grandTotalMinor`, inserts `invoice_payments`, updates `amount_paid_minor`, transitions invoice status (`partially_paid` or `paid`), and writes `audit_logs`.
- Invoice PDF generation passes invoice + customer + custom fields through `filterFields(ctx, 'crm_invoices', row)` so hidden internal fields never appear on rendered PDFs.

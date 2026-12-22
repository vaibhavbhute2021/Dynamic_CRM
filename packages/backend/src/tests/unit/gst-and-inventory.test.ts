import assert from "node:assert/strict";
import test from "node:test";
import { qtyToTenThousandths, tenThousandthsToDecimal } from "../../modules/inventory/inventory.service.js";
import { calculateDocumentGst, decimalQtyToMicros } from "../../modules/orders-billing/gst-calculator.js";

test("ord.gst_six_worked_examples: verifies all 6 numeric examples from docs/09_ORDERS_TAX.md to the minor unit", async (t) => {
  await t.test("Example 1: Intra-State 18% GST (MH -> MH, INR)", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: "27",
      discount: { type: "none", value: 0n },
      lines: [
        {
          quantityMicros: decimalQtyToMicros("2"),
          unitPriceMinor: 100000n,
          lineDiscountMinor: 0n,
          taxRateBps: 1800,
        },
      ],
    });
    assert.equal(res.supplyKind, "intra_state");
    assert.equal(res.lines[0]?.taxableValueMinor, 200000n);
    assert.equal(res.cgstTotalMinor, 18000n);
    assert.equal(res.sgstTotalMinor, 18000n);
    assert.equal(res.igstTotalMinor, 0n);
    assert.equal(res.grandTotalMinor, 236000n);
  });

  await t.test("Example 2: Inter-State 18% IGST (MH -> KA, INR)", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: "29",
      discount: { type: "none", value: 0n },
      lines: [
        {
          quantityMicros: decimalQtyToMicros("5"),
          unitPriceMinor: 250000n,
          lineDiscountMinor: 0n,
          taxRateBps: 1800,
        },
      ],
    });
    assert.equal(res.supplyKind, "inter_state");
    assert.equal(res.lines[0]?.taxableValueMinor, 1250000n);
    assert.equal(res.igstTotalMinor, 225000n);
    assert.equal(res.cgstTotalMinor, 0n);
    assert.equal(res.sgstTotalMinor, 0n);
    assert.equal(res.grandTotalMinor, 1475000n);
  });

  await t.test("Example 3: Line Discount Before Tax (Intra-State 12% GST)", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: "27",
      discount: { type: "none", value: 0n },
      lines: [
        {
          quantityMicros: decimalQtyToMicros("3"),
          unitPriceMinor: 150000n,
          lineDiscountMinor: 50000n,
          taxRateBps: 1200,
        },
      ],
    });
    assert.equal(res.lines[0]?.taxableValueMinor, 400000n);
    assert.equal(res.cgstTotalMinor, 24000n);
    assert.equal(res.sgstTotalMinor, 24000n);
    assert.equal(res.igstTotalMinor, 0n);
    assert.equal(res.grandTotalMinor, 448000n);
  });

  await t.test("Example 4: Document-Level Discount Across Mixed Slabs (Inter-State 18% + 5%)", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: "07",
      discount: { type: "fixed_minor", value: 100000n },
      lines: [
        {
          quantityMicros: decimalQtyToMicros("1"),
          unitPriceMinor: 600000n,
          lineDiscountMinor: 0n,
          taxRateBps: 1800,
        },
        {
          quantityMicros: decimalQtyToMicros("1"),
          unitPriceMinor: 400000n,
          lineDiscountMinor: 0n,
          taxRateBps: 500,
        },
      ],
    });
    assert.equal(res.lines[0]?.taxableValueMinor, 540000n);
    assert.equal(res.lines[0]?.igstMinor, 97200n);
    assert.equal(res.lines[1]?.taxableValueMinor, 360000n);
    assert.equal(res.lines[1]?.igstMinor, 18000n);
    assert.equal(res.subtotalMinor, 900000n);
    assert.equal(res.taxTotalMinor, 115200n);
    assert.equal(res.grandTotalMinor, 1015200n);
  });

  await t.test("Example 5: Half-Up Rounding & CGST/SGST Symmetry", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: "27",
      discount: { type: "none", value: 0n },
      lines: [
        {
          quantityMicros: decimalQtyToMicros("1"),
          unitPriceMinor: 10020n,
          lineDiscountMinor: 0n,
          taxRateBps: 500,
        },
      ],
    });
    assert.equal(res.cgstTotalMinor, 251n);
    assert.equal(res.sgstTotalMinor, 251n);
    assert.equal(res.igstTotalMinor, 0n);
    assert.equal(res.taxTotalMinor, 502n);
    assert.equal(res.grandTotalMinor, 10522n);
  });

  await t.test("Example 6: Multi-Currency Export Invoice (USD Document, INR Base Snapshot)", () => {
    const res = calculateDocumentGst({
      sellerStateCode: "27",
      placeOfSupplyState: null,
      discount: { type: "none", value: 0n },
      exchangeRateMicros: 84500000n,
      lines: [
        {
          quantityMicros: decimalQtyToMicros("10"),
          unitPriceMinor: 15000n,
          lineDiscountMinor: 0n,
          taxRateBps: 0,
        },
      ],
    });
    assert.equal(res.cgstTotalMinor, 0n);
    assert.equal(res.sgstTotalMinor, 0n);
    assert.equal(res.igstTotalMinor, 0n);
    assert.equal(res.grandTotalMinor, 150000n);
    assert.equal(res.baseCurrencyGrandTotalMinor, 12675000n);
  });
});

test("inventory quantity ten-thousandths conversion round-trip", () => {
  assert.equal(qtyToTenThousandths("12.3456"), 123456n);
  assert.equal(qtyToTenThousandths("-1.5"), -15000n);
  assert.equal(tenThousandthsToDecimal(123456n), "12.3456");
  assert.equal(tenThousandthsToDecimal(-15000n), "-1.5000");
});

import { roundHalfUp, type GstLineComputed, type GstLineInput } from "@dynamic-crm/shared-types";

export interface DocumentDiscountInput {
  type: "none" | "percent_bps" | "fixed_minor";
  value: bigint;
}

export interface DocumentGstInput {
  sellerStateCode: string | null;
  placeOfSupplyState: string | null;
  lines: readonly GstLineInput[];
  discount: DocumentDiscountInput;
  roundingMinor?: bigint;
  exchangeRateMicros?: bigint;
}

export interface DocumentGstResult {
  supplyKind: "intra_state" | "inter_state";
  lines: GstLineComputed[];
  subtotalMinor: bigint;
  discountTotalMinor: bigint;
  cgstTotalMinor: bigint;
  sgstTotalMinor: bigint;
  igstTotalMinor: bigint;
  taxTotalMinor: bigint;
  roundingMinor: bigint;
  grandTotalMinor: bigint;
  baseCurrencyGrandTotalMinor: bigint;
}

/**
 * Deterministic India GST calculator in bigint integer minor units (docs/09_ORDERS_TAX.md).
 */
export function calculateDocumentGst(input: DocumentGstInput): DocumentGstResult {
  const isIntraState =
    input.sellerStateCode !== null &&
    input.placeOfSupplyState !== null &&
    input.sellerStateCode.toUpperCase() === input.placeOfSupplyState.toUpperCase();

  const lineNets = input.lines.map((line) => {
    const gross = roundHalfUp(line.quantityMicros * line.unitPriceMinor, 10_000n);
    const net = gross - line.lineDiscountMinor;
    if (net < 0n) {
      throw new Error("Line discount cannot exceed line gross amount");
    }
    return net;
  });

  const preDocSubtotal = lineNets.reduce((acc, v) => acc + v, 0n);

  let docDiscountMinor = 0n;
  if (input.discount.type === "percent_bps") {
    docDiscountMinor = roundHalfUp(preDocSubtotal * input.discount.value, 10_000n);
  } else if (input.discount.type === "fixed_minor") {
    docDiscountMinor = input.discount.value;
  }
  if (docDiscountMinor > preDocSubtotal) {
    throw new Error("Document discount cannot exceed subtotal");
  }

  // Largest-remainder pro-rata allocation across lines
  const allocatedDiscounts = new Array<bigint>(lineNets.length).fill(0n);
  if (docDiscountMinor > 0n && preDocSubtotal > 0n) {
    const remainders: Array<{ index: number; rem: bigint }> = [];
    let sumAllocated = 0n;
    for (let i = 0; i < lineNets.length; i++) {
      const exactNum = docDiscountMinor * lineNets[i]!;
      const floorShare = exactNum / preDocSubtotal;
      allocatedDiscounts[i] = floorShare;
      sumAllocated += floorShare;
      remainders.push({ index: i, rem: exactNum % preDocSubtotal });
    }
    let leftover = docDiscountMinor - sumAllocated;
    remainders.sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.index - b.index));
    for (let i = 0; i < remainders.length && leftover > 0n; i++) {
      allocatedDiscounts[remainders[i]!.index]! += 1n;
      leftover -= 1n;
    }
  }

  let subtotalMinor = 0n;
  let cgstTotalMinor = 0n;
  let sgstTotalMinor = 0n;
  let igstTotalMinor = 0n;
  const computedLines: GstLineComputed[] = [];

  for (let i = 0; i < input.lines.length; i++) {
    const line = input.lines[i]!;
    const taxableValueMinor = lineNets[i]! - allocatedDiscounts[i]!;
    const bps = BigInt(line.taxRateBps);

    let cgstMinor = 0n;
    let sgstMinor = 0n;
    let igstMinor = 0n;

    if (isIntraState) {
      const halfBps = bps / 2n;
      cgstMinor = roundHalfUp(taxableValueMinor * halfBps, 10_000n);
      sgstMinor = cgstMinor;
    } else {
      igstMinor = roundHalfUp(taxableValueMinor * bps, 10_000n);
    }

    const lineTotalMinor = taxableValueMinor + cgstMinor + sgstMinor + igstMinor;
    subtotalMinor += taxableValueMinor;
    cgstTotalMinor += cgstMinor;
    sgstTotalMinor += sgstMinor;
    igstTotalMinor += igstMinor;

    computedLines.push({
      taxableValueMinor,
      cgstMinor,
      sgstMinor,
      igstMinor,
      lineTotalMinor,
    });
  }

  const taxTotalMinor = cgstTotalMinor + sgstTotalMinor + igstTotalMinor;
  const roundingMinor = input.roundingMinor ?? 0n;
  const grandTotalMinor = subtotalMinor + taxTotalMinor + roundingMinor;
  const exchangeRateMicros = input.exchangeRateMicros ?? 1_000_000n;
  const baseCurrencyGrandTotalMinor = roundHalfUp(grandTotalMinor * exchangeRateMicros, 1_000_000n);

  return {
    supplyKind: isIntraState ? "intra_state" : "inter_state",
    lines: computedLines,
    subtotalMinor,
    discountTotalMinor: docDiscountMinor,
    cgstTotalMinor,
    sgstTotalMinor,
    igstTotalMinor,
    taxTotalMinor,
    roundingMinor,
    grandTotalMinor,
    baseCurrencyGrandTotalMinor,
  };
}

export function decimalQtyToMicros(qty: string | number): bigint {
  const str = typeof qty === "number" ? qty.toFixed(4) : qty.trim();
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(str);
  if (!match) {
    throw new Error(`Invalid quantity: ${qty}`);
  }
  const whole = BigInt(match[1]!);
  const frac = (match[2] ?? "").padEnd(4, "0");
  return whole * 10_000n + BigInt(frac);
}

export type GstSupplyKind = "intra_state" | "inter_state";

export interface GstLineInput {
  quantityMicros: bigint; // quantity * 10000 for 4-decimal numeric(18,4) precision
  unitPriceMinor: bigint;
  lineDiscountMinor: bigint;
  taxRateBps: number;
}

export interface GstLineComputed {
  taxableValueMinor: bigint;
  cgstMinor: bigint;
  sgstMinor: bigint;
  igstMinor: bigint;
  lineTotalMinor: bigint;
}

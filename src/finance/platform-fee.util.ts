/** Platform fee in whole rupees: gross * bps / 10000, rounded, never below Rs 1 (Cashfree's minimum order). */
export function platformFeeAmount(grossRupees: number, bps: number): number {
  if (!Number.isFinite(grossRupees) || grossRupees <= 0) return 0;
  return Math.max(1, Math.round((grossRupees * bps) / 10_000));
}

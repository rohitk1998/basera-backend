export type PricingRow = {
  daily_rate: number;
  weekly_price: number | null;
  monthly_price: number | null;
  security_deposit: number | null;
  electricity_mode: 'included' | 'per_unit' | 'flat' | null;
  electricity_charge: number | null;
  cleaning_charge: number | null;
  extra_guest_fee: number | null;
  included_guests: number | null;
  utilities_included: string[];
  buffer_days: number;
};

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

/** Flattens the zod-validated property into the typed listing pricing columns. Money stays integer rupees. */
export function toPricingRow(p: Record<string, any>): PricingRow {
  return {
    daily_rate: Math.round(Number(p.dailyBaseRate)),
    weekly_price: n(p.weeklyPrice),
    monthly_price: n(p.monthlyPrice),
    security_deposit: n(p.securityDeposit),
    electricity_mode: p.electricityMode ?? null,
    electricity_charge: n(p.electricityCharge),
    cleaning_charge: n(p.cleaningCharge),
    extra_guest_fee: n(p.extraGuestFee),
    included_guests: n(p.includedGuests),
    utilities_included: Array.isArray(p.utilitiesIncluded) ? p.utilitiesIncluded : [],
    buffer_days: n(p.bufferDays) ?? 0,
  };
}

export const UPDATE_PRICING_SQL = `
UPDATE listings SET
  daily_rate = $2, weekly_price = $3, monthly_price = $4, security_deposit = $5,
  electricity_mode = $6, electricity_charge = $7, cleaning_charge = $8,
  extra_guest_fee = $9, included_guests = $10, utilities_included = $11,
  buffer_days = $12, pricing_updated_at = now()
WHERE id = $1`;

export function pricingParams(listingId: string, r: PricingRow): unknown[] {
  return [
    listingId, r.daily_rate, r.weekly_price, r.monthly_price, r.security_deposit, r.electricity_mode,
    r.electricity_charge, r.cleaning_charge, r.extra_guest_fee, r.included_guests, r.utilities_included, r.buffer_days,
  ];
}

/** Juno's fee on a credit purchase, in percent. A founder decision (PRD, Money). */
export const PURCHASE_FEE_PERCENT = 8;

/** One US dollar in micro-dollars, the ledger's unit. */
export const MICRO_PER_DOLLAR = 1_000_000;

/** A purchase in cents split into what is credited, the fee, and the net, in micro-dollars. */
export function splitPurchase(cents: number): { gross: number; fee: number; net: number } {
  const gross = cents * 10_000;
  const fee = Math.round((gross * PURCHASE_FEE_PERCENT) / 100);
  return { gross, fee, net: gross - fee };
}

/** A provider cost in dollars as micro-dollars. */
export function costToMicro(cost: number): number {
  return Math.round(cost * MICRO_PER_DOLLAR);
}

export function microToDollars(micro: number): number {
  return micro / MICRO_PER_DOLLAR;
}

/** Juno's fee on a credit purchase, in percent. A founder decision (PRD, Money). */
export const PURCHASE_FEE_PERCENT = 8;

/**
 * Dollars to micro-dollars is the server's conversion, so a usage row and the
 * session's own usage round each call the same way.
 */
export { MICRO_PER_DOLLAR, costToMicro, microToDollars } from "@rally/server";

/** A purchase in cents split into what is credited, the fee, and the net, in micro-dollars. */
export function splitPurchase(cents: number): { gross: number; fee: number; net: number } {
  const gross = cents * 10_000;
  const fee = Math.round((gross * PURCHASE_FEE_PERCENT) / 100);
  return { gross, fee, net: gross - fee };
}

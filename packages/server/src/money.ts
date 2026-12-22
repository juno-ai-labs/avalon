/** One US dollar in micro-dollars: the unit every amount that is stored or compared is kept in. */
export const MICRO_PER_DOLLAR = 1_000_000;

/**
 * A dollar amount, such as a provider's cost for one call or a session's
 * budget, as whole micro-dollars, rounded to the nearest (`Math.round`, so a
 * half rounds up). The one place dollars become micro-dollars: a session's
 * usage and the hosted platform's ledger both convert each call with it, so a
 * session's total is the sum of what its calls were debited.
 */
export function costToMicro(dollars: number): number {
  return Math.round(dollars * MICRO_PER_DOLLAR);
}

/** Micro-dollars as dollars, for the wire. */
export function microToDollars(micro: number): number {
  return micro / MICRO_PER_DOLLAR;
}

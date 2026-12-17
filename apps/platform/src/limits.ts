/**
 * The hosted platform's limits on accounts and requests. The first four are
 * founder decisions (2026-12-17, the launch blockers); the last two are open
 * per docs/adding-security-defensive-and-other-limits.md, their numbers the
 * team's to set.
 */

/** A console password has at least this many characters. Founder decision. */
export const MIN_PASSWORD_LENGTH = 12;

/** A console sign-in ends this long after it began. Founder decision. */
export const CONSOLE_SIGN_IN_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * At most this many sign-ups from one client address in `SIGNUP_WINDOW_MS`.
 * Founder decision. Without it one script makes accounts without end, each
 * a free sign-in and a mailed link from Juno's domain. An attempt counts once
 * it reaches the database, including one whose email is taken.
 */
export const SIGNUPS_PER_ADDRESS = 5;
export const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

/**
 * At most this many API requests in flight per account. Founder decision.
 * Without it one account's key can hold as many model calls open at once as
 * it sends, each spending credit the balance check let through. A request
 * past it gets 429 `too_many_requests_in_flight` before any work.
 */
export const REQUESTS_IN_FLIGHT = 20;

/**
 * OPEN. When a request's hold counts as abandoned. A hold is given back when
 * the request's work settles; one whose isolate died first (a deploy, a
 * crash) is never given back, and an account that collects
 * `REQUESTS_IN_FLIGHT` of them is refused until this passes or someone clears
 * `rally_balances.holds`. The number should exceed the longest request the
 * team expects, a streamed turn included. Open: no hold is ever abandoned.
 */
export const HOLD_ABANDONED_MS = Number.POSITIVE_INFINITY;

/**
 * OPEN. How long a mailed link (confirm email, reset password) works after
 * it is sent. Each is single use, and a reset deletes the account's other
 * reset links, but an unused one in a mailbox read later still works. Open:
 * a link works until it is used.
 */
export const EMAIL_LINK_MS = Number.POSITIVE_INFINITY;

/** A duration for SQL: null when open, so the query skips the comparison. */
export function sqlDuration(ms: number): number | null {
  return Number.isFinite(ms) ? ms : null;
}

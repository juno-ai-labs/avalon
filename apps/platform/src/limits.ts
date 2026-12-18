/**
 * The hosted platform's limits on accounts and requests, each a founder
 * decision (2026-12-17, the launch blockers).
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
 * When a request's hold counts as abandoned. Founder decision. A hold is
 * given back when the request's work settles; one whose isolate died first
 * (a deploy, a crash) never is, and without this an account that collected
 * `REQUESTS_IN_FLIGHT` of them would be refused for good. A request still
 * running past it stops counting toward `REQUESTS_IN_FLIGHT`, so the cap
 * bounds requests younger than this.
 */
export const HOLD_ABANDONED_MS = 30 * 1000;

/**
 * How long a mailed link (confirm email, reset password) works after it is
 * sent. Founder decision. Each is also single use, and a reset deletes the
 * account's other reset links; this ends an unused one left in a mailbox.
 */
export const EMAIL_LINK_MS = 60 * 60 * 1000;

/**
 * At most one confirm-email and one reset-password email to an account in
 * this long. Founder decision (2026-12-18). Without it anyone who knows an
 * address can fill its mailbox from Juno's domain with reset mail, and a
 * signed-in script can do the same with confirm mail. Each kind keeps its own
 * clock, so a confirm email sent at sign-up does not hold up a reset.
 */
export const EMAIL_GAP_MS = 20 * 60 * 1000;

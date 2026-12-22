/**
 * The hosted platform's limits on accounts and requests, each a founder
 * decision (2026-12-17, the launch blockers).
 */

/** A console sign-in ends this long after it began. Founder decision. */
export const CONSOLE_SIGN_IN_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * At most this many sign-ups from one client address in `SIGNUP_WINDOW_MS`.
 * Founder decision. Without it one script mails links from Juno's domain to
 * strangers without end. A sign-up counts when a sign-in is asked for an
 * email that has no account, since that is what sends the mail.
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
 * How long a sign-in lasts from its request: the mailed link and the code it
 * may show both stop working then. Founder decision. Each sign-in also
 * finishes once; this ends an unused one left in a mailbox.
 */
export const EMAIL_LINK_MS = 60 * 60 * 1000;

/**
 * At most this many sign-in emails to one address, asked for from one client
 * address, in `SIGN_IN_EMAIL_WINDOW_MS`. Founder decision (2026-12-22).
 * Without it anyone who knows an address can fill its mailbox from Juno's
 * domain. It counts the two addresses together because a count on the mailbox
 * alone would let a stranger use it up and lock its owner out.
 */
export const SIGN_IN_EMAILS_PER_REQUESTER = 5;
export const SIGN_IN_EMAIL_WINDOW_MS = 60 * 60 * 1000;

/**
 * At most this many codes tried on one sign-in, the right one included.
 * Founder decision (2026-12-22). Without it someone who asks for a sign-in to
 * another person's email, and whose link that person has show its code, can
 * try all 1,000,000 codes. After the last wrong one the sign-in has ended.
 */
export const CODE_GUESSES = 5;

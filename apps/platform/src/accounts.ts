import type { Db } from "@rally/server/postgres";
import {
  CODE_GUESSES,
  CONSOLE_SIGN_IN_MS,
  EMAIL_LINK_MS,
  HOLD_ABANDONED_MS,
  REQUESTS_IN_FLIGHT,
  SIGNUPS_PER_ADDRESS,
  SIGNUP_WINDOW_MS,
  SIGN_IN_EMAILS_PER_REQUESTER,
  SIGN_IN_EMAIL_WINDOW_MS,
} from "./limits";
import { costToMicro, splitPurchase } from "./money";
import { codeFor, randomId, randomToken, sha256Hex } from "./secrets";

export interface KeyView {
  id: string;
  name: string;
  hint: string;
  created_at: number;
  revoked_at: number | null;
}

export interface LedgerView {
  id: number;
  kind: string;
  amount_micro: number;
  reference: string;
  detail: Record<string, unknown>;
  created_at: number;
}

/** What each order of the console's activity sorts by. A debit is negative, so cost is its opposite. */
const ACTIVITY_SORTS = {
  time: "created_at",
  cost: "-amount_micro",
  input: "coalesce((detail ->> 'input_tokens')::numeric, 0)",
  output: "coalesce((detail ->> 'output_tokens')::numeric, 0)",
};

/** Which model calls to list, in what order, and which page of them. An absent filter matches every call. */
export interface ActivityQuery {
  model?: string | undefined;
  kind?: string | undefined;
  keyId?: string | undefined;
  /** Milliseconds since the epoch: from `since`, up to but not including `until`. */
  since?: number | undefined;
  until?: number | undefined;
  sort: keyof typeof ACTIVITY_SORTS;
  order: "asc" | "desc";
  page: number;
}

export interface ActivityView {
  calls: LedgerView[];
  /** The page answered: the last one when the query asked for a later one. */
  page: number;
  /** How many calls match, and the sum of their ledger rows, on every page. */
  count: number;
  totalMicro: number;
  /** Every model the account has called, whatever the filters. */
  models: string[];
}

/** A finished sign-in: the console token, and whether it made the account. */
export interface SignedIn {
  token: string;
  created: boolean;
}

/**
 * An upsert that takes one of `max` slots in the last `windowMs` for `key`,
 * returning a row only when it got one. Its condition is re-read under the
 * row's lock, so attempts at once cannot all pass. Each argument is SQL.
 */
function windowSlot(key: string, now: string, windowMs: string, max: string, when: string): string {
  const live = `array(SELECT s FROM unnest(w.stamps) s WHERE s > ${now}::bigint - ${windowMs}::bigint)`;
  return `INSERT INTO rally_signup_windows AS w (address_hash, stamps) SELECT ${key}, ARRAY[${now}::bigint] WHERE ${when}
    ON CONFLICT (address_hash) DO UPDATE SET stamps = ${live} || ${now}::bigint WHERE cardinality(${live}) < ${max}::int
    RETURNING 1`;
}

/**
 * What an address-based limit counts: an IPv4 address whole, and an IPv6
 * address by its /64, the smallest network one is given (RFC 4291), because
 * a single host there can send from any of its 2^64 addresses.
 */
function network(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head === "" ? [] : head.split(":");
  if (tail !== undefined) {
    const after = tail === "" ? [] : tail.split(":");
    groups.push(...Array<string>(8 - groups.length - after.length).fill("0"), ...after);
  }
  return groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(":");
}

/** The hosted platform's accounts, keys and ledger, over the same Postgres as the store. */
export class Accounts {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /**
   * Starts a sign-in for an email, whether or not it has an account: a link
   * for the mailbox, tied to a secret held by the browser that asked, which
   * may pass the one it already has. A secret belongs to one email: passed for
   * another, it is answered with a new one, so a secret someone planted in a
   * browser cannot sign it in to their account. With a client address, an email with no
   * account first takes one of the address's sign-ups, and then the mail is
   * counted; a full window writes no sign-in. The same statement deletes
   * sign-ins and windows too old to matter, skipping a window another request
   * holds so that two of these cannot wait on each other.
   */
  async startSignIn(
    email: string,
    address: string | null,
    held?: string,
  ): Promise<{ request: string; link: string; expiresAt: number } | "too_many_sign_in_emails" | "too_many_signups"> {
    const link = randomToken("rl_");
    const issued = randomToken("rq_");
    const now = this.now();
    const from = address === null ? null : network(address);
    const [heldHash, issuedHash, linkHash, addressHash, mailHash] = await Promise.all([
      held === undefined ? null : sha256Hex(held),
      sha256Hex(issued),
      sha256Hex(link),
      from === null ? null : sha256Hex(from),
      from === null ? null : sha256Hex(`${from} ${email}`),
    ]);
    const [row] = await this.db.run((query) =>
      query<{ mail: boolean; signup: boolean; kept: boolean }>(
        `WITH expired AS (DELETE FROM rally_sign_ins WHERE created_at <= $4::bigint - $5::bigint),
         stale AS (
           DELETE FROM rally_signup_windows WHERE address_hash IN (
             SELECT address_hash FROM rally_signup_windows
             WHERE stamps[cardinality(stamps)] <= $4::bigint - greatest($7::bigint, $10::bigint)
               AND address_hash IS DISTINCT FROM $6 AND address_hash IS DISTINCT FROM $9
             FOR UPDATE SKIP LOCKED)),
         fresh AS (SELECT 1 WHERE $9::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rally_accounts WHERE email = $3)),
         signup_slot AS (${windowSlot("$9", "$4", "$10", "$11", "EXISTS (SELECT 1 FROM fresh)")}),
         signup AS (SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM fresh) OR EXISTS (SELECT 1 FROM signup_slot)),
         mail_slot AS (${windowSlot("$6", "$4", "$7", "$8", "$6::text IS NOT NULL AND EXISTS (SELECT 1 FROM signup)")}),
         mail AS (SELECT 1 FROM signup WHERE $6::text IS NULL OR EXISTS (SELECT 1 FROM mail_slot)),
         kept AS (SELECT 1 WHERE $1::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rally_sign_ins WHERE request_hash = $1 AND email <> $3)),
         started AS (
           INSERT INTO rally_sign_ins (request_hash, link_hash, email, created_at)
           SELECT CASE WHEN EXISTS (SELECT 1 FROM kept) THEN $1 ELSE $12 END, $2, $3, $4 FROM mail)
         SELECT EXISTS (SELECT 1 FROM mail) AS mail, EXISTS (SELECT 1 FROM signup) AS signup, EXISTS (SELECT 1 FROM kept) AS kept`,
        [heldHash, linkHash, email, now, EMAIL_LINK_MS, mailHash, SIGN_IN_EMAIL_WINDOW_MS, SIGN_IN_EMAILS_PER_REQUESTER, addressHash, SIGNUP_WINDOW_MS, SIGNUPS_PER_ADDRESS, issuedHash],
      ),
    );
    if (!row!.signup) return "too_many_signups";
    if (!row!.mail) return "too_many_sign_in_emails";
    return { request: row!.kept ? held! : issued, link, expiresAt: now + EMAIL_LINK_MS };
  }

  /**
   * Opens a mailed link. With the secret of the browser that asked, this
   * finishes the sign-in. Without it, it writes nothing and answers that the
   * link still works, to finish `elsewhere` with `showCode`. Null when the
   * link is unknown, used or too old, or its sign-in is out of guesses.
   */
  async openLink(link: string, request: string | undefined): Promise<SignedIn | { elsewhere: true } | null> {
    const linkHash = await sha256Hex(link);
    if (request !== undefined) {
      const { signedIn } = await this.finishSignIn(
        `UPDATE rally_sign_ins SET used_at = $3
         WHERE link_hash = $5 AND request_hash = $6 AND used_at IS NULL AND code_guesses < $7::int AND created_at > $3::bigint - $4::bigint
         RETURNING email, true AS matched, false AS open`,
        [linkHash, await sha256Hex(request), CODE_GUESSES],
      );
      if (signedIn) return signedIn;
    }
    const live = await this.db.run((query) =>
      query(
        `SELECT 1 FROM rally_sign_ins WHERE link_hash = $1 AND used_at IS NULL AND code_guesses < $4::int AND created_at > $2::bigint - $3::bigint`,
        [linkHash, this.now(), EMAIL_LINK_MS, CODE_GUESSES],
      ),
    );
    return live.length > 0 ? { elsewhere: true } : null;
  }

  /**
   * The code to type into the browser that asked, the same one each time. It
   * works from now on and not before, so call this when a person asks to see
   * it and never because a page loaded: a mail scanner loads pages, and a
   * stranger can ask for as many links as they have client addresses, each
   * with `CODE_GUESSES` tries at a code that works. Null as for `openLink`.
   */
  async showCode(link: string): Promise<string | null> {
    const code = await codeFor(link);
    const shown = await this.db.run(async (query) =>
      query(
        `UPDATE rally_sign_ins SET code = $2
         WHERE link_hash = $1 AND used_at IS NULL AND code_guesses < $5::int AND created_at > $3::bigint - $4::bigint RETURNING 1`,
        [await sha256Hex(link), code, this.now(), EMAIL_LINK_MS, CODE_GUESSES],
      ),
    );
    return shown.length > 0 ? code : null;
  }

  /**
   * Finishes a sign-in with the code its link showed in another browser. A
   * guess counts against every live link the browser asked for, in the update
   * that checks it, so guesses at once cannot pass `CODE_GUESSES`. `ended`
   * when none of them can take another guess.
   */
  async enterCode(request: string, code: string): Promise<SignedIn | "wrong" | "ended"> {
    const { signedIn, open } = await this.finishSignIn(
      `UPDATE rally_sign_ins SET code_guesses = code_guesses + 1, used_at = CASE WHEN code = $6 THEN $3::bigint END
       WHERE request_hash = $5 AND used_at IS NULL AND code_guesses < $7::int AND created_at > $3::bigint - $4::bigint
       RETURNING email, used_at IS NOT NULL AS matched, code_guesses < $7::int AS open`,
      [await sha256Hex(request), code, CODE_GUESSES],
    );
    return signedIn ?? (open ? "wrong" : "ended");
  }

  /**
   * Runs `tried`, an update of sign-ins, and in the same statement signs in
   * the email of the one it matched: makes the account and its balance when
   * the email has none, and confirms the email, which the link reached. An
   * account whose email was unconfirmed until now also loses its keys and
   * sign-ins: whoever made them, back when a password was enough, may not own
   * the address. The sort reads all of `tried` first, so sign-ins are always
   * locked before the account and two of these cannot wait on each other.
   * `tried` numbers its own parameters from $5, and `open` says whether any
   * can take another guess.
   */
  private async finishSignIn(tried: string, params: unknown[]): Promise<{ signedIn: SignedIn | null; open: boolean }> {
    const token = randomToken("rc_");
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string | null; created: boolean; open: boolean }>(
        `WITH tried AS (${tried}),
         used AS (SELECT email FROM tried WHERE matched ORDER BY email LIMIT 1),
         unconfirmed AS (SELECT id FROM rally_accounts WHERE email = (SELECT email FROM used) AND email_verified_at IS NULL),
         account AS (
           INSERT INTO rally_accounts (id, email, created_at, email_verified_at) SELECT $2, email, $3, $3 FROM used
           ON CONFLICT (email) DO UPDATE SET email_verified_at = coalesce(rally_accounts.email_verified_at, excluded.email_verified_at)
           RETURNING id),
         balance AS (INSERT INTO rally_balances (account_id) SELECT id FROM account WHERE id = $2),
         keys_revoked AS (
           UPDATE rally_api_keys SET revoked_at = $3 WHERE account_id = (SELECT id FROM unconfirmed) AND revoked_at IS NULL),
         signed_out AS (DELETE FROM rally_console_tokens WHERE account_id = (SELECT id FROM unconfirmed)),
         signed_in AS (INSERT INTO rally_console_tokens (token_hash, account_id, created_at) SELECT $1, id, $3 FROM account)
         SELECT (SELECT id FROM account) AS id, EXISTS (SELECT 1 FROM account WHERE id = $2) AS created,
                EXISTS (SELECT 1 FROM tried WHERE open) AS open`,
        [tokenHash, randomId("acct"), this.now(), EMAIL_LINK_MS, ...params],
      ),
    );
    return { signedIn: row!.id ? { token, created: row!.created } : null, open: row!.open };
  }

  async signOut(token: string): Promise<void> {
    const tokenHash = await sha256Hex(token);
    await this.db.run((query) => query(`DELETE FROM rally_console_tokens WHERE token_hash = $1`, [tokenHash]));
  }

  /**
   * Ends every console sign-in of an account, and every one under way for its
   * email, for an owner who thinks someone else has one or was given a code.
   */
  async signOutEverywhere(accountId: string): Promise<void> {
    await this.db.run((query) =>
      query(
        `WITH under_way AS (DELETE FROM rally_sign_ins WHERE email = (SELECT email FROM rally_accounts WHERE id = $1))
         DELETE FROM rally_console_tokens WHERE account_id = $1`,
        [accountId],
      ),
    );
  }

  /**
   * The signed-in account, or null when the token is unknown, signed out or
   * older than `CONSOLE_SIGN_IN_MS`, or its account's email is unconfirmed.
   */
  async consoleAccount(token: string): Promise<{ accountId: string; email: string } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string }>(
        `SELECT a.id, a.email FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
         WHERE t.token_hash = $1 AND t.created_at > $2 AND a.email_verified_at IS NOT NULL`,
        [tokenHash, this.now() - CONSOLE_SIGN_IN_MS],
      ),
    );
    return row ? { accountId: row.id, email: row.email } : null;
  }

  /**
   * The key check, in one statement: the key's account and balance, and,
   * when the balance is above zero and the account has fewer than
   * `REQUESTS_IN_FLIGHT` holds, a new hold `holdId`. The update re-reads the
   * balance row under its lock, so requests at once cannot all take the last
   * hold. Null when the key is unknown or revoked.
   */
  async holdForRequest(key: string, holdId: string): Promise<{ accountId: string; keyId: string; balanceMicro: number; held: boolean } | null> {
    const keyHash = await sha256Hex(key);
    const live = `(SELECT coalesce(jsonb_object_agg(h.key, h.value), '{}'::jsonb) FROM jsonb_each(b.holds) h
                   WHERE h.value::bigint > $3::bigint - $5::bigint)`;
    const [row] = await this.db.run((query) =>
      query<{ id: string; account_id: string; balance_micro: number; held: boolean }>(
        `WITH key AS (SELECT id, account_id FROM rally_api_keys WHERE key_hash = $1 AND revoked_at IS NULL),
         held AS (
           UPDATE rally_balances b SET holds = ${live} || jsonb_build_object($2::text, $3::bigint)
           FROM key WHERE b.account_id = key.account_id AND b.balance_micro > 0
             AND (SELECT count(*) FROM jsonb_object_keys(${live})) < $4::int
           RETURNING b.account_id)
         SELECT key.id, key.account_id, b.balance_micro, EXISTS (SELECT 1 FROM held) AS held
         FROM key JOIN rally_balances b ON b.account_id = key.account_id`,
        [keyHash, holdId, this.now(), REQUESTS_IN_FLIGHT, HOLD_ABANDONED_MS],
      ),
    );
    return row ? { accountId: row.account_id, keyId: row.id, balanceMicro: row.balance_micro, held: row.held } : null;
  }

  /** Gives a request's hold back. */
  async releaseHold(accountId: string, holdId: string): Promise<void> {
    await this.db.run((query) => query(`UPDATE rally_balances SET holds = holds - $2 WHERE account_id = $1`, [accountId, holdId]));
  }

  /** Creates a key. The key itself is returned once and never stored. */
  async createKey(accountId: string, name: string): Promise<{ key: string; view: KeyView }> {
    const key = randomToken("rk_live_");
    const view: KeyView = { id: randomId("key"), name, hint: key.slice(-4), created_at: this.now(), revoked_at: null };
    const keyHash = await sha256Hex(key);
    await this.db.run((query) =>
      query(`INSERT INTO rally_api_keys (id, account_id, name, hint, key_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6)`, [
        view.id,
        accountId,
        name,
        view.hint,
        keyHash,
        view.created_at,
      ]),
    );
    return { key, view };
  }

  async revokeKey(accountId: string, keyId: string): Promise<boolean> {
    const rows = await this.db.run((query) =>
      query(`UPDATE rally_api_keys SET revoked_at = coalesce(revoked_at, $3) WHERE account_id = $1 AND id = $2 RETURNING id`, [
        accountId,
        keyId,
        this.now(),
      ]),
    );
    return rows.length > 0;
  }

  /**
   * The console's overview for a sign-in token, in one statement: the account
   * the token belongs to, its balance, its keys, and every payment row of its
   * ledger with its `recentUsage` latest model calls. Null when
   * `consoleAccount` would be. Every read is scoped to the token's own
   * account in the SQL.
   */
  async overview(
    token: string,
    recentUsage: number,
  ): Promise<{ accountId: string; email: string; balanceMicro: number; keys: KeyView[]; ledger: LedgerView[] } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string; balance_micro: number | null; keys: KeyView[]; ledger: LedgerView[] }>(
        `SELECT a.id, a.email, b.balance_micro,
           (SELECT coalesce(json_agg(k ORDER BY k.created_at DESC), '[]') FROM (
              SELECT id, name, hint, created_at, revoked_at FROM rally_api_keys WHERE account_id = a.id) k) AS keys,
           (SELECT coalesce(json_agg(l ORDER BY l.id DESC), '[]') FROM (
              SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger
              WHERE account_id = a.id AND kind <> 'usage'
              UNION ALL
              (SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger
              WHERE account_id = a.id AND kind = 'usage' ORDER BY id DESC LIMIT $2)) l) AS ledger
         FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
         LEFT JOIN rally_balances b ON b.account_id = a.id
         WHERE t.token_hash = $1 AND t.created_at > $3 AND a.email_verified_at IS NOT NULL`,
        [tokenHash, recentUsage, this.now() - CONSOLE_SIGN_IN_MS],
      ),
    );
    return row
      ? {
          accountId: row.id,
          email: row.email,
          balanceMicro: row.balance_micro ?? 0,
          keys: row.keys,
          ledger: row.ledger,
        }
      : null;
  }

  /**
   * One page of the model calls of a sign-in token's account, in one
   * statement. Null when `consoleAccount` would be. It reads all of the
   * account's calls, which the count, the total and the models need anyway.
   * Calls that tie are ordered by id, so no call is on two pages.
   */
  async activity(token: string, query: ActivityQuery, pageSize: number): Promise<ActivityView | null> {
    const tokenHash = await sha256Hex(token);
    const order = `${ACTIVITY_SORTS[query.sort]} ${query.order === "asc" ? "ASC" : "DESC"}, id ${query.order === "asc" ? "ASC" : "DESC"}`;
    const [row] = await this.db.run((run) =>
      run<{ page: number; count: number; total_micro: number; models: string[]; calls: LedgerView[] }>(
        `WITH account AS (
           SELECT a.id FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
           WHERE t.token_hash = $1 AND t.created_at > $2 AND a.email_verified_at IS NOT NULL),
         calls AS (
           SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger
           WHERE account_id = (SELECT id FROM account) AND kind = 'usage'),
         matched AS (
           SELECT * FROM calls
           WHERE ($3::text IS NULL OR detail ->> 'model' = $3) AND ($4::text IS NULL OR detail ->> 'kind' = $4)
             AND ($5::text IS NULL OR detail ->> 'key_id' = $5)
             AND ($6::bigint IS NULL OR created_at >= $6) AND ($7::bigint IS NULL OR created_at < $7)),
         totals AS (
           SELECT count(*) AS count, coalesce(sum(amount_micro), 0)::bigint AS total_micro,
             least($8::bigint, greatest(ceil(count(*)::numeric / $9::int), 1))::bigint AS page
           FROM matched),
         shown AS (SELECT * FROM matched ORDER BY ${order} LIMIT $9::int OFFSET (SELECT (page - 1) * $9::int FROM totals))
         SELECT totals.page, totals.count, totals.total_micro,
           (SELECT coalesce(json_agg(m.model ORDER BY m.model), '[]') FROM (SELECT DISTINCT detail ->> 'model' AS model FROM calls) m) AS models,
           (SELECT coalesce(json_agg(shown ORDER BY ${order}), '[]') FROM shown) AS calls
         FROM account, totals`,
        [
          tokenHash,
          this.now() - CONSOLE_SIGN_IN_MS,
          query.model ?? null,
          query.kind ?? null,
          query.keyId ?? null,
          query.since ?? null,
          query.until ?? null,
          query.page,
          pageSize,
        ],
      ),
    );
    return row ? { calls: row.calls, page: row.page, count: row.count, totalMicro: row.total_micro, models: row.models } : null;
  }

  /**
   * Credits a paid Checkout session: the gross amount (before tax) as a
   * purchase and the fee as a debit beside it. The purchase row keeps the
   * payment, what was charged with tax, and what was credited net of the fee,
   * which a refund or a dispute later takes back in proportion. A session already credited is not credited
   * again, so Stripe's retries are safe. Returns the balance afterwards, or
   * null when the session was already credited or the account is gone.
   */
  async creditPurchase(input: { accountId: string; checkoutId: string; cents: number; totalCents: number; paymentIntent: string | null }): Promise<number | null> {
    const { gross, fee, net } = splitPurchase(input.cents);
    // One statement. The fee row and the balance change hang off the
    // purchase row's insert: a session already credited inserts no purchase,
    // so it writes no fee and changes no balance.
    const [row] = await this.db.run((query) =>
      query<{ balance_micro: number }>(
        `WITH purchase AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           SELECT $1, 'purchase', $2, $3, $4::jsonb, $5 WHERE EXISTS (SELECT 1 FROM rally_accounts WHERE id = $1)
           ON CONFLICT (kind, reference) DO NOTHING RETURNING account_id),
         fee AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           SELECT account_id, 'fee', $6, $3, $7::jsonb, $5 FROM purchase)
         UPDATE rally_balances SET balance_micro = balance_micro + $8
         WHERE account_id = (SELECT account_id FROM purchase) RETURNING balance_micro`,
        [
          input.accountId,
          gross,
          input.checkoutId,
          JSON.stringify({ cents: input.cents, total_cents: input.totalCents, net_micro: net, payment_intent: input.paymentIntent }),
          this.now(),
          -fee,
          JSON.stringify({ percent_of: gross }),
          net,
        ],
      ),
    );
    return row?.balance_micro ?? null;
  }

  /**
   * Debits one model call at provider cost, once per usage event id. Returns
   * the balance afterwards. The ledger row and the balance change are one
   * statement.
   */
  async debitUsage(input: { accountId: string; eventId: string; cost: number; detail: Record<string, unknown> }): Promise<number> {
    const amount = costToMicro(input.cost);
    const [row] = await this.db.run((query) =>
      query<{ balance_micro: number }>(
        `WITH entry AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           VALUES ($1, 'usage', $2, $3, $4::jsonb, $5)
           ON CONFLICT (kind, reference) DO NOTHING RETURNING amount_micro
         )
         UPDATE rally_balances SET balance_micro = balance_micro + coalesce((SELECT amount_micro FROM entry), 0)
         WHERE account_id = $1 RETURNING balance_micro`,
        [input.accountId, -amount, input.eventId, JSON.stringify(input.detail), this.now()],
      ),
    );
    return row?.balance_micro ?? 0;
  }

  /**
   * Takes back credit for a refunded charge, in proportion: the purchase's
   * net credit times the share of what was charged (tax included) that has
   * been refunded so far, less what earlier refunds of the charge took. The
   * row's reference is the charge and that running total, so a redelivered
   * event writes nothing. A transaction that locks the account's balance
   * first, so two refunds of one charge at once count each other. Returns
   * whether a row was written, or null when no purchase has this payment.
   */
  async refundCharge(input: { charge: string; paymentIntent: string; refundedCents: number }): Promise<boolean | null> {
    return this.db.transaction(async (query) => {
      const [purchase] = await query<{ account_id: string; net_micro: string; total_cents: string }>(
        `SELECT l.account_id, l.detail ->> 'net_micro' AS net_micro, l.detail ->> 'total_cents' AS total_cents
         FROM rally_credit_ledger l JOIN rally_balances b ON b.account_id = l.account_id
         WHERE l.kind = 'purchase' AND l.detail ->> 'payment_intent' = $1 FOR UPDATE OF b`,
        [input.paymentIntent],
      );
      if (!purchase) return null;
      const [taken] = await query<{ micro: string }>(
        `SELECT coalesce(-sum(amount_micro), 0) AS micro FROM rally_credit_ledger WHERE kind = 'refund' AND detail ->> 'charge' = $1`,
        [input.charge],
      );
      const owed = Math.round((Number(purchase.net_micro) * input.refundedCents) / Number(purchase.total_cents)) - Number(taken!.micro);
      if (owed <= 0) return false;
      const rows = await query(
        `WITH entry AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           VALUES ($1, 'refund', $2, $3, $4::jsonb, $5) ON CONFLICT (kind, reference) DO NOTHING RETURNING amount_micro)
         UPDATE rally_balances SET balance_micro = balance_micro + (SELECT amount_micro FROM entry)
         WHERE account_id = $1 AND EXISTS (SELECT 1 FROM entry) RETURNING account_id`,
        [
          purchase.account_id,
          -owed,
          `${input.charge}:${input.refundedCents}`,
          JSON.stringify({ charge: input.charge, payment_intent: input.paymentIntent, refunded_cents: input.refundedCents }),
          this.now(),
        ],
      );
      return rows.length > 0;
    });
  }

  /**
   * Takes back credit for a disputed payment, in proportion to the disputed
   * share of what was charged, once per dispute. One statement. Returns
   * whether a row was written, or null when no purchase has this payment.
   */
  async openDispute(input: { dispute: string; paymentIntent: string; amountCents: number }): Promise<boolean | null> {
    const [row] = await this.db.run((query) =>
      query<{ matched: boolean; written: boolean }>(
        `WITH purchase AS (
           SELECT account_id, round((detail ->> 'net_micro')::numeric * $3 / (detail ->> 'total_cents')::numeric)::bigint AS micro
           FROM rally_credit_ledger WHERE kind = 'purchase' AND detail ->> 'payment_intent' = $2),
         entry AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           SELECT account_id, 'dispute', -micro, $1, $4::jsonb, $5 FROM purchase
           ON CONFLICT (kind, reference) DO NOTHING RETURNING account_id, amount_micro),
         debited AS (
           UPDATE rally_balances b SET balance_micro = b.balance_micro + entry.amount_micro
           FROM entry WHERE b.account_id = entry.account_id RETURNING b.account_id)
         SELECT EXISTS (SELECT 1 FROM purchase) AS matched, EXISTS (SELECT 1 FROM debited) AS written`,
        [input.dispute, input.paymentIntent, input.amountCents, JSON.stringify({ payment_intent: input.paymentIntent, amount_cents: input.amountCents }), this.now()],
      ),
    );
    return row!.matched ? row!.written : null;
  }

  /**
   * Gives back what a dispute took, once, when Juno wins it. One statement.
   * Returns whether a row was written, or null when no dispute was recorded.
   */
  async winDispute(dispute: string): Promise<boolean | null> {
    const [row] = await this.db.run((query) =>
      query<{ matched: boolean; written: boolean }>(
        `WITH lost AS (SELECT account_id, amount_micro, detail FROM rally_credit_ledger WHERE kind = 'dispute' AND reference = $1),
         entry AS (
           INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
           SELECT account_id, 'dispute_won', -amount_micro, $1, detail, $2 FROM lost
           ON CONFLICT (kind, reference) DO NOTHING RETURNING account_id, amount_micro),
         credited AS (
           UPDATE rally_balances b SET balance_micro = b.balance_micro + entry.amount_micro
           FROM entry WHERE b.account_id = entry.account_id RETURNING b.account_id)
         SELECT EXISTS (SELECT 1 FROM lost) AS matched, EXISTS (SELECT 1 FROM credited) AS written`,
        [dispute, this.now()],
      ),
    );
    return row!.matched ? row!.written : null;
  }
}

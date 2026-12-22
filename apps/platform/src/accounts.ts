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

/** The hosted platform's accounts, keys and ledger, over the same Postgres as the store. */
export class Accounts {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /**
   * Starts a sign-in for an email, whether or not it has an account: a secret
   * for the browser that asked and a link for the mailbox, as one statement.
   * With a client address, the email's sign-in mail from that address is
   * counted first, and an email with no account then takes one of the
   * address's sign-ups; a full window writes no sign-in. The same statement
   * deletes the sign-ins whose link is too old to work.
   */
  async startSignIn(email: string, address: string | null): Promise<{ request: string; link: string; expiresAt: number } | "too_many_sign_in_emails" | "too_many_signups"> {
    const request = randomToken("rq_");
    const link = randomToken("rl_");
    const now = this.now();
    const [requestHash, linkHash, addressHash, mailHash] = await Promise.all([
      sha256Hex(request),
      sha256Hex(link),
      address === null ? null : sha256Hex(address),
      address === null ? null : sha256Hex(`${address} ${email}`),
    ]);
    const [row] = await this.db.run((query) =>
      query<{ mail: boolean; signup: boolean }>(
        `WITH expired AS (DELETE FROM rally_sign_ins WHERE created_at <= $4::bigint - $5::bigint),
         mail_slot AS (${windowSlot("$6", "$4", "$7", "$8", "$6::text IS NOT NULL")}),
         mail AS (SELECT 1 WHERE $6::text IS NULL OR EXISTS (SELECT 1 FROM mail_slot)),
         fresh AS (SELECT 1 FROM mail WHERE $9::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rally_accounts WHERE email = $3)),
         signup_slot AS (${windowSlot("$9", "$4", "$10", "$11", "EXISTS (SELECT 1 FROM fresh)")}),
         signup AS (SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM fresh) OR EXISTS (SELECT 1 FROM signup_slot)),
         started AS (
           INSERT INTO rally_sign_ins (request_hash, link_hash, email, created_at)
           SELECT $1, $2, $3, $4 FROM mail, signup)
         SELECT EXISTS (SELECT 1 FROM mail) AS mail, EXISTS (SELECT 1 FROM signup) AS signup`,
        [requestHash, linkHash, email, now, EMAIL_LINK_MS, mailHash, SIGN_IN_EMAIL_WINDOW_MS, SIGN_IN_EMAILS_PER_REQUESTER, addressHash, SIGNUP_WINDOW_MS, SIGNUPS_PER_ADDRESS],
      ),
    );
    if (!row!.mail) return "too_many_sign_in_emails";
    if (!row!.signup) return "too_many_signups";
    return { request, link, expiresAt: now + EMAIL_LINK_MS };
  }

  /**
   * Opens a mailed link. In a browser holding the secret of the request that
   * mailed it, this finishes the sign-in. In any other it answers the code to
   * type into the browser that asked, the same code each time, and signs
   * nobody in. Null when the link is unknown, used or too old.
   */
  async openLink(link: string, requests: string[]): Promise<SignedIn | { code: string } | null> {
    const linkHash = await sha256Hex(link);
    if (requests.length > 0) {
      const [done] = await this.finishSignIn(
        `UPDATE rally_sign_ins SET used_at = $3
         WHERE link_hash = $5 AND request_hash = ANY($6::text[]) AND used_at IS NULL AND created_at > $3::bigint - $4::bigint
         RETURNING email, true AS matched, false AS open`,
        [linkHash, await Promise.all(requests.map(sha256Hex))],
      );
      if (done?.id) return { token: done.token, created: done.created };
    }
    const code = await codeFor(link);
    const shown = await this.db.run((query) =>
      query(
        `UPDATE rally_sign_ins SET code = $2
         WHERE link_hash = $1 AND used_at IS NULL AND code_guesses < $5::int AND created_at > $3::bigint - $4::bigint RETURNING email`,
        [linkHash, code, this.now(), EMAIL_LINK_MS, CODE_GUESSES],
      ),
    );
    return shown.length > 0 ? { code } : null;
  }

  /**
   * Finishes a sign-in with the code its link showed in another browser. A
   * guess counts against every live request it is tried on, in the update
   * that checks it, so guesses at once cannot pass `CODE_GUESSES`. `ended`
   * when none of the requests can take another guess.
   */
  async enterCode(requests: string[], code: string): Promise<SignedIn | "wrong" | "ended"> {
    const [done] = await this.finishSignIn(
      `UPDATE rally_sign_ins SET code_guesses = code_guesses + 1, used_at = CASE WHEN code = $6 THEN $3::bigint END
       WHERE request_hash = ANY($5::text[]) AND used_at IS NULL AND code_guesses < $7::int AND created_at > $3::bigint - $4::bigint
       RETURNING email, used_at IS NOT NULL AS matched, code_guesses < $7::int AS open`,
      [await Promise.all(requests.map(sha256Hex)), code, CODE_GUESSES],
    );
    if (done?.id) return { token: done.token, created: done.created };
    return done?.open ? "wrong" : "ended";
  }

  /**
   * Runs `tried`, an update of sign-ins, and in the same statement signs in
   * the email of the one it matched: makes the account and its balance when
   * the email has none, and confirms the email, which the link reached. An
   * account whose email was unconfirmed until now also loses its keys and
   * sign-ins: whoever made them, back when a password was enough, may not own
   * the address. `tried` numbers its own parameters from $5.
   */
  private async finishSignIn(tried: string, params: unknown[]): Promise<{ id: string | null; created: boolean; open: boolean; token: string }[]> {
    const token = randomToken("rc_");
    const tokenHash = await sha256Hex(token);
    const rows = await this.db.run((query) =>
      query<{ id: string | null; created: boolean; open: boolean }>(
        `WITH tried AS (${tried}),
         used AS (SELECT email FROM tried WHERE matched LIMIT 1),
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
    return rows.map((row) => ({ ...row, token }));
  }

  async signOut(token: string): Promise<void> {
    const tokenHash = await sha256Hex(token);
    await this.db.run((query) => query(`DELETE FROM rally_console_tokens WHERE token_hash = $1`, [tokenHash]));
  }

  /**
   * The signed-in account, or null when the token is unknown, signed out or
   * older than `CONSOLE_SIGN_IN_MS`, or its account's email is unconfirmed: a
   * sign-in from when a password was enough does not show who owns the email.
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
   * the token belongs to, its balance, its keys and its `recent` latest
   * ledger rows. Null when `consoleAccount` would be. Every read is
   * scoped to the token's own account in the SQL.
   */
  async overview(
    token: string,
    recent: number,
  ): Promise<{ accountId: string; email: string; balanceMicro: number; keys: KeyView[]; ledger: LedgerView[] } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string; balance_micro: number | null; keys: KeyView[]; ledger: LedgerView[] }>(
        `SELECT a.id, a.email, b.balance_micro,
           (SELECT coalesce(json_agg(k ORDER BY k.created_at DESC), '[]') FROM (
              SELECT id, name, hint, created_at, revoked_at FROM rally_api_keys WHERE account_id = a.id) k) AS keys,
           (SELECT coalesce(json_agg(l ORDER BY l.id DESC), '[]') FROM (
              SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger
              WHERE account_id = a.id ORDER BY id DESC LIMIT $2) l) AS ledger
         FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
         LEFT JOIN rally_balances b ON b.account_id = a.id
         WHERE t.token_hash = $1 AND t.created_at > $3 AND a.email_verified_at IS NOT NULL`,
        [tokenHash, recent, this.now() - CONSOLE_SIGN_IN_MS],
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

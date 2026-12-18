import type { Db } from "@rally/server/postgres";
import { CONSOLE_SIGN_IN_MS, EMAIL_GAP_MS, EMAIL_LINK_MS, HOLD_ABANDONED_MS, REQUESTS_IN_FLIGHT, SIGNUPS_PER_ADDRESS, SIGNUP_WINDOW_MS } from "./limits";
import { costToMicro, splitPurchase } from "./money";
import { UNMATCHABLE_PASSWORD_HASH, hashPassword, randomId, randomToken, sha256Hex, verifyPassword } from "./secrets";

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

/** The hosted platform's accounts, keys and ledger, over the same Postgres as the store. */
export class Accounts {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /**
   * Creates an account with a zero balance, signs it in and makes its
   * confirm-email link, as one statement: the balance, the sign-in and the
   * link are written only when the account row is. With a client address,
   * the address's sign-up window takes this attempt first, and a full window
   * writes nothing; the upsert re-reads the window's row under its lock, so
   * attempts at once cannot all pass.
   */
  async signUp(
    email: string,
    password: string,
    addressHash: string | null,
  ): Promise<{ accountId: string; token: string; verifyLink: string } | "email_taken" | "too_many_signups"> {
    const accountId = randomId("acct");
    const token = randomToken("rc_");
    const verifyLink = randomToken("rv_");
    const [passwordHash, tokenHash, linkHash] = await Promise.all([hashPassword(password), sha256Hex(token), sha256Hex(verifyLink)]);
    const now = this.now();
    const [row] = await this.db.run((query) =>
      query<{ windowed: boolean; id: string | null }>(
        `WITH slot AS (
           INSERT INTO rally_signup_windows AS w (address_hash, stamps) SELECT $8, ARRAY[$6::bigint] WHERE $8::text IS NOT NULL
           ON CONFLICT (address_hash) DO UPDATE
             SET stamps = array(SELECT s FROM unnest(w.stamps) s WHERE s > $6::bigint - $7::bigint) || $6::bigint
             WHERE cardinality(array(SELECT s FROM unnest(w.stamps) s WHERE s > $6::bigint - $7::bigint)) < $9::int
           RETURNING 1),
         account AS (
           INSERT INTO rally_accounts (id, email, password_hash, created_at, verify_mailed_at)
           SELECT $1, $2, $3, $6, $6 WHERE $8::text IS NULL OR EXISTS (SELECT 1 FROM slot)
           ON CONFLICT (email) DO NOTHING RETURNING id),
         balance AS (INSERT INTO rally_balances (account_id) SELECT id FROM account),
         signed_in AS (INSERT INTO rally_console_tokens (token_hash, account_id, created_at) SELECT $4, id, $6 FROM account),
         link AS (INSERT INTO rally_email_links (token_hash, account_id, purpose, created_at) SELECT $5, id, 'verify', $6 FROM account)
         SELECT $8::text IS NULL OR EXISTS (SELECT 1 FROM slot) AS windowed, (SELECT id FROM account) AS id`,
        [accountId, email, passwordHash, tokenHash, linkHash, now, SIGNUP_WINDOW_MS, addressHash, SIGNUPS_PER_ADDRESS],
      ),
    );
    if (!row?.windowed) return "too_many_signups";
    return row.id ? { accountId, token, verifyLink } : "email_taken";
  }

  async signIn(email: string, password: string): Promise<string | null> {
    const [row] = await this.db.run((query) =>
      query<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM rally_accounts WHERE email = $1`, [email]),
    );
    // An unknown email costs the same hash as a wrong password, so how long
    // a sign-in takes does not say whether the account exists.
    const matched = await verifyPassword(password, row?.password_hash ?? UNMATCHABLE_PASSWORD_HASH);
    if (!row || !matched) return null;
    // Only while the password is still the one just checked: a reset that
    // landed during the check has already ended every sign-in, and a token
    // issued now for the old password would outlive it.
    const token = randomToken("rc_");
    const tokenHash = await sha256Hex(token);
    const issued = await this.db.run((query) =>
      query(
        `INSERT INTO rally_console_tokens (token_hash, account_id, created_at)
         SELECT $1, id, $3 FROM rally_accounts WHERE id = $2 AND password_hash = $4 RETURNING account_id`,
        [tokenHash, row.id, this.now(), row.password_hash],
      ),
    );
    return issued.length > 0 ? token : null;
  }

  async signOut(token: string): Promise<void> {
    const tokenHash = await sha256Hex(token);
    await this.db.run((query) => query(`DELETE FROM rally_console_tokens WHERE token_hash = $1`, [tokenHash]));
  }

  /** The signed-in account, or null when the token is unknown, signed out or older than `CONSOLE_SIGN_IN_MS`. */
  async consoleAccount(token: string): Promise<{ accountId: string; email: string; emailVerified: boolean } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string; email_verified_at: number | null }>(
        `SELECT a.id, a.email, a.email_verified_at FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
         WHERE t.token_hash = $1 AND t.created_at > $2`,
        [tokenHash, this.now() - CONSOLE_SIGN_IN_MS],
      ),
    );
    return row ? { accountId: row.id, email: row.email, emailVerified: row.email_verified_at !== null } : null;
  }

  /**
   * A new confirm-email link for an account: `verified` when its email is
   * confirmed already, `too_soon` when one was mailed in the last
   * `EMAIL_GAP_MS`. The gap is checked and claimed in one update of the
   * account row, so two requests at once mail one link.
   */
  async verifyLink(accountId: string): Promise<string | "verified" | "too_soon"> {
    const link = randomToken("rv_");
    const now = this.now();
    const [row] = await this.db.run(async (query) =>
      query<{ sent: boolean; verified: boolean }>(
        `WITH account AS (
           UPDATE rally_accounts SET verify_mailed_at = $3
           WHERE id = $2 AND email_verified_at IS NULL AND (verify_mailed_at IS NULL OR verify_mailed_at <= $3::bigint - $4::bigint)
           RETURNING id),
         link AS (INSERT INTO rally_email_links (token_hash, account_id, purpose, created_at) SELECT $1, id, 'verify', $3 FROM account)
         SELECT EXISTS (SELECT 1 FROM account) AS sent,
                EXISTS (SELECT 1 FROM rally_accounts WHERE id = $2 AND email_verified_at IS NOT NULL) AS verified`,
        [await sha256Hex(link), accountId, now, EMAIL_GAP_MS],
      ),
    );
    if (row?.sent) return link;
    return row?.verified ? "verified" : "too_soon";
  }

  /** Confirms the email of the link's account and uses the link up. False when the link is unknown, used or too old. */
  async verifyEmail(link: string): Promise<boolean> {
    const linkHash = await sha256Hex(link);
    const now = this.now();
    const rows = await this.db.run((query) =>
      query(
        `WITH link AS (
           DELETE FROM rally_email_links WHERE token_hash = $1 AND purpose = 'verify' AND created_at > $2::bigint - $3::bigint
           RETURNING account_id)
         UPDATE rally_accounts SET email_verified_at = coalesce(email_verified_at, $2)
         WHERE id = (SELECT account_id FROM link) RETURNING id`,
        [linkHash, now, EMAIL_LINK_MS],
      ),
    );
    return rows.length > 0;
  }

  /**
   * A reset-password link for the account with this email, or null when
   * there is none or one was mailed in the last `EMAIL_GAP_MS`. The caller
   * answers the same either way. The gap is checked and claimed in one update
   * of the account row, so two requests at once mail one link.
   */
  async resetLink(email: string): Promise<string | null> {
    const link = randomToken("rp_");
    const now = this.now();
    const rows = await this.db.run(async (query) =>
      query(
        `WITH account AS (
           UPDATE rally_accounts SET reset_mailed_at = $3
           WHERE email = $2 AND (reset_mailed_at IS NULL OR reset_mailed_at <= $3::bigint - $4::bigint)
           RETURNING id)
         INSERT INTO rally_email_links (token_hash, account_id, purpose, created_at)
         SELECT $1, id, 'reset', $3 FROM account RETURNING account_id`,
        [await sha256Hex(link), email, now, EMAIL_GAP_MS],
      ),
    );
    return rows.length > 0 ? link : null;
  }

  /**
   * Sets a new password from a reset link, as one statement: uses up the
   * link and the account's other reset links, ends every sign-in, confirms
   * the email (the link reached that inbox) and signs in afresh. When the
   * email was unconfirmed until now, it also revokes every API key: whoever
   * made those may have signed up with an address they did not own, and the
   * reset is the owner taking the account. Returns the new console token, or
   * null when the link is unknown, used or too old.
   */
  async resetPassword(link: string, password: string): Promise<string | null> {
    const token = randomToken("rc_");
    const [linkHash, passwordHash, tokenHash] = await Promise.all([sha256Hex(link), hashPassword(password), sha256Hex(token)]);
    const rows = await this.db.run((query) =>
      query(
        `WITH link AS (
           DELETE FROM rally_email_links WHERE token_hash = $1 AND purpose = 'reset' AND created_at > $4::bigint - $5::bigint
           RETURNING account_id),
         unconfirmed AS (
           SELECT id FROM rally_accounts WHERE id = (SELECT account_id FROM link) AND email_verified_at IS NULL),
         account AS (
           UPDATE rally_accounts SET password_hash = $2, email_verified_at = coalesce(email_verified_at, $4)
           WHERE id = (SELECT account_id FROM link) RETURNING id),
         other_links AS (DELETE FROM rally_email_links WHERE account_id = (SELECT id FROM account) AND purpose = 'reset' AND token_hash <> $1),
         signed_out AS (DELETE FROM rally_console_tokens WHERE account_id = (SELECT id FROM account)),
         keys_revoked AS (
           UPDATE rally_api_keys SET revoked_at = $4 WHERE account_id = (SELECT id FROM unconfirmed) AND revoked_at IS NULL),
         signed_in AS (INSERT INTO rally_console_tokens (token_hash, account_id, created_at) SELECT $3, id, $4 FROM account)
         SELECT id FROM account`,
        [linkHash, passwordHash, tokenHash, this.now(), EMAIL_LINK_MS],
      ),
    );
    return rows.length > 0 ? token : null;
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
   * ledger rows. Null when the token is unknown or signed out. Every read is
   * scoped to the token's own account in the SQL.
   */
  async overview(
    token: string,
    recent: number,
  ): Promise<{ accountId: string; email: string; emailVerified: boolean; balanceMicro: number; keys: KeyView[]; ledger: LedgerView[] } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string; email_verified_at: number | null; balance_micro: number | null; keys: KeyView[]; ledger: LedgerView[] }>(
        `SELECT a.id, a.email, a.email_verified_at, b.balance_micro,
           (SELECT coalesce(json_agg(k ORDER BY k.created_at DESC), '[]') FROM (
              SELECT id, name, hint, created_at, revoked_at FROM rally_api_keys WHERE account_id = a.id) k) AS keys,
           (SELECT coalesce(json_agg(l ORDER BY l.id DESC), '[]') FROM (
              SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger
              WHERE account_id = a.id ORDER BY id DESC LIMIT $2) l) AS ledger
         FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id
         LEFT JOIN rally_balances b ON b.account_id = a.id
         WHERE t.token_hash = $1 AND t.created_at > $3`,
        [tokenHash, recent, this.now() - CONSOLE_SIGN_IN_MS],
      ),
    );
    return row
      ? {
          accountId: row.id,
          email: row.email,
          emailVerified: row.email_verified_at !== null,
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

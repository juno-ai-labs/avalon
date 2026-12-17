import type { Db } from "@rally/server/postgres";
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
   * Creates an account with a zero balance and signs it in, as one statement:
   * the balance and the console token are written only when the account
   * row is. Returns null when the email is taken.
   */
  async signUp(email: string, password: string): Promise<{ accountId: string; token: string } | null> {
    const accountId = randomId("acct");
    const token = randomToken("rc_");
    const [passwordHash, tokenHash] = await Promise.all([hashPassword(password), sha256Hex(token)]);
    const now = this.now();
    const rows = await this.db.run((query) =>
      query(
        `WITH account AS (
           INSERT INTO rally_accounts (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (email) DO NOTHING RETURNING id),
         balance AS (INSERT INTO rally_balances (account_id) SELECT id FROM account),
         signed_in AS (INSERT INTO rally_console_tokens (token_hash, account_id, created_at) SELECT $5, id, $4 FROM account)
         SELECT id FROM account`,
        [accountId, email, passwordHash, now, tokenHash],
      ),
    );
    return rows.length === 0 ? null : { accountId, token };
  }

  async signIn(email: string, password: string): Promise<string | null> {
    const [row] = await this.db.run((query) =>
      query<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM rally_accounts WHERE email = $1`, [email]),
    );
    // An unknown email costs the same hash as a wrong password, so how long
    // a sign-in takes does not say whether the account exists.
    const matched = await verifyPassword(password, row?.password_hash ?? UNMATCHABLE_PASSWORD_HASH);
    if (!row || !matched) return null;
    return this.issueConsoleToken(row.id);
  }

  private async issueConsoleToken(accountId: string): Promise<string> {
    const token = randomToken("rc_");
    const tokenHash = await sha256Hex(token);
    await this.db.run((query) =>
      query(`INSERT INTO rally_console_tokens (token_hash, account_id, created_at) VALUES ($1, $2, $3)`, [tokenHash, accountId, this.now()]),
    );
    return token;
  }

  async signOut(token: string): Promise<void> {
    const tokenHash = await sha256Hex(token);
    await this.db.run((query) => query(`DELETE FROM rally_console_tokens WHERE token_hash = $1`, [tokenHash]));
  }

  async consoleAccount(token: string): Promise<{ accountId: string; email: string } | null> {
    const tokenHash = await sha256Hex(token);
    const [row] = await this.db.run((query) =>
      query<{ id: string; email: string }>(
        `SELECT a.id, a.email FROM rally_console_tokens t JOIN rally_accounts a ON a.id = t.account_id WHERE t.token_hash = $1`,
        [tokenHash],
      ),
    );
    return row ? { accountId: row.id, email: row.email } : null;
  }

  /** The key's account and balance in one read, or null when the key is unknown or revoked. */
  async keyForRequest(key: string): Promise<{ accountId: string; keyId: string; balanceMicro: number } | null> {
    const keyHash = await sha256Hex(key);
    const [row] = await this.db.run((query) =>
      query<{ id: string; account_id: string; balance_micro: number }>(
        `SELECT k.id, k.account_id, b.balance_micro FROM rally_api_keys k JOIN rally_balances b ON b.account_id = k.account_id
         WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
        [keyHash],
      ),
    );
    return row ? { accountId: row.account_id, keyId: row.id, balanceMicro: row.balance_micro } : null;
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
  async overview(token: string, recent: number): Promise<{ accountId: string; email: string; balanceMicro: number; keys: KeyView[]; ledger: LedgerView[] } | null> {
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
         WHERE t.token_hash = $1`,
        [tokenHash, recent],
      ),
    );
    return row ? { accountId: row.id, email: row.email, balanceMicro: row.balance_micro ?? 0, keys: row.keys, ledger: row.ledger } : null;
  }

  /**
   * Credits a paid Checkout session: the gross amount as a purchase and the
   * fee as a debit beside it. A session already credited is not credited
   * again, so Stripe's retries are safe. Returns the balance afterwards, or
   * null when the session was already credited or the account is gone.
   */
  async creditPurchase(input: { accountId: string; checkoutId: string; cents: number }): Promise<number | null> {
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
        [input.accountId, gross, input.checkoutId, JSON.stringify({ cents: input.cents }), this.now(), -fee, JSON.stringify({ percent_of: gross }), net],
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
}

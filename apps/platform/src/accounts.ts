import type { Db } from "@rally/server/postgres";
import { costToMicro, splitPurchase } from "./money";
import { hashPassword, randomId, randomToken, sha256Hex, verifyPassword } from "./secrets";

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

  /** Creates an account with a zero balance. Returns null when the email is taken. */
  async signUp(email: string, password: string): Promise<{ accountId: string; token: string } | null> {
    const accountId = randomId("acct");
    const passwordHash = await hashPassword(password);
    const created = await this.db.transaction(async (query) => {
      const rows = await query(
        `INSERT INTO rally_accounts (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING RETURNING id`,
        [accountId, email, passwordHash, this.now()],
      );
      if (rows.length === 0) return false;
      await query(`INSERT INTO rally_balances (account_id) VALUES ($1)`, [accountId]);
      return true;
    });
    if (!created) return null;
    return { accountId, token: await this.issueConsoleToken(accountId) };
  }

  async signIn(email: string, password: string): Promise<string | null> {
    const [row] = await this.db.run((query) =>
      query<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM rally_accounts WHERE email = $1`, [email]),
    );
    if (!row || !(await verifyPassword(password, row.password_hash))) return null;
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

  async overview(accountId: string, recent: number): Promise<{ balanceMicro: number; keys: KeyView[]; ledger: LedgerView[] }> {
    return this.db.run(async (query) => {
      const [balance] = await query<{ balance_micro: number }>(`SELECT balance_micro FROM rally_balances WHERE account_id = $1`, [accountId]);
      const keys = await query<KeyView>(
        `SELECT id, name, hint, created_at, revoked_at FROM rally_api_keys WHERE account_id = $1 ORDER BY created_at DESC`,
        [accountId],
      );
      const ledger = await query<LedgerView>(
        `SELECT id, kind, amount_micro, reference, detail, created_at FROM rally_credit_ledger WHERE account_id = $1 ORDER BY id DESC LIMIT $2`,
        [accountId, recent],
      );
      return { balanceMicro: balance?.balance_micro ?? 0, keys, ledger };
    });
  }

  /**
   * Credits a paid Checkout session: the gross amount as a purchase and the
   * fee as a debit beside it. A session already credited is not credited
   * again, so Stripe's retries are safe. Returns the balance afterwards, or
   * null when the session was already credited or the account is gone.
   */
  async creditPurchase(input: { accountId: string; checkoutId: string; cents: number }): Promise<number | null> {
    const { gross, fee, net } = splitPurchase(input.cents);
    return this.db.transaction(async (query) => {
      const inserted = await query(
        `INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
         SELECT $1, 'purchase', $2, $3, $4::jsonb, $5 WHERE EXISTS (SELECT 1 FROM rally_accounts WHERE id = $1)
         ON CONFLICT (kind, reference) DO NOTHING RETURNING id`,
        [input.accountId, gross, input.checkoutId, JSON.stringify({ cents: input.cents }), this.now()],
      );
      if (inserted.length === 0) return null;
      await query(
        `INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at) VALUES ($1, 'fee', $2, $3, $4::jsonb, $5)`,
        [input.accountId, -fee, input.checkoutId, JSON.stringify({ percent_of: gross }), this.now()],
      );
      const [row] = await query<{ balance_micro: number }>(
        `UPDATE rally_balances SET balance_micro = balance_micro + $2 WHERE account_id = $1 RETURNING balance_micro`,
        [input.accountId, net],
      );
      return row?.balance_micro ?? null;
    });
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

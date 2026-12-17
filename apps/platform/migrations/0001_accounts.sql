-- The hosted platform's accounts, API keys and credit ledger. They sit in the
-- same Postgres database as the session store; the store never reads them.
-- Times are milliseconds since the epoch. Money is integer micro-US-dollars.

CREATE TABLE IF NOT EXISTS rally_accounts (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at bigint NOT NULL
);

-- A console sign-in. The console sends the token as a bearer; only its hash is kept.
CREATE TABLE IF NOT EXISTS rally_console_tokens (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  created_at bigint NOT NULL
);

-- An API key. Only its SHA-256 is kept; `hint` is its last four characters, for the console.
CREATE TABLE IF NOT EXISTS rally_api_keys (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  name text NOT NULL,
  hint text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  created_at bigint NOT NULL,
  revoked_at bigint
);
CREATE INDEX IF NOT EXISTS rally_api_keys_account ON rally_api_keys (account_id);

-- Append-only. A purchase is credited gross and its fee debited beside it, so
-- the ledger shows what was paid and what Juno kept. `reference` is the
-- outside id that makes a row happen once: the Stripe Checkout session for a
-- purchase and its fee, the usage event's id for a model call.
CREATE TABLE IF NOT EXISTS rally_credit_ledger (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('purchase', 'fee', 'usage', 'refund', 'grant')),
  amount_micro bigint NOT NULL,
  reference text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at bigint NOT NULL,
  UNIQUE (kind, reference)
);
CREATE INDEX IF NOT EXISTS rally_credit_ledger_account ON rally_credit_ledger (account_id, id DESC);

-- The sum of an account's ledger, kept beside it so a request reads one row.
-- Written in the same statement or transaction as the ledger row it sums.
CREATE TABLE IF NOT EXISTS rally_balances (
  account_id text PRIMARY KEY REFERENCES rally_accounts (id) ON DELETE CASCADE,
  balance_micro bigint NOT NULL DEFAULT 0
);

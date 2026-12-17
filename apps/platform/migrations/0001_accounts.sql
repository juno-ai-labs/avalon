-- The hosted platform's accounts, API keys and credit ledger. They sit in the
-- same Postgres database as the session store; the store never reads them.
-- Times are milliseconds since the epoch. Money is integer micro-US-dollars.

CREATE TABLE IF NOT EXISTS rally_accounts (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at bigint NOT NULL,
  -- Set when the owner opens a link mailed to this address. Buying credits needs it.
  email_verified_at bigint
);

-- A link mailed to an account: confirming its email, or resetting its
-- password. Only its hash is kept, and opening it deletes it.
CREATE TABLE IF NOT EXISTS rally_email_links (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS rally_email_links_account ON rally_email_links (account_id);

-- Sign-ups from one client address in the last hour: the times of each, by
-- the address's SHA-256. One row per address, so a check and its write are
-- one atomic upsert.
CREATE TABLE IF NOT EXISTS rally_signup_windows (
  address_hash text PRIMARY KEY,
  stamps bigint[] NOT NULL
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
-- purchase and its fee, the usage event's id for a model call, the charge and
-- its running refunded total for a refund, the dispute for a dispute and its
-- reversal.
CREATE TABLE IF NOT EXISTS rally_credit_ledger (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('purchase', 'fee', 'usage', 'refund', 'dispute', 'dispute_won', 'grant')),
  amount_micro bigint NOT NULL,
  reference text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at bigint NOT NULL,
  UNIQUE (kind, reference)
);
CREATE INDEX IF NOT EXISTS rally_credit_ledger_account ON rally_credit_ledger (account_id, id DESC);
-- A refund or dispute names the payment, not the Checkout session.
CREATE UNIQUE INDEX IF NOT EXISTS rally_credit_ledger_payment ON rally_credit_ledger ((detail ->> 'payment_intent')) WHERE kind = 'purchase';
CREATE INDEX IF NOT EXISTS rally_credit_ledger_refunds ON rally_credit_ledger ((detail ->> 'charge')) WHERE kind = 'refund';

-- The sum of an account's ledger, kept beside it so a request reads one row.
-- Written in the same statement or transaction as the ledger row it sums.
CREATE TABLE IF NOT EXISTS rally_balances (
  account_id text PRIMARY KEY REFERENCES rally_accounts (id) ON DELETE CASCADE,
  balance_micro bigint NOT NULL DEFAULT 0,
  -- The account's API requests in flight: hold id to start time. Taken and
  -- checked in the key check's one statement, given back when the request's
  -- work settles.
  holds jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- The hosted platform: accounts, their sign-ins, mailed links and API keys,
-- and the credit ledger. It sits in the same Postgres database as the session
-- store, which never reads it. Times are milliseconds since the epoch; money
-- is integer micro-US-dollars. Secrets are kept only as SHA-256 hashes.

CREATE TABLE IF NOT EXISTS rally_accounts (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at bigint NOT NULL,
  -- Set when the owner opens a confirm link. Buying credits needs it.
  email_verified_at bigint,
  -- When each kind of link was last mailed, so one update checks the gap
  -- since the last and claims the next.
  verify_mailed_at bigint,
  reset_mailed_at bigint
);

-- The sum of an account's ledger, kept beside it so a request reads one row,
-- and written in the same statement or transaction as the ledger row it sums.
CREATE TABLE IF NOT EXISTS rally_balances (
  account_id text PRIMARY KEY REFERENCES rally_accounts (id) ON DELETE CASCADE,
  balance_micro bigint NOT NULL DEFAULT 0,
  -- The account's API requests in flight: hold id to start time. Taken and
  -- checked in the key check's one statement, given back when the request's
  -- work settles.
  holds jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- A console sign-in, sent by the console as a bearer token.
CREATE TABLE IF NOT EXISTS rally_console_tokens (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS rally_console_tokens_account ON rally_console_tokens (account_id);

-- A link mailed to an account, to confirm its email or reset its password.
-- Opening it deletes it.
CREATE TABLE IF NOT EXISTS rally_email_links (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES rally_accounts (id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS rally_email_links_account ON rally_email_links (account_id);

-- An API key. `hint` is its last four characters, for the console.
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
-- A refund or dispute names the payment or the charge, not the Checkout session.
CREATE UNIQUE INDEX IF NOT EXISTS rally_credit_ledger_payment ON rally_credit_ledger ((detail ->> 'payment_intent')) WHERE kind = 'purchase';
CREATE INDEX IF NOT EXISTS rally_credit_ledger_refunds ON rally_credit_ledger ((detail ->> 'charge')) WHERE kind = 'refund';

-- Sign-ups from one client address in the last hour, by the address's
-- SHA-256: one row of times per address, so a check and its write are one
-- atomic upsert.
CREATE TABLE IF NOT EXISTS rally_signup_windows (
  address_hash text PRIMARY KEY,
  stamps bigint[] NOT NULL
);

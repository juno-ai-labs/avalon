-- Unclaimed accounts (docs/unclaimed-accounts.md). Migration-first: the Worker
-- before it reads neither the column nor the table.
--
-- When the Expo app created this account with no sign-in, or NULL for every
-- account that signed in. Signing in with Google, Apple or email claims the
-- account in place and sets it back to NULL.
ALTER TABLE users ADD COLUMN unclaimed_at TEXT;
-- The one account a switch is moving this unclaimed account's Organization to.
-- Set once, before anyone is admitted, so two switches cannot both make an
-- owner; a retry of the same switch finds its own value.
ALTER TABLE users ADD COLUMN unclaimed_moving_to TEXT;

-- Each Apple proof that has already created an unclaimed account. A second
-- account from the same App Attest key or the same App Store download (one per
-- Apple Account) is refused, and that person signs in instead. There is no
-- foreign key: the record has to outlive the account, or deleting an account
-- would let the same device make another.
CREATE TABLE unclaimed_device_claims (
  signal TEXT NOT NULL CHECK (signal IN ('app_attest_key', 'app_transaction')),
  value TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (signal, value)
) STRICT;

-- A sign-in started from an unclaimed account carries the app's attempt and
-- PKCE challenge. A first-time identity is not made into an account: it is held
-- in held_sign_ins until POST /browser/mobile/claim presents the unclaimed
-- account's cookie, the ticket and the verifier together.
ALTER TABLE oauth_states ADD COLUMN claim_attempt_id TEXT;
ALTER TABLE oauth_states ADD COLUMN claim_code_challenge TEXT;
ALTER TABLE email_login_challenges ADD COLUMN claim_attempt_id TEXT;
ALTER TABLE email_login_challenges ADD COLUMN claim_code_challenge TEXT;

CREATE TABLE held_sign_ins (
  ticket_hash TEXT PRIMARY KEY,
  region TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX held_sign_ins_expiry ON held_sign_ins(expires_at);

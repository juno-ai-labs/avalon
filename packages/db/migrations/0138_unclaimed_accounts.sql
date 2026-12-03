-- Unclaimed accounts (docs/unclaimed-accounts.md). Migration-first: the Worker
-- before it reads neither the column nor the table.
--
-- When the Expo app created this account with no sign-in, or NULL for every
-- account that signed in. Signing in with Google, Apple or email claims the
-- account in place and sets it back to NULL.
ALTER TABLE users ADD COLUMN unclaimed_at TEXT;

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

-- The unclaimed account an email sign-in started from it attaches to, when
-- the address is new to Rally. A Google or Apple sign-in carries it in
-- oauth_states.user_id, which identity states otherwise leave empty.
ALTER TABLE email_login_challenges ADD COLUMN claim_user_id TEXT;

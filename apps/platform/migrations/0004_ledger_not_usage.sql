-- The console lists every payment row of an account, however many model calls
-- sit between them. Without this, finding them reads the account's whole ledger.
CREATE INDEX IF NOT EXISTS rally_credit_ledger_not_usage ON rally_credit_ledger (account_id, id DESC) WHERE kind <> 'usage';

-- Signing in is by a mailed link alone, and an account is made the first
-- time its owner completes one, so no account has a password from here on.
-- The columns and table only passwords used (password_hash, verify_mailed_at,
-- reset_mailed_at, rally_email_links) stay until a later migration: this one
-- runs while the Worker before it is still serving and still reads them.
ALTER TABLE rally_accounts ALTER COLUMN password_hash DROP NOT NULL;

-- A sign-in someone asked for and has not finished. The browser that asked
-- holds the request secret, which every link it asks for shares, and the
-- mailbox gets the link; each is kept only as a hash. A row is deleted once its link is too old to work.
CREATE TABLE IF NOT EXISTS rally_sign_ins (
  link_hash text PRIMARY KEY,
  request_hash text NOT NULL,
  email text NOT NULL,
  created_at bigint NOT NULL,
  -- Set when the link is opened in a browser that did not ask. Kept as it is
  -- because it works only beside the request secret.
  code text,
  code_guesses integer NOT NULL DEFAULT 0,
  used_at bigint
);
CREATE INDEX IF NOT EXISTS rally_sign_ins_request ON rally_sign_ins (request_hash);
CREATE INDEX IF NOT EXISTS rally_sign_ins_created ON rally_sign_ins (created_at);

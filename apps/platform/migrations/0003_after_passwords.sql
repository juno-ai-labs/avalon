-- Clears what passwords left behind. The Worker serving while this runs reads
-- none of the columns and table dropped here. password_hash stays until a
-- later deploy, because that Worker still writes it.

-- The Worker with passwords was still finishing requests while the one
-- without them went live. The deploy step of the GitHub Actions run took
-- from 20:34:21 to 20:34:31 UTC on 2026-12-22. If an email's owner opened
-- their first link in that moment, a sign-in or key being made by whoever
-- had signed up with that email could land just after the statement that
-- ends those, and outlive it. So, for accounts that existed before their
-- email was confirmed, and were confirmed in the ten minutes from that
-- deploy: end the sign-ins and keys made within ten seconds of it. Ten
-- minutes because Cloudflare does not report when the last request on the
-- old Worker finished; ten seconds because one such request should take far
-- less. The sign-in made at that exact time is the owner's own.
DELETE FROM rally_console_tokens t USING rally_accounts a
WHERE a.id = t.account_id
  AND a.created_at < a.email_verified_at
  AND a.email_verified_at BETWEEN 1797971661000 AND 1797972271000
  AND t.created_at BETWEEN a.email_verified_at - 10000 AND a.email_verified_at + 10000
  AND t.created_at <> a.email_verified_at;

UPDATE rally_api_keys k SET revoked_at = (extract(epoch FROM now()) * 1000)::bigint
FROM rally_accounts a
WHERE a.id = k.account_id
  AND a.created_at < a.email_verified_at
  AND a.email_verified_at BETWEEN 1797971661000 AND 1797972271000
  AND k.created_at BETWEEN a.email_verified_at - 10000 AND a.email_verified_at + 10000
  AND k.revoked_at IS NULL;

DROP TABLE IF EXISTS rally_email_links;
ALTER TABLE rally_accounts DROP COLUMN IF EXISTS verify_mailed_at, DROP COLUMN IF EXISTS reset_mailed_at;

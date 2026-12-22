-- Clears what passwords left behind. The Worker serving while this runs reads
-- none of the columns and table dropped here. password_hash stays until a
-- later deploy, because that Worker still writes it.

-- The Worker with passwords was still finishing requests while the one
-- without them went live. The deploy step of the GitHub Actions run took
-- from 20:34:21 to 20:34:31 UTC on 2026-12-22. If an email's owner opened
-- their first link in that moment, a sign-in or key being made by whoever
-- had signed up with that email could land just after the statement that
-- ends those, and outlive it. Such a sign-in could have made keys at any
-- time since, and nothing stored tells it from the owner's. So accounts
-- made with a password and confirmed in the ten minutes from that deploy
-- lose every sign-in and key, and the owner signs in again. Ten minutes
-- because Cloudflare does not report when the last request on the old
-- Worker finished. An account made by link was confirmed at the very time
-- it was made. One made with a password was not, and can even be stamped
-- just after its confirmation, since each Worker took its time before it
-- wrote.
DELETE FROM rally_console_tokens t USING rally_accounts a
WHERE a.id = t.account_id
  AND a.created_at <> a.email_verified_at
  AND a.email_verified_at BETWEEN 1797971661000 AND 1797972271000;

UPDATE rally_api_keys k SET revoked_at = (extract(epoch FROM now()) * 1000)::bigint
FROM rally_accounts a
WHERE a.id = k.account_id
  AND a.created_at <> a.email_verified_at
  AND a.email_verified_at BETWEEN 1797971661000 AND 1797972271000
  AND k.revoked_at IS NULL;

DROP TABLE IF EXISTS rally_email_links;
ALTER TABLE rally_accounts DROP COLUMN IF EXISTS verify_mailed_at, DROP COLUMN IF EXISTS reset_mailed_at;

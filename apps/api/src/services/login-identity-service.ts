import type { SignupFlow } from '../telemetry/signup';
import { newId, nowIso } from "@rally/db";
import { z } from "zod";
import { ApiError } from "../lib/api-error";
import type { RevokedSessionRow } from "./access-revocation";

const EmailSchema = z.string().trim().email().transform((email) => email.toLowerCase());

/** What a sign-in provider proved about a person, after its token was verified. */
export interface VerifiedLoginIdentity {
  subject: string; email: string; name: string; avatarUrl: string | null;
}

/**
 * Names the one write failure a person can cause: Google reports an address
 * another Rally account already holds, so `users.email`'s unique constraint
 * refuses it. That happens when someone renames their Google account to an
 * address an older Rally account uses, or signs in with Google for the first
 * time with an address an account holds unverified. Checked only after the
 * write failed, so a sign-in that succeeds pays no extra query. Any other
 * failure is rethrown as it was.
 *
 * The batch rolled back, so the account its first statement would have linked
 * (the verified holder, when no account has this Google subject yet) reads as
 * a holder too. It is this person's own account, not another's, so it is
 * excluded; otherwise a transient failure would be reported as a collision.
 */
async function refuseAddressHeldByAnotherAccount(db: D1Database, email: string, subject: string): Promise<void> {
  const holder = await db.prepare(`SELECT 1 AS held FROM users
    WHERE email = ? AND (google_subject IS NULL OR google_subject <> ?)
      AND NOT (google_subject IS NULL
        -- IS, not =: an address no one verified has no owner, and a NULL
        -- comparison here would drop the real holder from the result.
        AND id IS (SELECT user_id FROM user_verified_emails WHERE email = ?)
        AND NOT EXISTS (SELECT 1 FROM users WHERE google_subject = ?))
    LIMIT 1`)
    .bind(email, subject, email, subject).first<{ held: number }>();
  if (holder) {
    throw new ApiError(409, "google_email_in_use", "This Google account's email address belongs to another Rally account");
  }
}

/**
 * Whether Rally knows nothing of this identity: no account has its sign-in,
 * its address, or (for Google) its subject. Such a sign-in, started from an
 * unclaimed account, is held for `POST /browser/mobile/claim` rather than made
 * into an account (`docs/unclaimed-accounts.md`).
 */
export async function isNewIdentity(db: D1Database, provider: string, subject: string, email: string): Promise<boolean> {
  const address = EmailSchema.parse(email);
  const known = await db.prepare(`SELECT 1 AS known FROM user_login_identities WHERE provider = ?1 AND subject = ?2
      UNION ALL SELECT 1 FROM users WHERE email = ?3 OR (?1 = 'google' AND google_subject = ?2)
      UNION ALL SELECT 1 FROM user_verified_emails WHERE email = ?3
      LIMIT 1`).bind(provider, subject, address).first<{ known: number }>();
  return !known;
}

/**
 * Writes a held identity onto the unclaimed account whose cookie, ticket and
 * verifier `POST /browser/mobile/claim` just checked together: its address,
 * name and sign-in, clearing `unclaimed_at` and the device sign-in. Nothing is
 * created, so nothing is ever deleted.
 *
 * An identity Rally already knows, or an address another account holds,
 * breaks a unique constraint (the identity, `google_subject`, `users.email` or
 * the verified address), which rolls the batch back; that and an account
 * claimed meanwhile answer false. The caller then resolves the sign-in as it
 * always does, and the app switches to that person.
 */
/**
 * Writes a held identity onto an unclaimed account, answering the sessions it
 * ended, or null when nothing was attached. Every session the account held was
 * proved only by its Keychain secret, so they end in the same batch: the claim
 * cannot commit while one of them still works (`docs/unclaimed-accounts.md`).
 */
export async function attachToUnclaimedAccount(db: D1Database, claimUserId: string, provider: string, subject: string,
  held: { email: string; name: string; avatarUrl: string | null }): Promise<{ revoked: RevokedSessionRow[] } | null> {
  const at = nowIso();
  const input = { ...held, email: EmailSchema.parse(held.email), googleSubject: provider === "google" ? subject : null };
  // Statement one applied exactly when the account now has this address and
  // this batch's timestamp; the rest follow only then.
  const claimed = "users.id = ?1 AND users.unclaimed_at IS NULL AND users.email = ?2 AND users.updated_at = ?6";
  try {
    const [, linked, , , ended] = await db.batch([
      db.prepare(`UPDATE users SET email = ?2, name = COALESCE(json_extract(presentation_json, '$.displayName'), ?3),
          avatar_url = ?4, google_subject = ?5, unclaimed_at = NULL, updated_at = ?6
        WHERE id = ?1 AND unclaimed_at IS NOT NULL AND unclaimed_moving_to IS NULL`)
        .bind(claimUserId, input.email, input.name, input.avatarUrl, input.googleSubject, at),
      db.prepare(`INSERT INTO user_login_identities (provider, subject, user_id, verified_at)
        SELECT ?7, ?8, id, ?6 FROM users WHERE ${claimed}`)
        .bind(claimUserId, input.email, null, null, null, at, provider, subject),
      db.prepare(`INSERT INTO user_verified_emails (email, user_id, verified_at)
        SELECT email, id, ?6 FROM users WHERE ${claimed}`)
        .bind(claimUserId, input.email, null, null, null, at),
      db.prepare(`DELETE FROM user_login_identities WHERE provider = 'device' AND user_id = ?1
        AND EXISTS (SELECT 1 FROM users WHERE ${claimed})`)
        .bind(claimUserId, input.email, null, null, null, at),
      db.prepare(`UPDATE sessions SET revoked_at = ?6 WHERE user_id = ?1 AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM users WHERE ${claimed})
        RETURNING id, user_id, workspace_id`)
        .bind(claimUserId, input.email, null, null, null, at),
    ]);
    if (Number(linked?.meta.changes ?? 0) !== 1) return null;
    return { revoked: (ended?.results ?? []) as RevokedSessionRow[] };
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) return null;
    throw error;
  }
}

/** Call only after the provider or single-use mailbox challenge has been verified. */
export async function persistVerifiedGoogleIdentity(db: D1Database, input: VerifiedLoginIdentity, signup?: SignupFlow): Promise<{ id: string; created: boolean }> {
  const email = EmailSchema.parse(input.email);
  const candidateId = newId();
  const at = nowIso();
  try {
    await db.batch([
      // Both providers have proved this primary mailbox. Attach the provider to
      // the existing user, preserving grants, sessions and immutable platform ID.
      db.prepare(`UPDATE users SET google_subject = ?
        WHERE google_subject IS NULL AND email = ?
          AND id = (SELECT user_id FROM user_verified_emails WHERE email = ?)
          AND NOT EXISTS (SELECT 1 FROM users WHERE google_subject = ?)`)
        .bind(input.subject, email, email, input.subject),
      // The flow ID is client-supplied: a flow already recorded on another
      // account is not recorded again, so one flow never follows two people.
      db.prepare(`INSERT INTO users (id, google_subject, email, name, avatar_url, created_at, updated_at, signup_flow_id, signup_client_platform)
        VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE signup_flow_id = ?)), ?)
        ON CONFLICT(google_subject) DO UPDATE SET
          email = excluded.email, name = COALESCE(json_extract(users.presentation_json, '$.displayName'), excluded.name),
          avatar_url = excluded.avatar_url, updated_at = excluded.updated_at`)
        .bind(candidateId, input.subject, email, input.name, input.avatarUrl, at, at, signup?.flowId ?? null, signup?.flowId ?? null, signup?.clientPlatform ?? null),
      db.prepare(`INSERT INTO user_login_identities (provider, subject, user_id, verified_at)
        SELECT 'google', google_subject, id, ? FROM users WHERE google_subject = ?
        ON CONFLICT(provider, subject) DO UPDATE SET verified_at = excluded.verified_at`)
        .bind(at, input.subject),
      // Only the current primary mailbox may be used for email login. Keeping a
      // prior address after a provider email change would enable future owners of
      // that mailbox to sign in as this person.
      db.prepare(`DELETE FROM user_login_identities WHERE provider = 'email'
        AND user_id = (SELECT id FROM users WHERE google_subject = ?) AND subject <> ?`)
        .bind(input.subject, email),
      db.prepare(`DELETE FROM user_verified_emails
        WHERE user_id = (SELECT id FROM users WHERE google_subject = ?) AND email <> ?`)
        .bind(input.subject, email),
      db.prepare(`INSERT INTO user_verified_emails (email, user_id, verified_at)
        SELECT email, id, ? FROM users WHERE google_subject = ?
        ON CONFLICT(email) DO UPDATE SET verified_at = excluded.verified_at`)
        .bind(at, input.subject),
    ]);
  } catch (error) {
    await refuseAddressHeldByAnotherAccount(db, email, input.subject);
    throw error;
  }
  const row = await db.prepare("SELECT id, signup_flow_id FROM users WHERE google_subject = ?").bind(input.subject).first<{ id: string; signup_flow_id: string | null }>();
  if (!row) throw new ApiError(500, "identity_persistence_failed", "Could not persist the user identity");
  return { id: row.id, created: row.id === candidateId || !!(signup?.flowId && row.signup_flow_id === signup.flowId) };
}

/**
 * The account a provider identity already points to, when no Google subject
 * backs it. Binds the provider and subject, in that order.
 */
const OWNED_ACCOUNT = `id = (SELECT user_id FROM user_login_identities WHERE provider = ? AND subject = ?)
  AND google_subject IS NULL`;

/**
 * Resolve a provider's verified identity for a provider with no column of its
 * own on `users` (every provider but Google, whose `google_subject` predates
 * `user_login_identities`). Apple is the first.
 *
 * The provider and subject find the person first. Failing that, the verified
 * email links to whoever already holds that address verified, as a Google
 * sign-in does; failing that, a new user is created with it. An address held
 * by an account that never verified it links to nothing, so the sign-in is
 * refused as `<provider>_email_in_use` rather than taking that account over.
 *
 * A returning sign-in follows the provider's address only on an account with
 * no Google link: the new address becomes the primary and only verified one,
 * and the old one loses email sign-in, as a Google address change does.
 * Otherwise a later owner of the old mailbox could sign in to this account by
 * email, or link their own Google account to it. On a Google-linked account
 * Google owns the address, so two providers never rewrite one primary. A new
 * address another account holds refuses the sign-in as `<provider>_email_in_use`.
 */
export async function persistVerifiedProviderIdentity(db: D1Database, provider: string, input: VerifiedLoginIdentity,
  signup?: SignupFlow): Promise<{ id: string; created: boolean }> {
  const email = EmailSchema.parse(input.email);
  const candidateId = newId();
  const at = nowIso();
  await db.batch([
    db.prepare(`INSERT INTO users
      (id, email, name, avatar_url, created_at, updated_at, signup_flow_id, signup_client_platform)
      SELECT ?, ?, ?, ?, ?, ?, (SELECT ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE signup_flow_id = ?)), ?
      WHERE NOT EXISTS (SELECT 1 FROM user_login_identities WHERE provider = ? AND subject = ?)
        AND NOT EXISTS (SELECT 1 FROM users WHERE email = ?)`)
      .bind(candidateId, email, input.name, input.avatarUrl, at, at,
        signup?.flowId ?? null, signup?.flowId ?? null, signup?.clientPlatform ?? null, provider, input.subject, email),
    db.prepare(`INSERT INTO user_verified_emails (email, user_id, verified_at)
      SELECT email, id, ? FROM users WHERE id = ?`)
      .bind(at, candidateId),
    // A returning sign-in on an account the provider alone backs follows the
    // provider's address. These match nothing on a first sign-in, whose
    // identity row is written last, or on a Google-linked account.
    db.prepare(`UPDATE users SET email = ?, updated_at = ?
      WHERE ${OWNED_ACCOUNT} AND email <> ?`)
      .bind(email, at, provider, input.subject, email),
    db.prepare(`DELETE FROM user_login_identities WHERE provider = 'email' AND subject <> ?
      AND user_id IN (SELECT id FROM users WHERE ${OWNED_ACCOUNT})`)
      .bind(email, provider, input.subject),
    db.prepare(`DELETE FROM user_verified_emails WHERE email <> ?
      AND user_id IN (SELECT id FROM users WHERE ${OWNED_ACCOUNT})`)
      .bind(email, provider, input.subject),
    db.prepare(`INSERT INTO user_verified_emails (email, user_id, verified_at)
      SELECT email, id, ? FROM users WHERE ${OWNED_ACCOUNT}
      ON CONFLICT(email) DO UPDATE SET verified_at = excluded.verified_at`)
      .bind(at, provider, input.subject),
    db.prepare(`INSERT INTO user_login_identities (provider, subject, user_id, verified_at)
      SELECT ?, ?, user_id, ? FROM user_verified_emails WHERE email = ?
      ON CONFLICT(provider, subject) DO UPDATE SET verified_at = excluded.verified_at`)
      .bind(provider, input.subject, at, email),
  ]).catch(async (error: unknown) => {
    // Only the address move can fail on `users.email`: the new address is
    // another account's. Any other failure is rethrown as it was.
    const holder = await db.prepare(`SELECT 1 AS held FROM users WHERE email = ?
      AND id IS NOT (SELECT user_id FROM user_login_identities WHERE provider = ? AND subject = ?) LIMIT 1`)
      .bind(email, provider, input.subject).first<{ held: number }>();
    if (holder) throw new ApiError(409, `${provider}_email_in_use`, "This sign-in's email address is already used by another Rally account");
    throw error;
  });
  const row = await db.prepare(`SELECT identity.user_id, u.signup_flow_id FROM user_login_identities identity
    JOIN users u ON u.id = identity.user_id WHERE identity.provider = ? AND identity.subject = ?`)
    .bind(provider, input.subject).first<{ user_id: string; signup_flow_id: string | null }>();
  // The address belongs to an account that never verified it; see the docblock.
  if (!row) throw new ApiError(409, `${provider}_email_in_use`, "This sign-in's email address is already used by another Rally account");
  return { id: row.user_id, created: row.user_id === candidateId || !!(signup?.flowId && row.signup_flow_id === signup.flowId) };
}

/**
 * Resolve a verified mailbox to the ordinary user ledger. Existing accounts
 * require an already-bound verified address; an unverified profile match is
 * never an account-linking operation. Concurrent first logins converge through
 * the unique email and provider-subject constraints in one D1 batch.
 */
export async function resolveVerifiedEmailIdentity(db: D1Database, verifiedEmail: string, signup?: SignupFlow): Promise<{ id: string; created: boolean }> {
  const email = EmailSchema.parse(verifiedEmail);
  const id = newId();
  const at = nowIso();
  await db.batch([
    db.prepare(`INSERT INTO users
      (id, email, name, platform_user_id, onboarding_eligible, created_at, updated_at, signup_flow_id, signup_client_platform)
      SELECT ?, ?, ?, ?, 0, ?, ?, (SELECT ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE signup_flow_id = ?)), ?
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ?)`)
      .bind(id, email, email, id, at, at, signup?.flowId ?? null, signup?.flowId ?? null, signup?.clientPlatform ?? null, email),
    db.prepare(`INSERT INTO user_verified_emails (email, user_id, verified_at)
      SELECT email, id, ? FROM users WHERE id = ?`)
      .bind(at, id),
    db.prepare(`INSERT INTO user_login_identities (provider, subject, user_id, verified_at)
      SELECT 'email', ?, user_id, ? FROM user_verified_emails WHERE email = ?
      ON CONFLICT(provider, subject) DO UPDATE SET verified_at = excluded.verified_at`)
      .bind(email, at, email),
  ]);
  const row = await db.prepare(`SELECT identity.user_id FROM user_login_identities identity
    JOIN user_verified_emails verified ON verified.user_id = identity.user_id AND verified.email = identity.subject
    JOIN users u ON u.id = identity.user_id AND u.email = verified.email
    WHERE identity.provider = 'email' AND identity.subject = ?`).bind(email).first<{ user_id: string }>();
  if (!row) throw new ApiError(409, "verified_identity_required", "This address needs an explicit account link before email sign-in");
  return { id: row.user_id, created: row.user_id === id };
}

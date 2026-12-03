/**
 * Held sign-ins (`docs/unclaimed-accounts.md`). A sign-in the app starts from
 * an unclaimed account carries the app's attempt and PKCE challenge. When its
 * identity is new to Rally it is not made into an account: it is held here,
 * and the sign-in ends with a ticket in the handoff ticket's shape. Only
 * `POST /browser/mobile/claim`, which needs the unclaimed account's cookie and
 * the attempt's verifier as well, can spend it. Whoever finishes the sign-in
 * receives the ticket, so a sign-in finished by someone else gives the
 * account nothing.
 */
import type { Region } from "@rally/contracts/regions";
import { nowIso } from "@rally/db";
import type { Env } from "../env";
import { ApiError } from "../lib/api-error";
import { randomToken, sha256, timingSafeEqualText } from "../lib/crypto";

/** How long a handoff or held ticket may wait to be redeemed. */
export const LOGIN_TICKET_TTL_MS = 2 * 60_000;

/** The app's sign-in attempt a first-time identity is held for. */
export interface HeldAttempt { attemptId: string; codeChallenge: string }
/** A held sign-in's ticket, in the handoff ticket's shape. */
export interface HeldTicket { ticket: string; region: Region; attemptId: string }
/** What a held sign-in proved. */
export interface HeldSignIn { provider: string; subject: string; email: string; name: string; avatarUrl: string | null }

export async function holdSignIn(env: Env, attempt: HeldAttempt, provider: string, verified: Omit<HeldSignIn, "provider">): Promise<HeldTicket> {
  const ticket = randomToken(40);
  await env.DB.prepare(
    `INSERT INTO held_sign_ins (ticket_hash, region, attempt_id, code_challenge, provider, subject, email, name, avatar_url, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(await sha256(ticket), env.AVALON_REGION, attempt.attemptId, attempt.codeChallenge, provider, verified.subject,
    verified.email, verified.name, verified.avatarUrl, new Date(Date.now() + LOGIN_TICKET_TTL_MS).toISOString(), nowIso()).run();
  return { ticket, region: env.AVALON_REGION, attemptId: attempt.attemptId };
}

/**
 * Spends a held sign-in's ticket as a handoff ticket is spent: once, before
 * its expiry, for its attempt, and only with the verifier for its challenge.
 * Null when the ticket is not a held one.
 */
export async function redeemHeldSignIn(env: Env, input: { ticket: string; region: string; attemptId: string; codeVerifier: string }): Promise<HeldSignIn | null> {
  if (input.region !== env.AVALON_REGION) return null;
  const held = await env.DB.prepare(
    `UPDATE held_sign_ins SET consumed_at = ?1
     WHERE ticket_hash = ?2 AND region = ?3 AND attempt_id = ?4 AND consumed_at IS NULL AND expires_at > ?1
     RETURNING provider, subject, email, name, avatar_url, code_challenge`,
  ).bind(nowIso(), await sha256(input.ticket), input.region, input.attemptId)
    .first<{ provider: string; subject: string; email: string; name: string; avatar_url: string | null; code_challenge: string }>();
  if (!held) return null;
  // A wrong verifier burns the ticket, as it does a handoff ticket.
  if (!timingSafeEqualText(await sha256(input.codeVerifier), held.code_challenge)) {
    throw new ApiError(401, "invalid_login_ticket", "The login ticket is invalid, expired, or already used");
  }
  return { provider: held.provider, subject: held.subject, email: held.email, name: held.name, avatarUrl: held.avatar_url };
}

/** Held sign-ins past their ticket's expiry can never be claimed. */
export async function purgeExpiredHeldSignIns(env: Env): Promise<void> {
  await env.DB.prepare("DELETE FROM held_sign_ins WHERE expires_at <= ?").bind(nowIso()).run();
}

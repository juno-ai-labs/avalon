import { observeSignup, type SignupPlatform } from '../telemetry/signup';
import { describeZodIssues } from "@rally/contracts/zod-diagnostics";
import { logWarn } from "../observability/logger";
import { z } from "zod";
import { EmailLoginStartSchema, EmailLoginRedeemSchema, EmailLoginStartedSchema } from "@rally/contracts/browser-session";
export { EmailLoginStartSchema, EmailLoginRedeemSchema, EmailLoginStartedSchema } from "@rally/contracts/browser-session";
import type { Env } from "../env";
import { ApiError } from "../lib/api-error";
import { browserOrigin, browserReturnUrl } from "../lib/browser-origin";
import { decryptString, encryptString, hmacSha256, randomToken, timingSafeEqualText } from "../lib/crypto";
import { uuidV7 } from "../lib/uuid-v7";
import { isNewIdentity, resolveVerifiedEmailIdentity } from "./login-identity-service";
import { holdSignIn, type HeldTicket } from "./held-sign-in-service";
import { prefetchOrganizationNameSuggestion } from "./organization-name-suggestion";
import { sendEmail } from "./email";

export const EmailLoginPolicySchema = z.strictObject({
  otpDigits: z.number().int().positive(),
  ttlSeconds: z.number().int().positive(),
  maxFailedAttempts: z.number().int().positive().nullable(),
});
export type EmailLoginPolicy = z.infer<typeof EmailLoginPolicySchema>;
const EncryptedSchema = z.strictObject({ ciphertext:z.string(),iv:z.string() });
const DeliverySchema = z.strictObject({ email:z.string().email(),from:z.string(),text:z.string(),subject:z.string() });
interface ChallengeRow {
  telemetry_flow_id:string|null; telemetry_client_platform:SignupPlatform;
  id:string; email:string; magic_hash:string; otp_hash:string; expires_at:number;
  max_failed_attempts:number|null; failed_attempts:number; redeemed_at:number|null;
  redemption_id:string|null; user_id:string|null; session_id:string|null;
  session_secret_encrypted:string|null; claim_attempt_id:string|null; claim_code_challenge:string|null;
}
const refused = () => new ApiError(401,"email_login_invalid","This sign-in link or code is invalid or expired");

/** Policy is a team decision, not an implicit authentication default. */
export function configuredEmailLoginPolicy(env: Env): EmailLoginPolicy {
  try {
    if (!env.EMAIL_FROM?.trim() || !env.EMAIL_LOGIN_POLICY_JSON || !env.BROWSER_APP_ORIGIN || !env.SESSION_SIGNING_KEY || !env.OAUTH_STATE_ENCRYPTION_KEY) throw new Error("missing");
    browserOrigin(env);
    return EmailLoginPolicySchema.parse(JSON.parse(env.EMAIL_LOGIN_POLICY_JSON));
  } catch (error) {
    logWarn(env, "email_login_configuration_invalid", {
      reason: error instanceof z.ZodError ? describeZodIssues(error)
        : error instanceof ApiError ? error.code
        : error instanceof SyntaxError ? "EMAIL_LOGIN_POLICY_JSON:invalid_json" : "required_configuration_missing_or_invalid",
    });
    throw new ApiError(503,"email_login_unavailable","Email sign-in is not configured");
  }
}

function otpCode(digits: number): string {
  let code = "";
  while (code.length < digits) {
    // Rejection sampling avoids modulo bias. This batch size is allocation
    // granularity, not the entropy or attempt policy of the code.
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < 250) code += String(byte % 10);
      if (code.length === digits) break;
    }
  }
  return code;
}
function digest(env: Env, id: string, method: "magic"|"otp", credential: string) {
  return hmacSha256(env.SESSION_SIGNING_KEY,JSON.stringify(["email-login",id,method,credential]));
}
async function seal(env: Env, id: string, value: unknown) {
  return JSON.stringify(await encryptString(JSON.stringify(value),env.OAUTH_STATE_ENCRYPTION_KEY,`email-login:${id}`));
}
export async function openEmailLoginSecret(env: Env, id: string, value: string): Promise<unknown> {
  const sealed = EncryptedSchema.parse(JSON.parse(value));
  return JSON.parse(await decryptString(sealed.ciphertext,sealed.iv,env.OAUTH_STATE_ENCRYPTION_KEY,`email-login:${id}`));
}

/** `request.claim` holds a first-time address for the app's attempt (`docs/unclaimed-accounts.md`). */
export async function startEmailLogin(env: Env, input: z.infer<typeof EmailLoginStartSchema>, clientPlatform: SignupPlatform = 'browser') {
  const request = EmailLoginStartSchema.parse(input);
  const policy = configuredEmailLoginPolicy(env);
  const flowId = request.signupFlowId ?? uuidV7();
  const token = randomToken();
  const code = otpCode(policy.otpDigits);
  // A sign-in started from a shared link lands back on it; the client reads
  // the proof there as on the plain sign-in page.
  const url = new URL(request.returnPath?.startsWith("/app/")
    ? browserReturnUrl(env,request.returnPath)
    : new URL("/login/email",env.BROWSER_APP_ORIGIN).toString());
  // Fragments do not reach the HTTP server, proxy logs or scanner GETs.
  url.hash = new URLSearchParams({ region:env.AVALON_REGION,challenge:request.challengeId,token }).toString();
  const now = Date.now();
  const expiresAt = now + policy.ttlSeconds * 1000;
  const payload = DeliverySchema.parse({ email:request.email,from:env.EMAIL_FROM!.trim(),subject:"Sign in to Rally",
    text:`Your Rally sign-in code is ${code}.\n\nOr open this link and confirm sign-in:\n${url}\n\nThis link and code can be used for one sign-in. If you did not request this email, you can ignore it.` });
  const [magicHash,otpHash,encrypted] = await Promise.all([
    digest(env,request.challengeId,"magic",token),digest(env,request.challengeId,"otp",code),seal(env,request.challengeId,payload),
  ]);
  // The encrypted email is the durable delivery intent. Retrying issuance with
  // the same challenge ID preserves its credentials and provider request body.
  await env.DB.prepare(`INSERT INTO email_login_challenges
    (id,email,magic_hash,otp_hash,expires_at,max_failed_attempts,delivery_payload_encrypted,created_at,telemetry_flow_id,telemetry_client_platform,claim_attempt_id,claim_code_challenge)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .bind(request.challengeId,request.email,magicHash,otpHash,expiresAt,policy.maxFailedAttempts,encrypted,now,flowId,clientPlatform,
      request.claim?.attemptId ?? null,request.claim?.codeChallenge ?? null).run();
  const row = await env.DB.prepare("SELECT email,expires_at,telemetry_flow_id,telemetry_client_platform FROM email_login_challenges WHERE id=?")
    .bind(request.challengeId).first<{ email:string;expires_at:number;telemetry_flow_id:string|null;telemetry_client_platform:SignupPlatform }>();
  if (!row || row.email !== request.email) throw new ApiError(409,"email_login_request_conflict","Start a new sign-in request");
  const flow = { flowId: row.telemetry_flow_id, clientPlatform: row.telemetry_client_platform };
  observeSignup(env, flow, 'signup_started', 'email');
  observeSignup(env, flow, 'signup_email_submitted', 'email');
  return EmailLoginStartedSchema.parse({ challengeId:request.challengeId,expiresAt:row.expires_at });
}

/**
 * No GET calls this function. Both proof types consume the same challenge.
 * A challenge the app started from an unclaimed account, for an address new
 * to Rally, answers `held` instead: a ticket for `POST /browser/mobile/claim`,
 * with no account made (`docs/unclaimed-accounts.md`).
 */
export async function redeemEmailLogin(env: Env, input: z.infer<typeof EmailLoginRedeemSchema>, clientPlatform: SignupPlatform):
  Promise<{ challengeId:string; redemptionId:string; held?:HeldTicket }> {
  configuredEmailLoginPolicy(env);
  const request = EmailLoginRedeemSchema.parse(input);
  const row = await env.DB.prepare("SELECT * FROM email_login_challenges WHERE id=?").bind(request.challengeId).first<ChallengeRow>();
  if (!row) throw refused();
  const flow = { flowId: row.telemetry_flow_id, clientPlatform: row.telemetry_client_platform };
  observeSignup(env, flow, 'signup_verification_requested', request.method, { clientPlatform });
  try {
  const proof = await digest(env,row.id,request.method,request.credential);
  const expected = request.method === "magic" ? row.magic_hash : row.otp_hash;
  if (!timingSafeEqualText(proof,expected)) {
    await env.DB.prepare(`UPDATE email_login_challenges SET failed_attempts=failed_attempts+1
      WHERE id=? AND redeemed_at IS NULL AND expires_at>?
        AND (max_failed_attempts IS NULL OR failed_attempts<max_failed_attempts)`)
      .bind(row.id,Date.now()).run();
    throw refused();
  }
  const attempt = row.claim_attempt_id && row.claim_code_challenge ? { attemptId:row.claim_attempt_id,codeChallenge:row.claim_code_challenge } : null;
  if (row.redeemed_at !== null) {
    if (row.redemption_id !== request.redemptionId) throw refused();
    return { challengeId:row.id,redemptionId:request.redemptionId };
  }
  if (row.expires_at <= Date.now() || (row.max_failed_attempts !== null && row.failed_attempts >= row.max_failed_attempts)) throw refused();
  if (attempt && await isNewIdentity(env.DB,"email",row.email,row.email)) {
    // Spent by expiring it: a redeemed row must name a user and session,
    // and a held sign-in has neither. The purge then deletes it.
    const won = await env.DB.prepare(`UPDATE email_login_challenges SET expires_at=0
      WHERE id=? AND redeemed_at IS NULL AND expires_at>?
        AND (max_failed_attempts IS NULL OR failed_attempts<max_failed_attempts)
      RETURNING id`).bind(row.id,Date.now()).first();
    if (!won) throw refused();
    const held = await holdSignIn(env,attempt,"email",{ subject:row.email,email:row.email,name:row.email,avatarUrl:null });
    return { challengeId:row.id,redemptionId:request.redemptionId,held };
  }
  const { id: userId, created } = await resolveVerifiedEmailIdentity(env.DB,row.email, flow);
  if (created) prefetchOrganizationNameSuggestion(env.DB,row.email);
  observeSignup(env, flow, 'signup_verification_completed', request.method, { userId, clientPlatform });
  const sessionId = uuidV7();
  const encrypted = await seal(env,row.id,{ refreshToken:randomToken(48) });
  // Persist the winning identity and session credentials with proof consumption.
  // A crash before session insertion resumes this same session, never a second.
  const won = await env.DB.prepare(`UPDATE email_login_challenges
    SET redeemed_at=?,redemption_id=?,user_id=?,session_id=?,session_secret_encrypted=?,signup_created=COALESCE((SELECT signup_flow_id = ? FROM users WHERE id = ?),0)
    WHERE id=? AND redeemed_at IS NULL AND expires_at>?
      AND (max_failed_attempts IS NULL OR failed_attempts<max_failed_attempts)
    RETURNING id`).bind(Date.now(),request.redemptionId,userId,sessionId,encrypted,flow.flowId,userId,row.id,Date.now()).first();
  if (!won) {
    const current = await env.DB.prepare("SELECT redemption_id FROM email_login_challenges WHERE id=?").bind(row.id).first<{ redemption_id:string|null }>();
    if (current?.redemption_id !== request.redemptionId) throw refused();
  }
  return { challengeId:row.id,redemptionId:request.redemptionId };
  } catch (error) {
    observeSignup(env, flow, 'signup_failed', request.method, { result: 'failed', clientPlatform });
    throw error;
  }
}

export async function deliverEmailLogin(env: Env, challengeId: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT delivery_payload_encrypted FROM email_login_challenges
    WHERE id=? AND delivery_sent_at IS NULL AND redeemed_at IS NULL AND expires_at>?`)
    .bind(challengeId,Date.now()).first<{ delivery_payload_encrypted:string }>();
  if (!row) return;
  const payload = DeliverySchema.parse(await openEmailLoginSecret(env,challengeId,row.delivery_payload_encrypted));
  const outcome = await sendEmail(env,{ recipientEmail:payload.email,from:payload.from,text:payload.text,subject:payload.subject,
    sender:"transactional",durableDelivery:"review",idempotencyKey:`email-login:${challengeId}`,category:"email-login",region:env.AVALON_REGION,
    errors:{ unavailable:{ code:"email_login_delivery_unavailable",message:"Sign-in email delivery is unavailable" },
      failed:{ code:"email_login_delivery_failed",message:"Sign-in email delivery failed" } } });
  if (outcome === "sent") await env.DB.prepare("UPDATE email_login_challenges SET delivery_sent_at=? WHERE id=?")
    .bind(Date.now(),challengeId).run();
}

export async function recoverEmailLoginDeliveries(env: Env): Promise<void> {
  if (!env.EMAIL_LOGIN_POLICY_JSON) return;
  const rows = await env.DB.prepare(`SELECT id FROM email_login_challenges
    WHERE delivery_sent_at IS NULL AND redeemed_at IS NULL AND expires_at>? ORDER BY created_at,id`)
    .bind(Date.now()).all<{ id:string }>();
  for (const row of rows.results) {
    try { await deliverEmailLogin(env,row.id); }
    catch (error) { logWarn(env,"email_login_delivery_pending",{ challenge_id:row.id,
      code: error instanceof ApiError ? error.diagnosticCode ?? error.code : "email_login_delivery_attempt_failed" }); }
  }
}

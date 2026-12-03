/**
 * Unclaimed accounts: the Expo app's first launch makes an account and an
 * Organization with no sign-in, and a later Google, Apple or email sign-in
 * claims that account in place. `docs/unclaimed-accounts.md` owns the design.
 */
import { IDENTITY_REGION } from "@rally/contracts/regions";
import { DEVICE_ALREADY_USED, UNCLAIMED_EMAIL_DOMAIN, mobileDeviceClientData, type MobileDeviceSignIn } from "@rally/contracts/mobile-device";
import { newId, nowIso } from "@rally/db";
import type { Session } from "@rally/contracts";
import type { Env, IdentityAuthContext } from "../env";
import { ApiError } from "../lib/api-error";
import { base64UrlToBytes, sha256 } from "../lib/crypto";
import { logInfo, logWarn, diagnosticErrorCode } from "../observability/logger";
import { AuthService, verifyAccessToken } from "./auth-service";
import { PlatformOnboardingService } from "./platform-onboarding-service";
import { WorkspaceService } from "./workspace-service";
import { asUserId, asWorkspaceId } from "@rally/contracts";
import { workspaceDOName } from "../durable-objects/names";
import { durableObjectStubForWorkspace } from "../lib/durable-object-namespace";
import {
  queryDeviceCheckBits, setDeviceCheckBits, verifyAppAttestation, verifyAppTransaction,
  type DeviceCheckConfig,
} from "./apple-device-attestation";

/** `users.name` is required; this is what an unclaimed account is called until it signs in. */
const UNCLAIMED_NAME = "Rally user";
/** The Organization made beside it. The person can rename it. */
const UNCLAIMED_ORGANIZATION_NAME = "Personal";
/** `user_login_identities.provider` for the Keychain secret. */
export const DEVICE_LOGIN_PROVIDER = "device";

type Policy = "off" | "attested" | "unattested";



/**
 * `MOBILE_UNCLAIMED_ACCOUNTS`. Unset is `off`, so a deployment creates nothing
 * until someone turns it on. `unattested` skips Apple's proofs, which only a
 * development deployment may do: a simulator has no App Attest.
 */
export function unclaimedAccountPolicy(env: Pick<Env, "MOBILE_UNCLAIMED_ACCOUNTS" | "APP_ENV">): Policy {
  const value = env.MOBILE_UNCLAIMED_ACCOUNTS?.trim() || "off";
  if (value !== "off" && value !== "attested" && value !== "unattested") {
    throw new ApiError(503, "unclaimed_accounts_misconfigured", "Rally could not start here");
  }
  if (value === "unattested" && env.APP_ENV !== "development") {
    throw new ApiError(503, "unclaimed_accounts_misconfigured", "Rally could not start here");
  }
  return value;
}

/** `APPLE_APP_ATTEST_APP_ID` is `<team id>.<bundle id>`, Apple's App ID; DeviceCheck and StoreKit need its halves. */
function appleApp(env: Env): { appId: string; teamId: string; bundleId: string; environment: "production" | "development" } {
  const appId = env.APPLE_APP_ATTEST_APP_ID?.trim();
  const match = appId ? /^([A-Z0-9]{10})\.(.+)$/u.exec(appId) : null;
  if (!appId || !match) throw new ApiError(503, "app_attest_not_configured", "Rally could not start here");
  const environment = env.APPLE_DEVICE_INTEGRITY_ENVIRONMENT === "development" ? "development" : "production";
  return { appId, teamId: match[1]!, bundleId: match[2]!, environment };
}

function deviceCheckConfig(env: Env, app: ReturnType<typeof appleApp>): DeviceCheckConfig {
  if (!env.APPLE_DEVICE_CHECK_KEY_ID?.trim() || !env.APPLE_DEVICE_CHECK_PRIVATE_KEY?.trim()) {
    throw new ApiError(503, "device_check_not_configured", "Rally could not start here");
  }
  return { teamId: app.teamId, keyId: env.APPLE_DEVICE_CHECK_KEY_ID.trim(),
    privateKey: env.APPLE_DEVICE_CHECK_PRIVATE_KEY, environment: app.environment };
}

/** A switch chose another account for this one's work; only that account finishes it. */
export function unclaimedAccountMoving(): ApiError {
  return new ApiError(409, "unclaimed_account_moving", "Your work here is already moving to another Rally account. Sign in with that account to finish.");
}

function deviceAlreadyUsed(): ApiError {
  return new ApiError(409, DEVICE_ALREADY_USED, "Sign in to keep using Rally on this device.");
}

type Claim = { signal: "app_attest_key" | "app_transaction"; value: string };
type Admission = { claims: Claim[]; afterCreate?: () => Promise<void> };

/**
 * Checks what Apple says about the device before a new account. Each proof
 * that identifies a device or an Apple Account becomes a claim recorded with
 * the account, so the same one cannot make a second.
 */
async function admitNewDevice(env: Env, input: MobileDeviceSignIn, policy: Policy): Promise<Admission> {
  if (policy === "unattested") return { claims: [] };
  const app = appleApp(env);
  const deviceCheck = deviceCheckConfig(env, app);
  if (!input.attestation || !input.deviceCheckToken) {
    throw new ApiError(401, "device_attestation_required", "Sign in to use Rally on this device.");
  }
  const clientDataHash = base64UrlToBytes(await sha256(mobileDeviceClientData(input)));
  const attested = await verifyAppAttestation({ keyId: input.attestation.keyId, object: input.attestation.object,
    clientDataHash, appId: app.appId, environment: app.environment });
  const claims: Claim[] = [{ signal: "app_attest_key", value: attested.keyId }];
  // The App Store download names the Apple Account across devices and
  // reinstalls, but only from iOS 18.4, and a build Xcode installed has none
  // Apple signed. It is a second key when present, never a requirement.
  if (input.appTransaction) {
    const transaction = await verifyAppTransaction({ jws: input.appTransaction, bundleId: app.bundleId });
    if (transaction.appTransactionId) claims.push({ signal: "app_transaction", value: transaction.appTransactionId });
  }
  const bits = await queryDeviceCheckBits(deviceCheck, input.deviceCheckToken);
  if (!("unset" in bits) && bits.bit0) {
    logInfo(env, "unclaimed_account_refused", { signal: "device_check" });
    throw deviceAlreadyUsed();
  }
  const token = input.deviceCheckToken;
  return { claims, afterCreate: () => setDeviceCheckBits(deviceCheck, token, { bit0: true, bit1: "unset" in bits ? false : bits.bit1 }) };
}

export class UnclaimedAccountService {
  constructor(private readonly env: Env, private readonly defer: (work: Promise<unknown>) => void) {}

  /**
   * Restores the account a known secret names, or makes one. Answers an
   * identity session, bound to no Organization, for the browser cookie, and the
   * Organization the account owns.
   */
  async signIn(input: MobileDeviceSignIn, requestLocation?: unknown): Promise<{ session: Session; workspaceId: string; created: boolean }> {
    if (this.env.AVALON_REGION !== IDENTITY_REGION) {
      throw new ApiError(409, "global_identity_required", "Sign in through Rally's identity deployment");
    }
    const subject = await sha256(input.secret);
    let userId = await this.findBySecret(subject);
    let created = false;
    if (!userId) {
      // Read only to create: a restore needs nothing but the secret, so a
      // policy mistake can stop new accounts but never lock out existing ones.
      const policy = unclaimedAccountPolicy(this.env);
      if (policy === "off") throw new ApiError(403, "unclaimed_accounts_disabled", "Sign in to use Rally.");
      const admission = await admitNewDevice(this.env, input, policy);
      userId = await this.create(subject, admission.claims);
      created = userId !== null;
      // Two first launches racing on one secret: the loser restores the winner's.
      userId ??= await this.findBySecret(subject);
      if (!userId) throw deviceAlreadyUsed();
      if (created && admission.afterCreate) {
        this.defer(admission.afterCreate().catch((error: unknown) => {
          // The account exists; only the device's mark is missing, so the next
          // reset of this device could make one more. Logged by name to notice.
          logWarn(this.env, "unclaimed_device_check_mark_failed", { code: diagnosticErrorCode(error, "device_check_update_failed") });
        }));
      }
    }
    const auth = new AuthService(this.env);
    const session = await auth.createDeviceIdentitySession(userId, subject);
    const workspaceId = await this.ensureOrganization(session, userId, requestLocation);
    if (created) logInfo(this.env, "unclaimed_account_created", { userId, workspaceId });
    return { session, workspaceId, created };
  }

  private async findBySecret(subject: string): Promise<string | null> {
    const row = await this.env.DB.prepare(
      `SELECT users.id FROM user_login_identities identity JOIN users ON users.id = identity.user_id
       WHERE identity.provider = ? AND identity.subject = ? AND users.unclaimed_at IS NOT NULL`,
    ).bind(DEVICE_LOGIN_PROVIDER, subject).first<{ id: string }>();
    return row?.id ?? null;
  }

  /** One batch: a claim already recorded aborts it, and nothing is left behind. */
  private async create(subject: string, claims: readonly Claim[]): Promise<string | null> {
    const id = newId();
    const at = nowIso();
    try {
      await this.env.DB.batch([
        this.env.DB.prepare(
          `INSERT INTO users (id, email, name, avatar_url, created_at, updated_at, platform_user_id, unclaimed_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
        ).bind(id, `${id}@${UNCLAIMED_EMAIL_DOMAIN}`, UNCLAIMED_NAME, at, at, id, at),
        this.env.DB.prepare(
          "INSERT INTO user_login_identities (provider, subject, user_id, verified_at) VALUES (?, ?, ?, ?)",
        ).bind(DEVICE_LOGIN_PROVIDER, subject, id, at),
        ...claims.map((claim) => this.env.DB.prepare(
          "INSERT INTO unclaimed_device_claims (signal, value, user_id, created_at) VALUES (?, ?, ?, ?)",
        ).bind(claim.signal, claim.value, id, at)),
      ]);
      return id;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("unclaimed_device_claims")) {
        // The constraint message names the columns, not the values: ask which
        // proof was already used. Refusals are rare, so the read is cheap.
        const used = await this.env.DB.prepare(
          `SELECT signal FROM unclaimed_device_claims WHERE ${claims.map(() => "(signal = ? AND value = ?)").join(" OR ")}`,
        ).bind(...claims.flatMap((claim) => [claim.signal, claim.value])).all<{ signal: string }>();
        logInfo(this.env, "unclaimed_account_refused", { signal: used.results.map((row) => row.signal).sort().join(",") });
        throw deviceAlreadyUsed();
      }
      if (message.includes("user_login_identities")) return null;
      throw error;
    }
  }

  /**
   * The account's Organization, made on first use. The operation id is the
   * account's own id, so a retry, or a launch after one that failed halfway,
   * finishes the same Organization rather than starting a second.
   */
  private async ensureOrganization(session: Session, userId: string, requestLocation: unknown): Promise<string> {
    const owned = await this.env.DB.prepare(
      `SELECT workspace_id FROM workspace_members WHERE user_id = ? AND status = 'active'
       ORDER BY joined_at LIMIT 1`,
    ).bind(userId).first<{ workspace_id: string }>();
    if (owned) return owned.workspace_id;
    const claims = await verifyAccessToken(this.env, session.accessToken);
    const auth: IdentityAuthContext = { sessionId: claims.sessionId, userId: claims.userId, workspaceId: null, region: this.env.AVALON_REGION, role: null };
    const workspaceSession = await new PlatformOnboardingService(this.env, auth)
      .createWorkspace(UNCLAIMED_ORGANIZATION_NAME, IDENTITY_REGION, requestLocation, userId);
    // The bearer that path answers with is never handed to a browser.
    await new AuthService(this.env).logout({ sessionId: (await verifyAccessToken(this.env, workspaceSession.accessToken)).sessionId });
    if (!workspaceSession.workspace) throw new ApiError(500, "unclaimed_organization_missing", "Rally could not start here");
    return workspaceSession.workspace.id;
  }

  /**
   * After a sign-in that already uses Rally: moves the unclaimed account's
   * Organization to that person when it holds a Canvas or a Sidekick, and
   * answers it; an empty one stays behind, answering null, so a reinstall does
   * not add an empty "Personal" to their list each time. The person is added
   * as an owner with no email, the unclaimed account's work is handed to them
   * (`WorkspaceDO.handOffMemberWork`), and the unclaimed account is removed.
   * Each is the product's own write; nothing rewrites a user id.
   */
  async moveOrganization(unclaimedUserId: string, toUserId: string): Promise<string | null> {
    // Moving to itself would fix a destination no one can finish, locking out
    // every later claim; refused before the column is written.
    if (unclaimedUserId === toUserId) throw new ApiError(409, "unclaimed_account_self_move", "Sign in with Apple, Google or email to keep your work.");
    // One destination, fixed before anyone is admitted: of two switches racing
    // to different people only one sets it, so only one becomes an owner. The
    // same switch retried finds its own value and carries on. A claim in place
    // refuses once it is set, and an account already claimed sets nothing.
    const bound = await this.env.DB.prepare(
      `UPDATE users SET unclaimed_moving_to = ?2 WHERE id = ?1 AND unclaimed_at IS NOT NULL
         AND (unclaimed_moving_to IS NULL OR unclaimed_moving_to = ?2)`,
    ).bind(unclaimedUserId, toUserId).run();
    if (Number(bound.meta.changes ?? 0) !== 1) throw unclaimedAccountMoving();
    const owned = await this.env.DB.prepare(
      `SELECT member.workspace_id FROM workspace_members member JOIN users account ON account.id = member.user_id
       WHERE member.user_id = ? AND member.status = 'active' AND member.role = 'owner' AND account.unclaimed_at IS NOT NULL
       ORDER BY member.joined_at LIMIT 1`,
    ).bind(unclaimedUserId).first<{ workspace_id: string }>();
    if (!owned) return null;
    const workspaceId = asWorkspaceId(owned.workspace_id);
    const object = await durableObjectStubForWorkspace(this.env, this.env.WORKSPACE_DOS, workspaceId,
      workspaceDOName(this.env.AVALON_REGION, workspaceId));
    const work = await object.memberWork({ workspaceId, userId: unclaimedUserId });
    if (work.canvases + work.sidekicks === 0) return null;
    const as = (userId: string) => ({ sessionId: `unclaimed-move:${workspaceId}`, workspaceId, userId: asUserId(userId),
      region: this.env.AVALON_REGION, role: "owner" as const });
    await new WorkspaceService(this.env, as(unclaimedUserId)).admitAccount(toUserId, "owner", { notify: false });
    const handed = await object.handOffMemberWork({ workspaceId, fromUserId: unclaimedUserId, toUserId });
    // A refused step leaves that Canvas unshared or that Sidekick running as
    // the unclaimed account until it stops; the person still owns and opens it.
    if (handed.refused.length > 0) logWarn(this.env, "unclaimed_organization_hand_off_refused", { workspaceId, refused: handed.refused.join(",") });
    await new WorkspaceService(this.env, as(toUserId)).removeMember(unclaimedUserId);
    logInfo(this.env, "unclaimed_organization_moved", { workspaceId, canvases: handed.canvases, sidekicks: handed.sidekicks });
    return workspaceId;
  }

  /** Whether a switch has already chosen the account this one's work moves to. */
  async moving(unclaimedUserId: string): Promise<boolean> {
    const row = await this.env.DB.prepare("SELECT unclaimed_moving_to FROM users WHERE id = ?")
      .bind(unclaimedUserId).first<{ unclaimed_moving_to: string | null }>();
    return Boolean(row?.unclaimed_moving_to);
  }

  /** Ends the Keychain secret's sign-in once the device has gone to another account. */
  async retire(unclaimedUserId: string): Promise<void> {
    await this.env.DB.prepare("DELETE FROM user_login_identities WHERE user_id = ? AND provider = ?")
      .bind(unclaimedUserId, DEVICE_LOGIN_PROVIDER).run();
  }
}

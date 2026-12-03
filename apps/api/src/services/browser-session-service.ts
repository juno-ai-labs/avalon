import { UserSchema, asUserId, asWorkspaceId, type Session } from "@rally/contracts";
import type { Env, IdentityAuthContext } from "../env";
import { ApiError } from "../lib/api-error";
import { hmacSha256, sha256 } from "../lib/crypto";
import { authenticateSession } from "./session-authentication";
import { AuthService, verifyAccessToken, sessionRenewalPolicy } from "./auth-service";
import { claimScopeInvitations } from "./scope-invitation-claims";
import { SupportAccessService } from "./support-access";

import { BrowserSessionSchema, type BrowserSession } from "@rally/contracts/browser-session";
export { BrowserSessionSchema, BrowserWorkspacesSchema, MobileClaimSessionSchema, MobileDeviceSessionSchema } from "@rally/contracts/browser-session";

/**
 * What an unclaimed account is told when it reaches something that needs a
 * real identity (`docs/unclaimed-accounts.md`). The client answers it by
 * offering sign-in, which claims the account.
 */
export function unclaimedRefusal(): ApiError {
  return new ApiError(403, "sign_in_required", "Sign in to do this. Your Canvases stay with you.");
}

/**
 * Business routes an unclaimed account may not reach through the browser
 * adapter, by method and path: sharing and adding people, connecting another
 * service, paying, and making another Organization each need a real identity.
 * Every connection write is refused as one family, so a connector route added
 * later is covered without joining this list. Reads and deletes stay open.
 */
const CLAIM_REQUIRED_ROUTES: readonly RegExp[] = [
  /^POST \/sharing$/u,
  /^POST \/workspace\/(members|invitations)$/u,
  // Every billing write, checkout, the Stripe portal (which can add a card and
  // turn a trial paid) and overages: a paid Organization with no way back in
  // would be lost with the device.
  /^(POST|PUT|PATCH|DELETE) \/workspace\/billing(\/|$)/u,
  /^(POST|PUT|PATCH) \/connections(\/|$)/u,
];

export function requiresClaimedAccount(method: string, path: string): boolean {
  const request = `${method.toUpperCase()} ${path}`;
  return CLAIM_REQUIRED_ROUTES.some((route) => route.test(request));
}

/** A credential index into the ordinary session ledger, never a second user identity. */
export class BrowserSessionService {
  constructor(private readonly env: Env) {}

  async register(session: Session): Promise<{ credential:string; expiresAt:string; session: BrowserSession }> {
    const claims = await verifyAccessToken(this.env, session.accessToken);
    if (claims.workspaceId !== null) {
      throw new ApiError(500,"browser_identity_session_required","A browser session must start unbound to a workspace");
    }
    await authenticateSession(this.env,claims);
    // Email redemption retries recover the same cookie without storing a
    // readable credential or invalidating a different tab's successful login.
    const credential = await hmacSha256(this.env.SESSION_SIGNING_KEY,
      JSON.stringify(["browser-session",claims.sessionId,session.refreshToken]));
    await this.env.DB.prepare("INSERT INTO browser_sessions(session_id,credential_hash) VALUES (?,?) ON CONFLICT(session_id) DO NOTHING")
      .bind(claims.sessionId,await sha256(credential)).run();
    // Before the description below, so it lists any Organization this joined.
    await claimScopeInvitations(this.env,claims.userId);
    const auth = await this.read(credential);
    const description = await this.describe(auth);
    return { credential, expiresAt: description.expiresAt, session: description };
  }

  async read(credential: string, workspaceId?: string): Promise<IdentityAuthContext> {
    const resolved = await this.resolve(credential, workspaceId);
    return authenticateSession(this.env, { sessionId: resolved.sessionId, userId: resolved.userId,
      workspaceId: resolved.workspaceId, region: resolved.region });
  }

  /** As `read`, refusing an unclaimed account by name: what follows needs a real identity. */
  async readClaimed(credential: string, workspaceId?: string): Promise<IdentityAuthContext> {
    const { unclaimed, ...resolved } = await this.resolve(credential, workspaceId);
    if (unclaimed) throw unclaimedRefusal();
    return authenticateSession(this.env, resolved);
  }

  /** Resolve the root cookie binding; ordinary middleware authenticates the target once. */
  async resolve(credential: string, workspaceId?: string) {
    const selected = workspaceId === undefined ? "root.id" : "selected.session_id";
    const join = workspaceId === undefined ? "" : "JOIN browser_workspace_sessions selected ON selected.browser_session_id=browser.session_id AND selected.workspace_id=?";
    const row = await this.env.DB.prepare(`SELECT target.id,target.user_id,target.workspace_id,account.unclaimed_at
      FROM browser_sessions browser JOIN sessions root ON root.id=browser.session_id
      JOIN users account ON account.id=root.user_id
      ${join} JOIN sessions target ON target.id=${selected}
        AND (target.user_id=root.user_id OR target.impersonator_user_id=root.user_id)
      WHERE browser.credential_hash=? AND root.workspace_id IS NULL AND root.region=?
        AND root.revoked_at IS NULL AND root.expires_at>? AND target.region=?`)
      .bind(...(workspaceId === undefined ? [] : [workspaceId]),await sha256(credential),this.env.AVALON_REGION,
        new Date().toISOString(),this.env.AVALON_REGION)
      .first<{ id:string;user_id:string;workspace_id:string|null;unclaimed_at:string|null }>();
    if (!row || row.workspace_id !== (workspaceId ?? null)) throw new ApiError(401,"browser_session_required","Sign in to continue");
    return { sessionId:row.id,userId:asUserId(row.user_id),
      workspaceId:row.workspace_id === null ? null : asWorkspaceId(row.workspace_id),region:this.env.AVALON_REGION,
      unclaimed:row.unclaimed_at !== null };
  }

  async describe(auth: IdentityAuthContext) {
    const row = await this.env.DB.prepare("SELECT id,email,name,avatar_url,timezone,created_at,unclaimed_at FROM users WHERE id=?")
      .bind(auth.userId).first<{ id:string;email:string;name:string;avatar_url:string|null;timezone:string;created_at:string;unclaimed_at:string|null }>();
    if (!row) throw new ApiError(401,"browser_session_required","Sign in to continue");
    const workspace = auth.workspaceId === null ? null
      : (await new AuthService(this.env).listRegionalWorkspaces(auth.userId)).find((entry) => entry.id === auth.workspaceId);
    if (auth.workspaceId !== null && !workspace) throw new ApiError(401,"session_revoked","Workspace access has ended");
    const impersonator = auth.impersonatorUserId === undefined ? null
      : await new AuthService(this.env).loadImpersonator(auth.impersonatorUserId);
    return BrowserSessionSchema.parse({ user:UserSchema.parse({ id:row.id,email:row.email,name:row.name,
      avatarUrl:row.avatar_url,timezone:row.timezone,createdAt:row.created_at }),workspace,
      ...(impersonator ? { impersonator } : {}),
      ...(row.unclaimed_at === null ? {} : { unclaimed:true as const }),
      expiresAt:await this.expiry(auth.sessionId) });
  }

  async select(credential: string, workspaceId: string) {
    const root = await this.read(credential);
    try { return await this.describe(await this.read(credential,workspaceId)); }
    catch (error) { if (!(error instanceof ApiError) || error.status !== 401) throw error; }
    const previous = await this.env.DB.prepare("SELECT session_id FROM browser_workspace_sessions WHERE browser_session_id=? AND workspace_id=?")
      .bind(root.sessionId,workspaceId).first<{ session_id:string }>();
    const service = new AuthService(this.env);
    const session = await service.createRegionalSession(root.userId,workspaceId);
    const claims = await verifyAccessToken(this.env,session.accessToken);
    // A workspace session must never outlive the browser identity that owns it.
    await this.env.DB.prepare("UPDATE sessions SET expires_at=MIN(expires_at,(SELECT expires_at FROM sessions WHERE id=?)) WHERE id=?")
      .bind(root.sessionId,claims.sessionId).run();
    const inserted = await this.env.DB.prepare(`INSERT INTO browser_workspace_sessions(browser_session_id,workspace_id,session_id)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE id=? AND revoked_at IS NULL AND expires_at>?)
      ON CONFLICT(browser_session_id,workspace_id) DO UPDATE SET session_id=excluded.session_id
      WHERE browser_workspace_sessions.session_id IS ? RETURNING session_id`)
      .bind(root.sessionId,workspaceId,claims.sessionId,root.sessionId,new Date().toISOString(),previous?.session_id ?? null)
      .first<{ session_id:string }>();
    if (!inserted) await service.logout({ sessionId:claims.sessionId });
    return this.describe(await this.read(credential,workspaceId));
  }

  /**
   * Open a support session for this browser in `workspaceId`
   * (`docs/impersonation.md`). It takes the Organization's slot in this
   * browser, so the tab that opens it acts as the chosen person; whatever held
   * the slot before is signed out, and `endSupport` gives it back.
   */
  async selectSupport(credential: string, input: { workspaceId: string; userId: string }) {
    const root = await this.read(credential);
    const { sessionId } = await new SupportAccessService(this.env,root).start(input);
    const service = new AuthService(this.env);
    await this.env.DB.prepare("UPDATE sessions SET expires_at=MIN(expires_at,(SELECT expires_at FROM sessions WHERE id=?)) WHERE id=?")
      .bind(root.sessionId,sessionId).run();
    const [previous] = await this.env.DB.batch([
      this.env.DB.prepare("SELECT session_id FROM browser_workspace_sessions WHERE browser_session_id=? AND workspace_id=?")
        .bind(root.sessionId,input.workspaceId),
      this.env.DB.prepare(`INSERT INTO browser_workspace_sessions(browser_session_id,workspace_id,session_id)
        VALUES (?,?,?) ON CONFLICT(browser_session_id,workspace_id) DO UPDATE SET session_id=excluded.session_id`)
        .bind(root.sessionId,input.workspaceId,sessionId),
    ]);
    const replaced = (previous?.results?.[0] as { session_id?: string } | undefined)?.session_id;
    if (replaced && replaced !== sessionId) await service.logout({ sessionId:replaced });
    return this.describe(await this.read(credential,input.workspaceId));
  }

  /** End this browser's support session in `workspaceId`, if it holds one. */
  async endSupport(credential: string, workspaceId: string): Promise<void> {
    const root = await this.read(credential);
    const row = await this.env.DB.prepare(`DELETE FROM browser_workspace_sessions
      WHERE browser_session_id=? AND workspace_id=? AND session_id IN (
        SELECT id FROM sessions WHERE impersonator_user_id=?) RETURNING session_id`)
      .bind(root.sessionId,workspaceId,root.userId).first<{ session_id:string }>();
    if (row) await new AuthService(this.env).logout({ sessionId:row.session_id });
  }

  async renew(credential: string) {
    const root = await this.read(credential);
    const renewal = sessionRenewalPolicy(this.env);
    const results = await this.env.DB.batch([
      this.env.DB.prepare(`UPDATE sessions SET expires_at=${renewal.expirySql}
        WHERE id=? AND ${renewal.eligibilitySql}`)
        .bind(...renewal.expiryValues,root.sessionId,...renewal.eligibilityValues),
      this.env.DB.prepare(`UPDATE sessions SET expires_at=MIN(${renewal.expirySql},
        (SELECT expires_at FROM sessions WHERE id=?)) WHERE id IN (
          SELECT session_id FROM browser_workspace_sessions WHERE browser_session_id=?)
        AND ${renewal.eligibilitySql}`)
        .bind(...renewal.expiryValues,root.sessionId,root.sessionId,...renewal.eligibilityValues),
    ]);
    if (results[0]?.meta.changes !== 1) throw new ApiError(401,"browser_session_required","Sign in to continue");
    return this.describe(await this.read(credential));
  }

  async logout(credential: string): Promise<void> {
    const row = await this.env.DB.prepare("SELECT session_id FROM browser_sessions WHERE credential_hash=?")
      .bind(await sha256(credential)).first<{ session_id:string }>();
    if (!row) return;
    // End identity first: racing workspace activations can no longer admit a
    // browser request. Ordinary logout publishes each socket revocation.
    const service = new AuthService(this.env);
    await service.logout({ sessionId:row.session_id });
    const children = await this.env.DB.prepare("SELECT session_id FROM browser_workspace_sessions WHERE browser_session_id=?")
      .bind(row.session_id).all<{ session_id:string }>();
    await Promise.all(children.results.map((child) => service.logout({ sessionId:child.session_id })));
  }

  private async expiry(sessionId: string): Promise<string> {
    const row = await this.env.DB.prepare("SELECT expires_at FROM sessions WHERE id=?").bind(sessionId).first<{ expires_at:string }>();
    if (!row) throw new ApiError(401,"browser_session_required","Sign in to continue");
    return row.expires_at;
  }
}

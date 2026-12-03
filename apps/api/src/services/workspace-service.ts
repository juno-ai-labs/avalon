import type { CanvasSharingDefaultsUpdate } from "@rally/contracts/canvases";
import { isUnclaimedEmail } from "@rally/contracts/mobile-device";
import { initializeOrganizationBilling } from "./billing-coordination";
import { closeOrganizationBilling } from './billing-coordination';
import { resolveModelSelectorVisibleForNewOrgs } from "./client-feature-flags";
import { promoteWorkspaceGuest } from "./workspace-relationship-service";
import type { Region } from "@rally/contracts/regions";
import { MemberPreferencesSchema, PersonalPresentationSchema, type MemberPreferencesUpdate, type UserTimezone } from '@rally/contracts';
import {
  MemberRoleSchema,
  asUserId,
  asWorkspaceId,
  type MemberRole,
  type UserId,
  type PendingWorkspaceInvitation,
  type WorkspaceInvitation,
  type WorkspaceInvitationPreview,
  type WorkspaceInvitationRole,
  type AddWorkspaceMemberResponse,
  type MemoryForgetResponse,
  type MemoryReview,
} from "@rally/contracts";
import { zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import type { OrganizationUsage, PlanId } from "@rally/contracts/usage";
import { readOrganizationUsage, setWorkspacePlan } from "./usage-metering";
import { newId, nowIso } from "@rally/db";
import type { AuthContext, Env, IdentityAuthContext } from "../env";
import { ApiError } from "../lib/api-error";
import { workspaceSlug } from "../lib/workspace-slug";
import { sha256 } from "../lib/crypto";
import { diagnosticErrorCode, logWarn } from "../observability/logger";
import {
  sendWorkspaceInvitationResolutionEmail,
  sendWorkspaceMemberAddedEmail,
} from "./invitation-email-service";
import { dispatchWorkspaceRelationshipChanges } from "./workspace-relationship-delivery";
import { memberByAddress } from "./member-by-address";
import { publishWorkspaceSync } from "./workspace-realtime-service";
import { SlackAgentService } from "./slack-agent-service";
import { workspaceDOName } from "../durable-objects/names";
import { PersonalSystemPromptRecordSchema } from "../durable-objects/personal-system-prompt";
import { forgetReviewedMemory, readMemoryReview } from "./memory-review-service";
import { durableObjectStubForWorkspace } from "../lib/durable-object-namespace";
import {
  emitProductUsageTelemetry,
  resourceTelemetryEventId,
  telemetryJourneyDuration,
} from "../telemetry/product-usage";
import { apiTelemetryEnvelope, emitAuthenticatedApiTelemetry } from "../telemetry/api-emitter";

interface InvitationRow {
  id: string;
  workspace_id: string;
  workspace_name: string;
  workspace_region: Region;
  email: string;
  role: WorkspaceInvitationRole;
  invited_by_name: string;
  invited_by_email: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by_user_id: string | null;
  revoked_at: string | null;
  abandoned_at: string | null;
  created_at: string;
}

async function emitInvitationTerminal(
  env: Env,
  invitation: InvitationRow,
  input: {
    userId: UserId;
    action: "created" | "revoked" | "accepted" | "declined";
    deliveryResult: "success" | "failed" | "not_applicable";
    workspaceBound: boolean;
  },
): Promise<void> {
  const properties = {
    invitationId: invitation.id,
    action: input.action,
    role: invitation.role,
    deliveryResult: input.deliveryResult,
    timeToTerminal: telemetryJourneyDuration(Math.max(0, Date.now() - Date.parse(invitation.created_at))),
  } as const;
  const namespace = { created: 11, revoked: 12, accepted: 13, declined: 14 }[input.action];
  if (input.workspaceBound) {
    emitProductUsageTelemetry(env, {
      workspaceId: asWorkspaceId(invitation.workspace_id),
      userId: input.userId,
      name: "workspace_invitation_terminal",
      properties,
      operationId: invitation.id,
      eventId: resourceTelemetryEventId(invitation.id, namespace),
    });
    return;
  }
  const auth: IdentityAuthContext = {
    sessionId: `telemetry:${invitation.id}`,
    userId: input.userId,
    workspaceId: null,
    region: env.AVALON_REGION,
    role: null,
  };
  await emitAuthenticatedApiTelemetry(env, auth, apiTelemetryEnvelope(
    env,
    "workspace_invitation_terminal",
    properties,
    invitation.id,
    "platform-user",
    env.AVALON_REGION,
    resourceTelemetryEventId(invitation.id, namespace),
  ));
}

export interface ResolvedInvitation {
  id: string;
  workspaceId: string;
  workspaceName: string;
  region: Region;
  email: string;
  role: WorkspaceInvitationRole;
  expiresAt: string;
}

const invitationSelect = `SELECT i.id, i.workspace_id, w.name AS workspace_name,
  w.region AS workspace_region, i.email, i.role, inviter.name AS invited_by_name,
  inviter.email AS invited_by_email,
  i.expires_at, i.accepted_at, i.accepted_by_user_id, i.revoked_at, i.created_at,
  w.abandoned_at
  FROM workspace_invitations i
  JOIN workspaces w ON w.id = i.workspace_id
  JOIN users inviter ON inviter.id = i.invited_by_user_id`;

/**
 * Addresses with a pending invitation to this Organization and no membership
 * in it yet, lower case: the people a picker may name before they join.
 */
export async function pendingInvitees(db: D1Database, workspaceId: string): Promise<Array<{ email: string; invitedAt: string }>> {
  const result = await db.prepare(
    `SELECT i.email, i.created_at
     FROM workspace_invitations i
     JOIN workspaces w ON w.id = i.workspace_id
     WHERE i.workspace_id = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL
       AND w.abandoned_at IS NULL AND i.expires_at > ?
       AND NOT EXISTS (
         SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = i.workspace_id AND u.email = i.email COLLATE NOCASE
       )
     ORDER BY i.email COLLATE NOCASE`,
  )
    .bind(workspaceId, nowIso())
    .all<{ email: string; created_at: string }>();
  return (result.results ?? []).map((row) => ({ email: row.email.toLowerCase(), invitedAt: String(row.created_at) }));
}

function invitationStatus(row: InvitationRow): WorkspaceInvitation["status"] {
  if (row.abandoned_at) return "revoked";
  if (row.accepted_at) return "accepted";
  if (row.revoked_at) return "revoked";
  if (Date.parse(row.expires_at) <= Date.now()) return "expired";
  return "pending";
}

function mapInvitation(row: InvitationRow): WorkspaceInvitation {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: invitationStatus(row),
    invitedByName: row.invited_by_name,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
  };
}

async function loadInvitationById(env: Env, invitationId: string): Promise<InvitationRow | null> {
  return env.DB.prepare(`${invitationSelect} WHERE i.id = ?`)
    .bind(invitationId)
    .first<InvitationRow>();
}

function mapPendingInvitation(row: InvitationRow): PendingWorkspaceInvitation {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    region: row.workspace_region,
    email: row.email,
    role: row.role,
    invitedByName: row.invited_by_name,
    expiresAt: row.expires_at,
  };
}

export async function resolveInvitationToken(env: Env, token: string): Promise<ResolvedInvitation> {
  const row = await env.DB.prepare(`${invitationSelect} WHERE i.token_hash = ?`)
    .bind(await sha256(token))
    .first<InvitationRow>();
  if (!row || invitationStatus(row) !== "pending") {
    throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
  }
  if (row.workspace_region !== env.AVALON_REGION) {
    throw new ApiError(409, "region_mismatch", "This invitation belongs to another data region");
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    region: row.workspace_region,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
  };
}

export async function acceptInvitationForUser(
  env: Env,
  invitationId: string,
  user: { id: string; email: string; name?: string },
): Promise<string> {
  const invitation = await loadInvitationById(env, invitationId);
  if (
    !invitation
    || invitation.abandoned_at
    || invitation.revoked_at
    || Date.parse(invitation.expires_at) <= Date.now()
  ) {
    throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
  }
  if (invitation.workspace_region !== env.AVALON_REGION) {
    throw new ApiError(409, "region_mismatch", "This invitation belongs to another data region");
  }
  if (user.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
    throw new ApiError(403, "invitation_email_mismatch", `Sign in with ${invitation.email} to accept this invitation`);
  }
  if (invitation.accepted_at) {
    if (invitation.accepted_by_user_id !== user.id) {
      throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
    }
    await dispatchWorkspaceRelationshipChanges(env, { workspaceId: invitation.workspace_id, userId: user.id })
      .catch((error: unknown) => logWarn(env, "workspace_relationship_dispatch_failed", {
        workspace_id: invitation.workspace_id, user_id: user.id,
        error: diagnosticErrorCode(error, "workspace_relationship_dispatch_failed"),
      }));
    await recordSlackIdentityForMember(env, invitation.workspace_id, user);
    return invitation.workspace_id;
  }

  const acceptedAt = nowIso();
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE workspace_invitations SET accepted_at = ?, accepted_by_user_id = ?
       WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
         AND EXISTS (
           SELECT 1 FROM workspaces w
           WHERE w.id = workspace_invitations.workspace_id AND w.abandoned_at IS NULL
         )`,
    ).bind(acceptedAt, user.id, invitation.id, acceptedAt),
    env.DB.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       SELECT i.workspace_id, ?, i.role, 'active', ?
       FROM workspace_invitations i
       JOIN workspaces w ON w.id = i.workspace_id AND w.abandoned_at IS NULL
       WHERE i.id = ? AND i.accepted_at = ? AND i.accepted_by_user_id = ?
         AND i.revoked_at IS NULL
       ON CONFLICT(workspace_id, user_id) DO UPDATE SET
         access_class = 'member',
         role = CASE
           WHEN workspace_members.role = 'owner' THEN 'owner'
           WHEN workspace_members.role = 'admin' THEN 'admin'
           ELSE excluded.role
         END,
         status = 'active',
         joined_at = COALESCE(workspace_members.joined_at, excluded.joined_at)`,
    ).bind(user.id, acceptedAt, invitation.id, acceptedAt, user.id),
  ]);
  const transitioned = Number(results[0]?.meta?.changes ?? 0) === 1;
  if (!transitioned) {
    const raced = await loadInvitationById(env, invitation.id);
    if (raced?.accepted_by_user_id !== user.id) {
      throw new ApiError(409, "invitation_already_used", "This invitation has already been accepted");
    }
  }
  // The membership trigger recorded the delivery with the write. Dispatch now
  // so General and the Personal Channel do not wait for scheduled recovery.
  await dispatchWorkspaceRelationshipChanges(env, { workspaceId: invitation.workspace_id, userId: user.id })
    .catch((error: unknown) => logWarn(env, "workspace_relationship_dispatch_failed", {
      workspace_id: invitation.workspace_id, user_id: user.id,
      error: diagnosticErrorCode(error, "workspace_relationship_dispatch_failed"),
    }));
  if (transitioned) {
    // The membership is committed; project the new member's search decisions
    // so their first search is complete. A failed publish leaves that member
    // to the after-response fill, which the warning is there to notice.
    try { await publishWorkspaceSync(env, invitation.workspace_id, ["member_directory"], { memberUserIds: [user.id] }); }
    catch (error) {
      logWarn(env, "search_authorization_member_push_failed", { workspace_id: invitation.workspace_id, user_id: user.id,
        error_code: error instanceof Error ? error.message : "unknown" });
    }
    await notifyInvitationResolution(env, invitation, user, "accepted");
    await emitInvitationTerminal(env, invitation, {
      userId: asUserId(user.id),
      action: "accepted",
      deliveryResult: "not_applicable",
      workspaceBound: true,
    }).catch(() => undefined);
  }
  await recordSlackIdentityForMember(env, invitation.workspace_id, user);
  return invitation.workspace_id;
}

async function recordSlackIdentityForMember(
  env: Env,
  workspaceId: string,
  user: { id: string; email: string },
): Promise<void> {
  try {
    await new SlackAgentService(env).recordSlackIdentityForMember(
      workspaceId,
      user.id,
      user.email,
    );
  } catch (error) {
    // Membership acceptance is authoritative. The Slack identity is a
    // recoverable convenience the member's explicit link also records.
    logWarn(env, "slack_member_identity_record_failed", {
      workspace_id: workspaceId,
      user_id: user.id,
      reason: error instanceof Error ? error.message : "unknown",
    });
  }
}

export async function declineInvitationForUser(
  env: Env,
  invitationId: string,
  user: { id: string; email: string; name?: string },
): Promise<void> {
  const invitation = await loadInvitationById(env, invitationId);
  if (!invitation || invitationStatus(invitation) !== "pending") {
    throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
  }
  if (invitation.workspace_region !== env.AVALON_REGION) {
    throw new ApiError(409, "region_mismatch", "This invitation belongs to another data region");
  }
  if (user.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
    throw new ApiError(403, "invitation_email_mismatch", `Sign in with ${invitation.email} to decline this invitation`);
  }

  const at = nowIso();
  const result = await env.DB.prepare(
    `UPDATE workspace_invitations SET revoked_at = ?
     WHERE id = ? AND email = ? COLLATE NOCASE
       AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
  )
    .bind(at, invitationId, user.email, at)
    .run();
  if (Number(result.meta.changes ?? 0) !== 1) {
    throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
  }
  await notifyInvitationResolution(env, invitation, user, "declined");
  await emitInvitationTerminal(env, invitation, {
    userId: asUserId(user.id),
    action: "declined",
    deliveryResult: "not_applicable",
    workspaceBound: false,
  }).catch(() => undefined);
}

async function notifyInvitationResolution(
  env: Env,
  invitation: InvitationRow,
  user: { email: string; name?: string },
  outcome: "accepted" | "declined",
): Promise<void> {
  try {
    await sendWorkspaceInvitationResolutionEmail(env, {
      id: invitation.id,
      outcome,
      recipientEmail: invitation.invited_by_email,
      workspaceName: invitation.workspace_name,
      workspaceId: invitation.workspace_id,
      inviteeEmail: user.email,
      ...(user.name ? { inviteeName: user.name } : {}),
      role: invitation.role,
      region: invitation.workspace_region,
    });
  } catch (error) {
    // `workspace_region`, not `region`: the Global control plane resolves
    // invitations for regional workspaces, so the two can disagree and the logger
    // already records the region the Worker ran in.
    logWarn(env, "invitation_resolution_email_delivery_failed", {
      invitation_id: invitation.id,
      outcome,
      workspace_region: invitation.workspace_region,
      reason: error instanceof ApiError ? error.code : "unknown_error",
    });
  }
}

export class WorkspaceService {
  constructor(private readonly env: Env, private readonly auth: AuthContext) {}

  /**
   * The Organization's profile as this person sees it. Guests read it too: the
   * shell every browser user mounts loads it first, and a guest's answer is the
   * same row with no role, which `WorkspaceSchema` already requires of them.
   */
  async getWorkspace() {
    const row = await this.env.DB.prepare(
      `SELECT w.id, w.name, w.slug, w.region, w.timezone, w.model_selector_visible, w.created_at, m.role, m.access_class
       FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
       WHERE w.id = ? AND m.user_id = ? AND m.status = 'active'
         AND w.abandoned_at IS NULL`,
    )
      .bind(this.auth.workspaceId, this.auth.userId)
      .first<Record<string, unknown>>();
    if (!row) throw new ApiError(404, "workspace_not_found", "Workspace not found");
    return {
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      region: String(row.region),
      timezone: String(row.timezone),
      modelSelectorVisible: row.model_selector_visible === 1,
      role: row.role == null ? null : String(row.role),
      ...(row.access_class === "guest" ? { accessClass: "guest" as const } : {}),
      createdAt: String(row.created_at),
    };
  }

  private workspaceObject() {
    return durableObjectStubForWorkspace(
      this.env,
      this.env.WORKSPACE_DOS,
      this.auth.workspaceId,
      workspaceDOName(this.env.AVALON_REGION, this.auth.workspaceId),
    );
  }

  async getMyPreferences() {
    return MemberPreferencesSchema.parse(await (await this.workspaceObject()).memberPreferences({
      workspaceId: asWorkspaceId(this.auth.workspaceId),
      userId: this.auth.userId,
    }));
  }

  async updateMyPreferences(preferences: MemberPreferencesUpdate) {
    return MemberPreferencesSchema.parse(await (await this.workspaceObject()).saveMemberPreferences({
      workspaceId: asWorkspaceId(this.auth.workspaceId),
      userId: this.auth.userId,
      preferences,
    }));
  }

  /** The audiences a new Canvas starts with. Every member and guest reads them. */
  async getCanvasSharingDefaults() {
    // Parsed by the object, and again by the route; not here.
    return (await this.workspaceObject()).canvasSharingDefaults({ workspaceId: asWorkspaceId(this.auth.workspaceId) });
  }

  /** Only an administrator changes them, as with the Organization's other preferences. */
  async updateCanvasSharingDefaults(defaults: CanvasSharingDefaultsUpdate) {
    this.requireAdmin();
    return (await this.workspaceObject()).saveCanvasSharingDefaults({ workspaceId: asWorkspaceId(this.auth.workspaceId), defaults });
  }

  async getMyPersonalSystemPrompt() {
    const { personalSystemPrompt } = PersonalSystemPromptRecordSchema.parse(
      await (await this.workspaceObject()).personalSystemPrompt({
        workspaceId: asWorkspaceId(this.auth.workspaceId),
        userId: this.auth.userId,
      }));
    return { personalSystemPrompt };
  }

  async updateMyPersonalSystemPrompt(text: string) {
    const { personalSystemPrompt } = PersonalSystemPromptRecordSchema.parse(
      await (await this.workspaceObject()).savePersonalSystemPrompt({
        workspaceId: asWorkspaceId(this.auth.workspaceId),
        userId: this.auth.userId,
        personalSystemPrompt: text,
      }));
    return { personalSystemPrompt };
  }

  /** What Rally remembers about this person; see `readMemoryReview`. */
  getMyMemory(): Promise<MemoryReview> {
    return readMemoryReview(this.env, this.auth, { kind: "own" });
  }

  /** What Rally remembers about the Organization, as this person may see it. */
  getOrganizationMemory(): Promise<MemoryReview> {
    return readMemoryReview(this.env, this.auth, { kind: "organization" });
  }

  forgetMyMemory(factId: string): Promise<MemoryForgetResponse> {
    return forgetReviewedMemory(this.env, this.auth, { kind: "own" }, factId);
  }

  /** An administrator's removal; anybody else is answered `memory_fact_not_removable`. */
  forgetOrganizationMemory(factId: string): Promise<MemoryForgetResponse> {
    return forgetReviewedMemory(this.env, this.auth, { kind: "organization" }, factId);
  }

  async updateMyTimezone(timezone: string, followDevice = false) {
    // `timezone_source` says whether a device report may move this zone:
    // 'client' follows the device, 'user' is fixed by hand. See
    // `reportDeviceTimezone`.
    await this.env.DB.prepare(
      "UPDATE users SET timezone = ?, timezone_source = ?, updated_at = ? WHERE id = ?",
    )
      .bind(timezone, followDevice ? "client" : "user", nowIso(), this.auth.userId)
      .run();
    const row = await this.env.DB.prepare(
      "SELECT id, email, name, avatar_url, timezone, created_at FROM users WHERE id = ?",
    ).bind(this.auth.userId).first<Record<string, unknown>>();
    if (!row) throw new ApiError(404, "user_not_found", "User not found");
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      avatarUrl: row.avatar_url == null ? null : String(row.avatar_url),
      timezone: String(row.timezone),
      createdAt: String(row.created_at),
    };
  }

  async updateWorkspace(input: { name?: string | undefined; timezone?: string | undefined }) {
    this.requireAdmin();
    // One statement for either field: a field left out keeps its stored value.
    await this.env.DB.prepare(
      `UPDATE workspaces
       SET name = COALESCE(?, name), timezone = COALESCE(?, timezone), updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        input.name ?? null,
        input.timezone ?? null,
        nowIso(),
        this.auth.workspaceId,
      )
      .run();
    return this.getWorkspace();
  }

  /**
   * Take somebody out of this workspace.
   *
   * Two steps, in this order and no other: the membership row goes, which is
   * what every authorization query in the product joins against, and then the
   * revocation is published so the sockets they are already holding are closed.
   * Deleting first means a failure to publish leaves them denied everywhere
   * except an open connection; publishing first would announce a removal that
   * might not commit.
   *
   * Their sessions are left alone deliberately. A session is bound to a
   * workspace and every authorization query joins membership, so it stops
   * resolving the moment the row is gone — revoking it as well would add a
   * write whose only effect is on rows nobody can use.
   */
  async removeMember(userId: string): Promise<void> {
    if (userId === this.auth.userId) {
      throw new ApiError(400, "cannot_remove_self", "You cannot remove yourself from the workspace");
    }
    if (this.auth.role !== "owner" && this.auth.role !== "admin") {
      throw new ApiError(403, "forbidden", "Only an owner or admin can remove a member");
    }
    const member = await this.env.DB.prepare(
      `SELECT role, incarnation, revision FROM workspace_members WHERE workspace_id = ? AND user_id = ?`,
    ).bind(this.auth.workspaceId, userId).first<{ role: string | null; incarnation: string; revision: number }>();
    if (!member) throw new ApiError(404, "member_not_found", "That person is not in this workspace");
    if (member.role === "owner" && this.auth.role !== "owner") {
      throw new ApiError(403, "forbidden", "Only an owner can remove an owner");
    }
    // The delete re-asserts both roles the checks above read, because it reads
    // them in an earlier round trip and D1 auto-commits in between.
    //
    // The caller's: two owners removing each other at the same time both pass
    // those checks, and without this clause both deletes land, leaving a
    // workspace with no owner at all. SQLite serializes the two statements, so
    // whichever runs second finds its actor already gone and removes nothing.
    // There is still no last-owner count — this is what makes "the remover is
    // an active owner who remains one" true under concurrency.
    //
    // The target's: an admin may remove a member but not an owner. Reading the
    // target as a member and deleting unconditionally lets a promotion land in
    // between, and the admin removes an owner they were never allowed to touch.
    // Either lost race removes nothing and answers 409.
    const removal = await this.env.DB.prepare(
      `DELETE FROM workspace_members
        WHERE workspace_id = ? AND user_id = ? AND role IS ? AND incarnation = ? AND revision = ?
          AND EXISTS (
            SELECT 1 FROM workspace_members actor
             WHERE actor.workspace_id = ? AND actor.user_id = ?
               AND actor.status = 'active' AND actor.role = ?
          )
        RETURNING user_id`,
    ).bind(
      this.auth.workspaceId,
      userId,
      member.role,
      member.incarnation,
      member.revision,
      this.auth.workspaceId,
      this.auth.userId,
      this.auth.role,
    ).first<{ user_id: string }>();
    if (!removal) {
      // Either the caller's own standing went away underneath them, or somebody
      // else removed this person first. Both mean this request did not do what
      // it reports, and neither should announce a revocation it did not cause.
      throw new ApiError(
        409,
        "membership_changed",
        "The workspace membership changed while this removal was in flight. Check it and try again.",
      );
    }
    await dispatchWorkspaceRelationshipChanges(this.env, { workspaceId: this.auth.workspaceId, userId });
  }

  /**
   * Move this Organization to a plan. Administrators only, as with every other
   * Organization-wide setting. When billing is configured, only Stripe
   * reconciliation may change the paid plan (docs/stripe-billing.md).
   */
  async setPlan(plan: PlanId): Promise<OrganizationUsage> {
    this.requireAdmin();
    if (this.env.BILLING_CONFIG) throw new ApiError(409, "billing_checkout_required", "Manage your plan through billing");
    const now = Date.now();
    if (!await setWorkspacePlan(this.env, this.auth.workspaceId, plan, now)) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found");
    }
    const usage = await readOrganizationUsage(this.env, this.auth.workspaceId, now);
    if (!usage) throw new ApiError(404, "workspace_not_found", "Workspace not found");
    return usage;
  }

  /**
   * Set the role on a membership that already exists — the one way a workspace
   * grows a second administrator or a second owner.
   *
   * `workspace_members.role` has been a per-membership column since the first
   * migration, so N administrators and N owners were always representable; what
   * did not exist was a way to *assign* either after the fact.
   *
   * The refusals, and each is deliberate:
   *
   * - **Only an owner may grant `owner`, or change an owner's role.** An admin
   *   who could make themselves an owner would hold every power the owner role
   *   protects, and `removeMember` already refuses an admin who removes an
   *   owner for the same reason.
   * - **Never the last owner.** `leaveWorkspace` and `removeMember` keep a
   *   workspace owned; demoting its only active owner would undo that from a
   *   third door, so it is refused here too.
   * - **Only an active membership.** Somebody who has not accepted their
   *   invitation is not yet a member to promote; the invitation carries their
   *   role, and changing it there is what revoking and reissuing one is for.
   * - **Never the last administrator.** A workspace with nobody who can
   *   administer it cannot be recovered from inside the product. The guard
   *   counts owner and admin together, because that pair is exactly the set
   *   every admin-gated check in this tree accepts.
   *
   * The write re-asserts all of them in its own `WHERE`, for the reason
   * `removeMember` spells out at length: each was read in an earlier round trip
   * and D1 auto-commits in between, so two owners demoting each other at once
   * both pass the reads. SQLite serializes the statements, whichever runs
   * second finds the invariant it needed already gone, and changes nothing.
   */
  async setMemberRole(userId: string, role: MemberRole): Promise<void> {
    this.requireAdmin();
    // Parsed rather than trusted. The route validates the body, but this is
    // also reachable from a test, a script, and whatever calls it next, and a
    // `ZodError` escaping here would reach the error handler as a 500 whose
    // message is a JSON blob. `zodDiagnosticCode` names the field instead.
    const parsed = MemberRoleSchema.safeParse(role);
    if (!parsed.success) {
      throw new ApiError(
        400,
        zodDiagnosticCode(parsed.error, "member_role") ?? "member_role_invalid",
        "A member's role can only be set to owner, administrator or member",
      );
    }
    const assigned = parsed.data;
    const member = await this.env.DB.prepare(
      `SELECT role, status, access_class FROM workspace_members WHERE workspace_id = ? AND user_id = ?`,
    ).bind(this.auth.workspaceId, userId).first<{
      role: string | null;
      status: string;
      access_class: string;
    }>();
    if (!member) throw new ApiError(404, "member_not_found", "That person is not in this workspace");
    // A guest has no administrative role at all: `workspace_members` enforces
    // `access_class = 'guest' AND role IS NULL` with a CHECK, and promoting one
    // is `promoteGuest`, which moves the access class rather than the role.
    //
    // Named here rather than left to the write below, which does refuse it but
    // for the wrong reason: the conditional `UPDATE` re-asserts `role = ?`
    // against the role that was read, and a guest's is `NULL`, which no
    // comparison matches, so the caller would be told of a lost race and invited
    // to retry something that can never succeed.
    if (member.access_class === "guest") {
      throw new ApiError(
        409,
        "member_is_guest",
        "That person is a guest of this workspace. Promote them to a member before giving them a role.",
      );
    }
    // Ownership is the owners' to hand out and take back. Checked against the
    // role on this request; the write re-asserts it against the row.
    const touchesOwnership = assigned === "owner" || member.role === "owner";
    if (touchesOwnership && this.auth.role !== "owner") {
      throw new ApiError(
        403,
        "workspace_owner_required",
        "Only an owner can make somebody an owner or change an owner's role",
      );
    }
    if (member.status !== "active") {
      throw new ApiError(
        409,
        "member_not_active",
        "That person has not joined this workspace yet. Their invitation carries their role.",
      );
    }
    // Already there. The write is skipped, but the announcement is not: a
    // publish that failed after an earlier identical call left the row correct
    // and every other window stale, and this is the only request that can
    // repair it — a retry is exactly what a caller does after a failure, and it
    // would otherwise land here and do nothing at all.
    if (member.role === assigned) {
      await this.publishMemberRoleChange(userId, assigned);
      return;
    }

    const updated = await this.env.DB.prepare(
      `UPDATE workspace_members
          SET role = ?1
        WHERE workspace_id = ?2 AND user_id = ?3 AND role = ?4 AND status = 'active'
          AND EXISTS (
            SELECT 1 FROM workspace_members actor
             WHERE actor.workspace_id = workspace_members.workspace_id
               AND actor.user_id = ?5 AND actor.status = 'active'
               AND (actor.role = 'owner'
                 OR (actor.role = 'admin' AND ?1 != 'owner' AND ?4 != 'owner'))
          )
          AND (
            ?4 != 'owner'
            OR EXISTS (
              SELECT 1 FROM workspace_members remaining
               WHERE remaining.workspace_id = workspace_members.workspace_id
                 AND remaining.user_id != workspace_members.user_id
                 AND remaining.status = 'active'
                 AND remaining.role = 'owner'
            )
          )
          AND (
            ?1 != 'member'
            OR EXISTS (
              SELECT 1 FROM workspace_members remaining
               WHERE remaining.workspace_id = workspace_members.workspace_id
                 AND remaining.user_id != workspace_members.user_id
                 AND remaining.status = 'active'
                 AND remaining.role IN ('owner', 'admin')
            )
          )
        RETURNING user_id`,
    ).bind(
      assigned,
      this.auth.workspaceId,
      userId,
      member.role,
      this.auth.userId,
    ).first<{ user_id: string }>();
    if (!updated) {
      // Which invariant refused it is worth a second read: "something changed"
      // is the right answer to a lost race and the wrong one to the person who
      // is about to leave their workspace with no owner or nobody able to
      // administer it, and only they can act on the difference.
      const remaining = await this.env.DB.prepare(
        `SELECT
           COALESCE(SUM(role = 'owner'), 0) AS owners,
           COALESCE(SUM(role IN ('owner', 'admin')), 0) AS administrators
           FROM workspace_members
          WHERE workspace_id = ? AND user_id != ? AND status = 'active'`,
      ).bind(this.auth.workspaceId, userId).first<{ owners: number; administrators: number }>();
      if (member.role === "owner" && Number(remaining?.owners ?? 0) === 0) {
        throw new ApiError(
          409,
          "last_workspace_owner",
          "This is the only owner of this organization. Make somebody else an owner first.",
        );
      }
      if (assigned === "member" && Number(remaining?.administrators ?? 0) === 0) {
        throw new ApiError(
          409,
          "last_workspace_administrator",
          "This is the only administrator of this workspace. Make somebody else an administrator first.",
        );
      }
      throw new ApiError(
        409,
        "membership_changed",
        "The workspace membership changed while this role change was in flight. Check it and try again.",
      );
    }
    // The membership triggers turned this write into a revision bump and a
    // durable `workspace_relationship_deliveries` row; this is what sends it,
    // exactly as `removeMember` and `promoteGuest` do for theirs. An admission
    // change that is recorded but never dispatched reaches no socket holder.
    await dispatchWorkspaceRelationshipChanges(this.env, {
      workspaceId: this.auth.workspaceId,
      userId,
    });
    await this.publishMemberRoleChange(userId, assigned);
  }

  /**
   * Announce a role that is now what the caller asked for.
   *
   * **Post-commit, and best effort.** The role has already changed, so a failure
   * to announce it cannot be reported as a failure to change it. Letting this
   * throw was a real defect: the caller saw an error for a write that had
   * committed, and on a self-demotion their next request no longer carried the
   * standing to retry. `workspaceRealtimeInvalidation` treats publication the
   * same way for every other mutation; this route is not in
   * `workspaceSyncPublicationsForMutation`, so it does it here.
   *
   * Two topics, and no `memberUserIds`: the roster every administrator reads and
   * the workspace profile that carries a person's own role both go stale, but
   * nobody joined or left, so there are no search decisions to project.
   *
   * What it costs when it fails: other open windows keep a stale roster until
   * this call is retried or something else invalidates it. Nothing is
   * mis-authorized by that — `auth.role` is read from `workspace_members` on
   * every request — so the stale copy decides what is drawn and never what is
   * allowed.
   */
  private async publishMemberRoleChange(userId: string, role: MemberRole): Promise<void> {
    try {
      await publishWorkspaceSync(
        this.env,
        this.auth.workspaceId,
        ["member_directory", "workspace_profile"],
      );
    } catch (error) {
      logWarn(this.env, "workspace_member_role_sync_publish_failed", {
        workspace_id: this.auth.workspaceId,
        user_id: userId,
        role,
        error_code: diagnosticErrorCode(error, "workspace_sync_publish_failed"),
      });
    }
  }

  /**
   * End the caller's own membership, or close the workspace when they are its
   * final active member.
   *
   * The abandonment batch is attempted first and re-asserts sole membership in
   * the write that marks the workspace. Invitation acceptance uses its own D1
   * batch, so SQLite serialization makes exactly one of those transitions see
   * a live invitation/member state. If another member exists, the conditional
   * delete below permits an ordinary leave while refusing the last owner.
   */
  async leaveWorkspace(expectedOutcome: "left" | "abandoned"): Promise<{ outcome: "left" | "abandoned" }> {
    if (expectedOutcome === "abandoned") {
      await closeOrganizationBilling(this.env, this.auth.workspaceId, this.auth.userId);
      await dispatchWorkspaceRelationshipChanges(this.env, { workspaceId: this.auth.workspaceId, userId: this.auth.userId });
      return { outcome: "abandoned" };
    }

    const departure = await this.env.DB.prepare(
      `DELETE FROM workspace_members
       WHERE workspace_id = ? AND user_id = ? AND status = 'active'
         AND 1 < (
           SELECT COUNT(*) FROM workspace_members active_member
           WHERE active_member.workspace_id = workspace_members.workspace_id
             AND active_member.status = 'active'
         )
         AND (
           role != 'owner'
           OR 1 < (
             SELECT COUNT(*) FROM workspace_members active_owner
             WHERE active_owner.workspace_id = workspace_members.workspace_id
               AND active_owner.status = 'active' AND active_owner.role = 'owner'
           )
         )
       RETURNING user_id, incarnation`,
    ).bind(this.auth.workspaceId, this.auth.userId).first<{ user_id: string; incarnation: string }>();
    if (departure) {
      await dispatchWorkspaceRelationshipChanges(this.env, { workspaceId: this.auth.workspaceId, userId: this.auth.userId });
      return { outcome: "left" };
    }

    const standing = await this.env.DB.prepare(
      `SELECT actor.role,
              (SELECT COUNT(*) FROM workspace_members active_member
               WHERE active_member.workspace_id = actor.workspace_id
                 AND active_member.status = 'active') AS active_members,
              (SELECT COUNT(*) FROM workspace_members active_owner
               WHERE active_owner.workspace_id = actor.workspace_id
                 AND active_owner.status = 'active' AND active_owner.role = 'owner') AS active_owners
       FROM workspace_members actor
       JOIN workspaces w ON w.id = actor.workspace_id
       WHERE actor.workspace_id = ? AND actor.user_id = ? AND actor.status = 'active'
         AND w.abandoned_at IS NULL`,
    ).bind(this.auth.workspaceId, this.auth.userId).first<{
      role: "owner" | "admin" | "member";
      active_members: number;
      active_owners: number;
    }>();
    if (standing?.role === "owner" && standing.active_members > 1 && standing.active_owners === 1) {
      throw new ApiError(
        409,
        "sole_workspace_owner",
        "You are the only owner of this workspace. Another owner has to exist before you can leave.",
      );
    }
    throw new ApiError(
      409,
      "membership_changed",
      "The workspace membership changed while leaving. Check it and try again.",
    );
  }

  async promoteGuest(userId: string, input: { incarnation: string; expectedRevision: number }) {
    if (this.auth.role !== "owner" && this.auth.role !== "admin") {
      throw new ApiError(403, "forbidden", "Only an owner or admin can promote a guest");
    }
    const result = await promoteWorkspaceGuest(this.env.DB, {
      ...input, userId, workspaceId: this.auth.workspaceId, actorUserId: this.auth.userId,
    });
    if (result.status !== "promoted") {
      throw new ApiError(409, "workspace_relationship_changed", "This person's workspace access changed. Refresh and try again.");
    }
    // The membership trigger records a durable relationship delivery. Promotion
    // preserves the incarnation, so its delivery refreshes views without logout.
    await dispatchWorkspaceRelationshipChanges(this.env, { workspaceId: this.auth.workspaceId, userId });
    return result.relationship;
  }

  async listMembers() {
    const result = await this.env.DB.prepare(
      `SELECT u.id, u.email, u.name, u.avatar_url, u.presentation_json, u.timezone, u.created_at, m.role, m.access_class, m.incarnation, m.revision, m.status, m.joined_at
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND m.status != 'suspended'
       ORDER BY u.name COLLATE NOCASE`,
    )
      .bind(this.auth.workspaceId)
      .all<Record<string, unknown>>();
    return (result.results ?? []).map((row) => ({
      user: {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        avatarUrl: row.avatar_url == null ? null : String(row.avatar_url),
        presentation: row.presentation_json ? PersonalPresentationSchema.parse(JSON.parse(String(row.presentation_json))) : null,
        timezone: String(row.timezone),
        createdAt: String(row.created_at),
      },
      role: row.role == null ? null : String(row.role),
      incarnation: String(row.incarnation),
      revision: Number(row.revision),
      ...(row.access_class === "guest" ? { accessClass: "guest" as const } : {}),
      status: String(row.status),
      joinedAt: row.joined_at == null ? null : String(row.joined_at),
    }));
  }

  /**
   * Addresses with a pending invitation, for every member to pick from. A
   * guest never reaches this: `requireAuth` refuses a session with no role.
   * An address that already has a membership here, a guest who was shared a
   * Channel before accepting, is left out so it appears once, as that
   * membership.
   */
  async listInvitees(): Promise<Array<{ email: string; invitedAt: string }>> {
    return pendingInvitees(this.env.DB, this.auth.workspaceId);
  }

  async listInvitations(): Promise<WorkspaceInvitation[]> {
    this.requireAdmin();
    const result = await this.env.DB.prepare(
      `${invitationSelect} WHERE i.workspace_id = ? ORDER BY i.created_at DESC LIMIT 100`,
    )
      .bind(this.auth.workspaceId)
      .all<InvitationRow>();
    return (result.results ?? []).map(mapInvitation);
  }

  /**
   * Add someone by address as a member at once. An address with no account gets
   * one shaped as its first email sign-in would make it, so that sign-in lands
   * here. `docs/workspace-member-roles.md#how-it-works`.
   *
   * `owner` is accepted from an owner only, the rule `setMemberRole` holds for
   * granting ownership, and refused before anything is written. The app's
   * route offers only `admin` and `member`; the engineering tool passes owner.
   */
  async addMember(email: string, role: MemberRole): Promise<AddWorkspaceMemberResponse> {
    this.requireAdminFor(role);
    const normalizedEmail = email.trim().toLowerCase();
    // Nobody owns a placeholder address, so adding one would make an account
    // nobody can sign in to (docs/unclaimed-accounts.md).
    if (isUnclaimedEmail(normalizedEmail)) {
      throw new ApiError(400, "member_address_unavailable", "Enter the person's own email address");
    }
    const workspace = await this.env.DB.prepare(
      `SELECT w.name, w.region, inviter.name AS inviter_name FROM workspaces w, users inviter WHERE w.id = ? AND inviter.id = ?`,
    ).bind(this.auth.workspaceId, this.auth.userId).first<{ name: string; region: Region; inviter_name: string }>();
    if (!workspace) throw new ApiError(404, "workspace_not_found", "This Organization no longer exists");
    let person = await memberByAddress(this.env.DB, this.auth.workspaceId, normalizedEmail);
    if (person.kind === "account" && person.status === "active" && person.accessClass === "member") {
      throw new ApiError(409, "already_workspace_member", "That person is already a member of this workspace");
    }
    if (person.kind === "held_unverified") {
      throw new ApiError(409, "member_address_unverified",
        "An account holds that address without having verified it, so it cannot be added by address. Ask them to sign in with it first.");
    }
    if (person.kind === "none") {
      const id = newId();
      const at = nowIso();
      // Converges with a sign-in racing it through the unique email, as two first sign-ins do. Outside
      // Global the platform id is Global's to give: left empty, the first sign-in from Global links this
      // row by the verified address, however they signed in (`unlinkedHolderOfVerifiedEmail`).
      await this.env.DB.batch([
        this.env.DB.prepare(`INSERT INTO users (id, email, name, platform_user_id, onboarding_eligible, created_at, updated_at)
          SELECT ?, ?, ?, ?, 0, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ? COLLATE NOCASE)`)
          .bind(id, normalizedEmail, normalizedEmail, this.env.AVALON_REGION === "global" ? id : null, at, at, normalizedEmail),
        this.env.DB.prepare(`INSERT OR IGNORE INTO user_verified_emails (email, user_id, verified_at) SELECT email, id, ? FROM users WHERE id = ?`)
          .bind(at, id),
        this.env.DB.prepare(`INSERT OR IGNORE INTO user_login_identities (provider, subject, user_id, verified_at)
          SELECT 'email', email, user_id, ? FROM user_verified_emails WHERE user_id = ?`).bind(at, id),
      ]);
      person = await memberByAddress(this.env.DB, this.auth.workspaceId, normalizedEmail);
    }
    if (person.kind !== "account") throw new ApiError(409, "member_account_unavailable", "Could not make an account for that address");
    return this.admit({ id: person.id, email: normalizedEmail }, role, workspace, true);
  }

  /**
   * Makes a known account a member, as `addMember` does once it has found them
   * by address, for a caller that already holds their id: moving an unclaimed
   * Organization to the person who signed in
   * (`docs/unclaimed-accounts.md#moving-the-organization`). That person moved
   * their own work here, so `notify: false` sends no "you were added" email.
   */
  async admitAccount(userId: string, role: MemberRole, { notify }: { notify: boolean }): Promise<AddWorkspaceMemberResponse> {
    this.requireAdminFor(role);
    const row = await this.env.DB.prepare(
      `SELECT w.name, w.region, inviter.name AS inviter_name, person.email
         FROM workspaces w, users inviter, users person WHERE w.id = ? AND inviter.id = ? AND person.id = ?`,
    ).bind(this.auth.workspaceId, this.auth.userId, userId).first<{ name: string; region: Region; inviter_name: string; email: string }>();
    if (!row) throw new ApiError(404, "workspace_not_found", "This Organization no longer exists");
    return this.admit({ id: userId, email: row.email }, role, row, notify);
  }

  private requireAdminFor(role: MemberRole): void {
    this.requireAdmin();
    if (role === "owner" && this.auth.role !== "owner") {
      throw new ApiError(403, "workspace_owner_required", "Only an owner can make somebody an owner or change an owner's role");
    }
  }

  private async admit(
    person: { id: string; email: string }, role: MemberRole,
    workspace: { name: string; region: Region; inviter_name: string }, notify: boolean,
  ): Promise<AddWorkspaceMemberResponse> {
    const normalizedEmail = person.email;
    const at = nowIso();
    const [added] = await this.env.DB.batch([
      this.env.DB.prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
         SELECT w.id, ?, ?, 'active', ? FROM workspaces w WHERE w.id = ? AND w.abandoned_at IS NULL
         ON CONFLICT(workspace_id, user_id) DO UPDATE SET
           access_class = 'member',
           role = CASE
             WHEN workspace_members.role = 'owner' THEN 'owner'
             WHEN workspace_members.role = 'admin' THEN 'admin'
             ELSE excluded.role
           END,
           status = 'active',
           joined_at = COALESCE(workspace_members.joined_at, excluded.joined_at)`,
      ).bind(person.id, role, at, this.auth.workspaceId),
      this.env.DB.prepare(
        `UPDATE workspace_invitations SET revoked_at = ?
          WHERE workspace_id = ? AND email = ? COLLATE NOCASE AND accepted_at IS NULL AND revoked_at IS NULL`,
      ).bind(at, this.auth.workspaceId, normalizedEmail),
      // Their first Organization sends them through setup, as accepting an invitation to it did
      // (`makeFirstOrganizationEligible`, whose rule this is): not someone established in another
      // one. Only Global holds the setup flag; a region's copy is Global's to overwrite.
      ...(this.env.AVALON_REGION === "global" ? [this.env.DB.prepare(
        `UPDATE users SET onboarding_eligible = 1 WHERE id = ? AND onboarding_eligible = 0
           AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id = users.id AND workspace_id <> ?
             AND access_class = 'member' AND status = 'active')
           AND NOT EXISTS (SELECT 1 FROM platform_workspace_bindings b WHERE b.platform_user_id = users.platform_user_id
             AND b.region <> ? AND b.status = 'active' AND NOT (b.region = ? AND b.workspace_id = ?))`,
      ).bind(person.id, this.auth.workspaceId, this.env.AVALON_REGION, workspace.region, this.auth.workspaceId)] : []),
    ]);
    if (Number(added?.meta?.changes ?? 0) === 0) throw new ApiError(404, "workspace_not_found", "This Organization no longer exists");
    const userId = person.id;
    // The membership trigger recorded the delivery with the write. Dispatch now so the
    // Organization object knows them before anyone asks something of them.
    await dispatchWorkspaceRelationshipChanges(this.env, { workspaceId: this.auth.workspaceId, userId })
      .catch((error: unknown) => logWarn(this.env, "workspace_relationship_dispatch_failed", {
        workspace_id: this.auth.workspaceId, user_id: userId,
        error: diagnosticErrorCode(error, "workspace_relationship_dispatch_failed"),
      }));
    try { await publishWorkspaceSync(this.env, this.auth.workspaceId, ["member_directory"], { memberUserIds: [userId] }); }
    catch (error) {
      logWarn(this.env, "search_authorization_member_push_failed", { workspace_id: this.auth.workspaceId, user_id: userId,
        error_code: diagnosticErrorCode(error, "search_authorization_member_push_failed") });
    }
    await recordSlackIdentityForMember(this.env, this.auth.workspaceId, { id: userId, email: normalizedEmail });
    const openUrl = this.env.BROWSER_APP_ORIGIN
      ? new URL(`/app/workspaces/${workspace.region}/${this.auth.workspaceId}`, this.env.BROWSER_APP_ORIGIN).toString()
      : this.env.PUBLIC_WEB_BASE_URL;
    let emailDelivery: AddWorkspaceMemberResponse["emailDelivery"] = "skipped";
    if (notify) try {
      emailDelivery = await sendWorkspaceMemberAddedEmail(this.env, {
        workspaceId: this.auth.workspaceId, userId, addedAt: at, recipientEmail: normalizedEmail, workspaceName: workspace.name,
        inviterName: workspace.inviter_name, role, region: workspace.region, openUrl,
      });
    } catch (error) {
      emailDelivery = "failed";
      logWarn(this.env, "workspace_member_added_email_failed", { workspace_id: this.auth.workspaceId, user_id: userId,
        error: diagnosticErrorCode(error, "workspace_member_added_email_failed") });
    }
    return { member: { userId, email: normalizedEmail, role }, emailDelivery };
  }

  async revokeInvitation(id: string): Promise<void> {
    this.requireAdmin();
    const invitation = await loadInvitationById(this.env, id);
    const result = await this.env.DB.prepare(
      `UPDATE workspace_invitations SET revoked_at = ?
       WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL`,
    )
      .bind(nowIso(), id, this.auth.workspaceId)
      .run();
    if (Number(result.meta.changes ?? 0) === 0) {
      throw new ApiError(404, "invitation_not_found", "No pending invitation was found");
    }
    if (invitation) {
      await emitInvitationTerminal(this.env, invitation, {
        userId: this.auth.userId,
        action: "revoked",
        deliveryResult: "not_applicable",
        workspaceBound: true,
      }).catch(() => undefined);
    }
  }

  async acceptInvitation(token: string): Promise<void> {
    const invitation = await resolveInvitationToken(this.env, token);
    const user = await this.env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
      .bind(this.auth.userId)
      .first<{ id: string; email: string; name: string }>();
    if (!user) throw new ApiError(401, "identity_not_found", "The signed-in user no longer exists");
    await acceptInvitationForUser(this.env, invitation.id, user);
  }

  private requireAdmin(): void {
    if (this.auth.role !== "owner" && this.auth.role !== "admin") {
      throw new ApiError(403, "workspace_admin_required", "This action requires a workspace administrator");
    }
  }
}

/** Identity-level setup actions available before a session is workspace-bound. */
export class WorkspaceOnboardingService {
  constructor(private readonly env: Env, private readonly auth: IdentityAuthContext) {}

  async state(): Promise<{ invitations: PendingWorkspaceInvitation[] }> {
    if (this.auth.workspaceId) return { invitations: [] };
    const result = await this.env.DB.prepare(
      `${invitationSelect}
       JOIN users invitee ON invitee.id = ?
       WHERE i.email = invitee.email COLLATE NOCASE
         AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?
         AND w.region = ? AND w.abandoned_at IS NULL
       ORDER BY i.created_at DESC LIMIT 100`,
    )
      .bind(this.auth.userId, nowIso(), this.env.AVALON_REGION)
      .all<InvitationRow>();
    return { invitations: (result.results ?? []).map(mapPendingInvitation) };
  }

  async createWorkspace(name: string): Promise<void> {
    this.requireUnboundSession();
    const existing = await this.env.DB.prepare(
      `SELECT m.workspace_id FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ? AND m.status = 'active' AND w.region = ?
         AND w.abandoned_at IS NULL LIMIT 1`,
    )
      .bind(this.auth.userId, this.env.AVALON_REGION)
      .first<{ workspace_id: string }>();
    if (existing) {
      await this.bindSessions(existing.workspace_id);
      initializeOrganizationBilling(this.env, existing.workspace_id);
      return;
    }

    const workspaceId = newId();
    const normalized = name.trim();
    const slug = workspaceSlug(normalized, workspaceId);
    const at = nowIso();
    await this.env.DB.batch([
      this.env.DB.prepare(
        `INSERT INTO workspaces (id, name, slug, region, timezone, created_by_user_id, created_at, updated_at, model_selector_visible)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        workspaceId,
        normalized,
        slug,
        this.env.AVALON_REGION,
        "America/Los_Angeles",
        this.auth.userId,
        at,
        at,
        Number(resolveModelSelectorVisibleForNewOrgs(this.env)),
      ),
      this.env.DB.prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
         VALUES (?, ?, 'owner', 'active', ?)`,
      ).bind(workspaceId, this.auth.userId, at),
      this.env.DB.prepare(
        `UPDATE sessions SET workspace_id = ?
         WHERE user_id = ? AND region = ? AND workspace_id IS NULL
           AND revoked_at IS NULL AND expires_at > ?`,
      ).bind(workspaceId, this.auth.userId, this.env.AVALON_REGION, at),
    ]);
    initializeOrganizationBilling(this.env, workspaceId);
  }

  async acceptInvitation(invitationId: string): Promise<void> {
    this.requireUnboundSession();
    const user = await this.loadUser();
    const invitation = await loadInvitationById(this.env, invitationId);
    if (!invitation || invitationStatus(invitation) !== "pending") {
      throw new ApiError(404, "invitation_invalid", "This invitation is invalid, expired, or no longer available");
    }
    const workspaceId = await acceptInvitationForUser(this.env, invitationId, user);
    await this.bindSessions(workspaceId);
  }

  async declineInvitation(invitationId: string): Promise<void> {
    this.requireUnboundSession();
    const user = await this.loadUser();
    await declineInvitationForUser(this.env, invitationId, user);
  }

  private requireUnboundSession(): void {
    if (this.auth.workspaceId) {
      throw new ApiError(409, "workspace_already_selected", "This account already belongs to this workspace");
    }
  }

  private async loadUser(): Promise<{ id: string; email: string; name: string }> {
    const user = await this.env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?")
      .bind(this.auth.userId)
      .first<{ id: string; email: string; name: string }>();
    if (!user) throw new ApiError(401, "identity_not_found", "The signed-in user no longer exists");
    return user;
  }

  private async bindSessions(workspaceId: string): Promise<void> {
    await this.env.DB.prepare(
      `UPDATE sessions SET workspace_id = ?
       WHERE user_id = ? AND region = ? AND workspace_id IS NULL
         AND revoked_at IS NULL AND expires_at > ?`,
    )
      .bind(workspaceId, this.auth.userId, this.env.AVALON_REGION, nowIso())
      .run();
  }
}

export async function previewInvitation(env: Env, token: string): Promise<WorkspaceInvitationPreview> {
  const invitation = await resolveInvitationToken(env, token);
  return {
    workspaceId: invitation.workspaceId,
    workspaceName: invitation.workspaceName,
    region: invitation.region,
    email: invitation.email,
    role: invitation.role,
    expiresAt: invitation.expiresAt,
  };
}

/** The account's timezone, and whether it follows the device. */
export async function readUserTimezone(env: Env, userId: string): Promise<UserTimezone> {
  const row = await env.DB.prepare("SELECT timezone, timezone_source FROM users WHERE id = ?")
    .bind(userId).first<{ timezone: string; timezone_source: string }>();
  if (!row) throw new ApiError(404, "user_not_found", "User not found");
  return { timezone: row.timezone, followsDevice: row.timezone_source === "client" };
}

/**
 * A client saying which zone its device is in. Applied only while the account
 * follows the device and only when the zone actually moved, so a fixed choice
 * is never overwritten and a report that changes nothing writes nothing.
 */
export async function reportDeviceTimezone(env: Env, userId: string, timezone: string): Promise<UserTimezone> {
  await env.DB.prepare(
    `UPDATE users SET timezone = ?, updated_at = ?
      WHERE id = ? AND timezone_source = 'client' AND timezone <> ?
      RETURNING id`,
  ).bind(timezone, nowIso(), userId, timezone).first<{ id: string }>();
  return readUserTimezone(env, userId);
}

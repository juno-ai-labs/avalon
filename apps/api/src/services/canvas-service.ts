import { asUserId, asWorkspaceId, asWorkstreamId, type CanvasNoticeChoices, type NotificationChannel } from "@rally/contracts";
import type { AddCanvasSidekickRequest, AddedCanvasSidekick, CanvasAccess, CanvasAccessDecision, CanvasAccessDecisionRequest, CanvasAccessRequest, CanvasAccessRequestResult, CanvasAudienceUpdate, CanvasDetail, CanvasSidebarRow, CanvasUpdateRequest, CreateCanvasRequest, CreatedCanvas } from "@rally/contracts/canvases";

import { conversationObjectName, workspaceDOName } from "../durable-objects/names";
import type { AuthContext, Env } from "../env";
import { ApiError } from "../lib/api-error";
import { unclaimedRefusal } from "./browser-session-service";
import { createAutomation } from "./automation-service";
import { ConversationService } from "./conversation-service";
import { durableObjectStubForWorkspace } from "../lib/durable-object-namespace";
import { uuidV7 } from "../lib/uuid-v7";
import { readWorkstreamAuthorityControl } from "./workstream-authority";
import { bootstrapWorkstreamRuntimeEnvironment, provisionWorkstreamObject } from "./workstream-runtime-database";
import { UNTITLED_CANVAS } from "../durable-objects/canvas-schema";

/**
 * Bring a Canvas into existence with its Chat open and no artifacts.
 *
 * The directory row commits first, so the conversation's parent exists before
 * the conversation does; then the Chat (substream `"0"`) is bootstrapped and
 * provisioned the way a Sidekick's conversation is, with the creator as its
 * one participant. Every other reader the Canvas admits is seated when they
 * open it. Both steps run on a replay too: the D1 anchors are insert-or-ignore
 * and the object answers `already_provisioned`. `docs/canvases.md`.
 */
export async function createCanvas(env: Env, input: {
  workspaceId: string;
  creatorUserId: string;
  title?: string;
  canvasId?: string;
  /** The caller's id has a D1 anchor; see `CanvasCreateRequestSchema.anchored`. */
  anchored?: boolean;
}): Promise<{ canvasId: string; created: boolean }> {
  const workspaceId = asWorkspaceId(input.workspaceId);
  const requestedId = input.canvasId ?? uuidV7();
  const title = input.title?.trim() || UNTITLED_CANVAS;
  const authority = await readWorkstreamAuthorityControl(env);
  const workspace = await durableObjectStubForWorkspace(env, env.WORKSPACE_DOS, workspaceId,
    workspaceDOName(env.AVALON_REGION, workspaceId));
  const made = await workspace.canvasCreate({
    workspaceId, canvasId: requestedId, title, createdByUserId: asUserId(input.creatorUserId),
    authorityGeneration: authority.generation,
    ...(input.anchored ? { anchored: true } : {}),
    // Made with no title, it is "Untitled Canvas", settled, until its first
    // message starts naming it (`HostedCanvas.onChildProjection`).
  });
  const { canvasId, created } = made;
  await bootstrapWorkstreamRuntimeEnvironment(env, workspaceId, canvasId, "canvas");
  await provisionWorkstreamObject(env, {
    workspaceId,
    workstreamId: canvasId,
    title,
    objective: "",
    scope: "personal",
    createdByUserId: input.creatorUserId,
    participantUserIds: [input.creatorUserId],
    harnessStatus: "idle",
    titleStatus: "settled",
    systemKind: null,
    modelOverride: null,
    now: Date.now(),
  });
  return { canvasId, created };
}

/** A Canvas on behalf of an authenticated member or guest. */
export class CanvasService {
  constructor(private readonly env: Env, private readonly auth: AuthContext) {}

  private workspace() {
    return durableObjectStubForWorkspace(this.env, this.env.WORKSPACE_DOS, this.auth.workspaceId,
      workspaceDOName(this.env.AVALON_REGION, asWorkspaceId(this.auth.workspaceId)));
  }

  private actor() {
    return { userId: asUserId(this.auth.userId), actorRole: this.auth.role };
  }

  /**
   * A new Canvas, and for the "Start from a prompt" card its first message,
   * sent to the Chat as the creator's through the ordinary message admission.
   * A guest makes none: a Canvas is the Organization's.
   *
   * A caller-minted `canvasId` makes a retry answer the first create's Canvas,
   * and the prompt's `clientMessageId` makes it send once there. An id some
   * conversation already anchors is a replay only when it is this creator's
   * Canvas; the Organization object decides that inside its transaction.
   */
  async create(request: CreateCanvasRequest): Promise<CreatedCanvas> {
    if (this.auth.role === null) throw new ApiError(403, "canvas_create_member_required", "Only a member of the Organization can make a Canvas");
    const anchored = request.canvasId !== undefined && await this.env.DB.prepare(
      `SELECT 1 AS anchored FROM workstreams WHERE id = ? LIMIT 1`,
    ).bind(request.canvasId).first() !== null;
    const { canvasId } = await createCanvas(this.env, {
      workspaceId: this.auth.workspaceId, creatorUserId: this.auth.userId,
      ...(request.canvasId ? { canvasId: request.canvasId, anchored } : {}),
      ...(request.title ? { title: request.title } : {}),
    });
    let turnId: string | null = null;
    if (request.prompt) {
      const client = await new ConversationService(this.env, this.auth).writableClient(canvasId, "0");
      turnId = (await client.createMessage({
        text: request.prompt.text, clientMessageId: request.prompt.clientMessageId,
        mentions: [], confirmedParticipantUserIds: [], attachmentIds: [],
      })).turn.turnId;
    }
    // After the Canvas and its prompt, so a failure here leaves a Canvas a
    // retry with the same ids completes rather than a Sidekick with no Canvas.
    const sidekick = request.sidekick ? await this.addSidekick(canvasId, request.sidekick) : undefined;
    return { canvasId: asWorkstreamId(canvasId), turnId, ...(sidekick ? { sidekick } : {}) };
  }

  /**
   * Make a Sidekick for a Canvas, for a client that is not the Canvas's Chat
   * (the MCP server, or any other): what the Chat's `create_sidekick` and its
   * setup message do, as one request. The Sidekick is made attached to the
   * Canvas, which refuses a Canvas this person cannot open, and the
   * instructions go to its wizard as this person's edit. A guest makes none,
   * as a guest makes no Canvas.
   */
  async addSidekick(canvasId: string, request: AddCanvasSidekickRequest): Promise<AddedCanvasSidekick> {
    if (this.auth.role === null) throw new ApiError(403, "canvas_sidekick_member_required", "Only a member of the Organization can make a Sidekick");
    const { automationId } = await createAutomation(this.env, {
      workspaceId: this.auth.workspaceId, authorUserId: this.auth.userId, scope: "personal", madeInCanvasId: canvasId,
      ...(request.sidekickId ? { automationId: request.sidekickId } : {}),
    });
    // Its own service, not the caller's: an MCP client's reach stops at
    // Canvases, and this is the one Sidekick conversation the request made.
    const client = await new ConversationService(this.env, this.auth).writableClient(automationId, "0");
    const receipt = await client.createMessage({
      text: request.instructions.text, clientMessageId: request.instructions.clientMessageId,
      mentions: [], confirmedParticipantUserIds: [], attachmentIds: [], intent: "edit_sidekick",
    });
    return { sidekickId: automationId, turnId: receipt.turn.turnId };
  }

  /**
   * The Canvases this person may open, most recently active first, as their
   * sidebar lists them; with `titleQuery`, only those whose title contains it,
   * found among all of them rather than the sidebar's first page.
   */
  async list(titleQuery?: string): Promise<CanvasSidebarRow[]> {
    return (await this.workspace()).canvasListFor({ workspaceId: this.auth.workspaceId, userId: this.auth.userId,
      accessClass: this.auth.role === null ? "guest" : "member", ...(titleQuery ? { titleQuery } : {}) });
  }

  async detail(canvasId: string): Promise<CanvasDetail> {
    return (await this.workspace()).canvasDetail({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor() });
  }

  async archive(canvasId: string): Promise<void> {
    await (await this.workspace()).canvasArchive({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor() });
  }

  /**
   * Delete a Canvas this person made and left blank, joining two objects'
   * views of blank in order:
   *
   * 1. The Organization object judges the Canvas (title, sharing, artifacts,
   *    the Chat's projection), deleting nothing.
   * 2. The Chat seals itself if it holds no message and no other client has
   *    it open: only it knows a message whose projection has not reached the
   *    parent, or a second window, and sealed, it admits no message.
   * 3. The Organization object judges again and deletes its rows; that commit
   *    is the delete. If the Canvas changed in between, the Chat is reopened.
   * 4. The Chat erases its storage, from an alarm entry step 3 commits, so it
   *    retries until it lands (`CANVAS_DISCARD_ERASE_ALARM`).
   *
   * The D1 anchor and route stay: D1 refuses to delete an anchor
   * (`workstreams_reject_post_cutover_delete`), and they hold only the id.
   */
  async discardIfBlank(canvasId: string, leavingTicketId?: string): Promise<{ discarded: boolean }> {
    const workspaceId = asWorkspaceId(this.auth.workspaceId);
    const workspace = await this.workspace();
    const request = { workspaceId, canvasId, actor: this.actor() };
    if (!(await workspace.canvasDiscardIfBlank({ ...request, commit: false })).discarded) return { discarded: false };
    const chat = await durableObjectStubForWorkspace(this.env, this.env.SUBSTREAM_AGENTS, workspaceId,
      conversationObjectName(this.env.AVALON_REGION, workspaceId, asWorkstreamId(canvasId)));
    const address = { workspaceId, parentId: canvasId };
    if (!(await chat.sealBlankConversation({ ...address, ...(leavingTicketId ? { leavingTicketId } : {}) })).sealed) {
      return { discarded: false };
    }
    const result = await workspace.canvasDiscardIfBlank({ ...request, commit: true });
    if (!result.discarded) await chat.unsealBlankConversation(address);
    return result;
  }

  async setAudience(canvasId: string, update: CanvasAudienceUpdate): Promise<CanvasDetail> {
    // Anyone with the link is sharing, which needs a real identity, as
    // `WorkspaceDO.canvasSetArtifactAudience` holds for the agent's tool.
    if (update.artifactVisibility === "public") {
      const account = await this.env.DB.prepare("SELECT unclaimed_at FROM users WHERE id = ?")
        .bind(this.auth.userId).first<{ unclaimed_at: string | null }>();
      if (account?.unclaimed_at) throw unclaimedRefusal();
    }
    return (await this.workspace()).canvasSetAudience({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor(), update });
  }

  /** The Canvases whose notices reach this person, with their choice for each. */
  async noticeChoices(): Promise<CanvasNoticeChoices> {
    // A guest is never admitted by Organization visibility, so has nothing to join.
    return (await this.workspace()).canvasNoticeChoices({ workspaceId: asWorkspaceId(this.auth.workspaceId), userId: this.auth.userId,
      member: this.actor().actorRole !== null });
  }

  /** This person's channels for a Canvas's notices; see `HostedCanvas.setNoticeChoice`. */
  async setNoticeChoice(canvasId: string, channels: NotificationChannel[] | null): Promise<CanvasDetail> {
    return (await this.workspace()).canvasSetNoticeChoice({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor(), channels });
  }

  /** Join a Canvas this person may open, so its notices reach them; see `HostedCanvas.join`. */
  async join(canvasId: string): Promise<CanvasDetail> {
    return (await this.workspace()).canvasJoin({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor() });
  }

  /** Whether this member may ask to open a Canvas they cannot; see `HostedCanvas.access`. */
  async access(canvasId: string): Promise<CanvasAccess> {
    return (await this.workspace()).canvasAccess({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor() });
  }

  /** Ask to open a Canvas; see `HostedCanvas.requestAccess`. */
  async requestAccess(canvasId: string, request: CanvasAccessRequest): Promise<CanvasAccessRequestResult> {
    return (await this.workspace()).canvasRequestAccess({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor(), request });
  }

  /** Approve or deny a request to open a Canvas; see `HostedCanvas.decideAccess`. */
  async decideAccess(canvasId: string, requesterUserId: string, decision: CanvasAccessDecisionRequest["decision"]): Promise<CanvasAccessDecision> {
    return (await this.workspace()).canvasDecideAccess({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor(),
      requesterUserId: asUserId(requesterUserId), decision });
  }

  /** Order this viewer's Pinned group of Canvases or Sidekicks; see `WorkspacePinStorage.reorder`. */
  async reorderPins(kind: "canvas" | "sidekick", itemIds: string[]): Promise<void> {
    await (await this.workspace()).reorderSidebarPins({ workspaceId: this.auth.workspaceId, userId: this.auth.userId, kind, itemIds });
  }

  /** Retitle a Canvas, choose its icon and colour, or both; see `HostedCanvas.update`. */
  async update(canvasId: string, update: CanvasUpdateRequest): Promise<CanvasDetail> {
    return (await this.workspace()).canvasUpdate({ workspaceId: asWorkspaceId(this.auth.workspaceId), canvasId, actor: this.actor(), ...update });
  }

  /** Pin a Canvas or a Sidekick in, or out of, its list's Pinned group; refused for one the viewer may not open. */
  async pin(kind: "canvas" | "sidekick", itemId: string, pinned: boolean): Promise<void> {
    const result = await (await this.workspace()).setSidebarPin({
      workspaceId: this.auth.workspaceId, userId: this.auth.userId, accessClass: this.auth.role === null ? "guest" : "member",
      kind, itemId, pinned,
    });
    if (!result.ok) throw new ApiError(404, kind === "canvas" ? "canvas_not_found" : "sidekick_not_found", "That cannot be pinned here");
  }
}

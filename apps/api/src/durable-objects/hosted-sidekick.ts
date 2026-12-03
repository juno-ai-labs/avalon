import { artifactSidekickBinding, assertArtifactSidekickBindings, assertArtifactSidekickTarget } from "./artifact-sidekick-bindings";
import type { SidekickInvocationRequest } from "./automation-do-protocol";
import type { ConversationToolResolveRequest, ConversationToolResolveResult } from "./workspace-conversation-tool-protocol";
import { assertAudienceInOrganization, HostedConversation, type HostedConversationIdentity, type PriorChildProjection } from "./hosted-conversation";
import { SIDEKICK_RUN_ROW_ALARM_KIND } from "./hosted-sidekick-schema";
import { AUTOMATION_TRIGGER_KINDS_SQL, sidekickRowRunState } from "./sidekick-directory-sql";
import { waitingRunActivityRecipients } from "./workspace-activity";
import { recordSidekickRunNotices } from "./workspace-notification-intent-storage";
import { SidekickRunNotificationSchema, type SidekickRunNotification } from "@rally/contracts/push-notifications";
import { enqueueNotice } from "../services/push-delivery-service";
import { chosenChannels } from "./member-preferences";
import { workspaceRegionalDatabase } from "../services/workspace-runtime-database";
import { conversationObjectName } from "./names";
import {
  MESSAGE_MAX_CHARACTERS, SIDEKICK_DELEGATION_ERRORS, SidekickDelegatesResultSchema,
  SidekickExecutionDelegationSchema, type SidekickExecutionDelegation, type WorkspaceExternalEvent,
  SidekickDelegationAttentionCodeSchema, SIDEKICK_DELEGATION_ATTENTION_MESSAGES, type SidekickDelegationAttentionCode,
  type SidekickDelegationGrant, type SidekickDelegationMutationResult, type SidekickDelegatesResult,
  ExternalEventEvaluatorV1Schema, PersonalPresentationSchema,
  SidekickReviewNoticeV1Schema, type SidekickReviewNoticeV1,
} from "@rally/contracts";
import { SidekickDelegationStorage } from "./sidekick-delegation-storage";
import { SidekickSourceStorage, sidekickSourceError } from "./sidekick-source-storage";
import {
  enqueueSourceNotices, prepareSourceAnswerNotice, prepareSourceRequestNotices, recordSourceRequestAsked, recordSourceRequestSettled,
  type RecordedSourceNotice,
} from "./sidekick-source-notices";
import {
  SidekickSourceAskRequestSchema, SidekickSourceDecisionRequestSchema, SidekickSourceRequestReadSchema,
  SidekickSourceWithdrawRequestSchema,
} from "./automation-do-protocol";
import { canvasReaderAllows, sidekickManages, sidekickReaderAllows, sidekickSharedWith } from "./canvas-sidekick-admission";
import { queueSidekickSourceReconciliation, sidekickSourceRegistrations } from "./sidekick-source-registrations";
import {
  SidekickSourceRequestResultSchema, SidekickSourceRequestViewSchema, SidekickSourcesResultSchema, sourceConnectionCardId,
  type SidekickSource, type SidekickSourceRequest, type SidekickSourceRequestResult,
  type SidekickSourceConnectionState, type SidekickSourceRequestView, type SidekickSourcesResult,
} from "@rally/contracts";
import { restrictedActivityUserIds } from "../lib/activity-visibility";
import {
  SidekickPrepareDelegationRequestSchema, SidekickSetDelegationRequestSchema, SidekickReadDelegationReceiptRequestSchema,
} from "./automation-do-protocol";
import { type SidekickAttachment, SidekickAttachmentSchema } from "@rally/contracts";
import type { Region } from "@rally/contracts/regions";
import { z } from "zod";
import { projectionIsRunning } from "./canvas-agent-activity";
import {
  AutomationDetailSchema,
  SidekickSkillSourceSchema,
  type SidekickSkillSource,
  AutomationDraftSchema,
  AutomationExecutionPrincipalClaimSchema,
  AutomationRunDefinitionV1Schema,
  AutomationRunSchema,
  AutomationSetEvaluatorRulesInputV1Schema,
  ExternalEventRegistrationProjectionV1Schema,
  PROJECT_COLOR_RING,
  WORKSTREAM_ICON_KEYS,
  WorkstreamAppearanceSchema,
  WorkstreamAppearancePatchSchema,
  automationAcceptanceSelections,
  sidekickLoadable,
  automationDraftAcceptanceBlocker,
  asAutomationId,
  asSubstreamId,
  asWorkspaceId,
  asUserId,
  isExternalEventTrigger,
  semanticConditionsForEventType,
  type AutomationDetail,
  type AutomationDraft,
  type AutomationExecutionPrincipalClaim,
  type AutomationRun,
  type AutomationRunDefinitionV1,
  AutomationRunTriggerV1Schema,
  type AutomationRunTriggerV1,
  type AutomationScope,
  externalEventOccurrenceKey,
  withoutUnusableAutomationResourceIds,
} from "@rally/contracts";
import type { WorkspaceRelationship } from "@rally/contracts/scope-grants";
import { zodDiagnosticCode, describeZodIssues, codeShaped } from "@rally/contracts/zod-diagnostics";
import type { ConversationParentAuthorizeViewerRequest } from "@rally/contracts/conversation-parent";

import type { Env } from "../env";
import { ApiError, asApiError } from "../lib/api-error";
import { connectorPluginBindingViews } from "../lib/connector-plugin-views";
import { connectorActivityTriggerDescriptors, storedConnectionScope } from "../lib/connector-activity-triggers";
import { connectorActivitySupportsScope } from "@rally/connectors";
import { connectorRegistryForEnv } from "../lib/connector-registry";
import { sha256 } from "../lib/crypto";
import { conversationMessageOpening } from "@rally/prompts/api/conversation-message-opening";
import { durableObjectStubForWorkspace } from "../lib/durable-object-namespace";
import { externalEventOpening, type EventAbout } from "@rally/prompts/api/external-event-opening";
import { renderAppTaskOpening } from "@rally/prompts/api/app-task-opening";
import { artifactUploadsForSend, recordArtifactUploadSends } from "./workspace-resources-storage";
import { resourceLinkDescriptor } from "./resource-link-descriptor";
import { nextRRuleOccurrence } from "../lib/recurrence";
import { parseRpcInput } from "../lib/rpc-input";
import { uuidV7 } from "../lib/uuid-v7";
import { diagnosticErrorCode, logInfo, logWarn } from "../observability/logger";
import { ConversationAuthorizationRequestSchema, type ConversationAuthorizationRequest } from "../services/authorization-policy";
import { validateDraftEvaluatorRules } from "../services/external-event-evaluator";
import {
  automationMemoryTableResult, prepareAutomationMemoryTables, type PreparedAutomationMemoryTable,
} from "../services/memory-table-service";
import { createWorkspaceMemoryTable, ensureWorkspaceMemoryScope } from "./workspace-memory-storage";

import {
  AutomationActorRequestSchema,
  AutomationRunListRequestSchema,
  type AutomationRunListRequest,
  AutomationRunReadRequestSchema,
  type AutomationRunReadRequest,
  AutomationCreateRequestSchema,
  AutomationExternalEventAdmissionSchema,
  AutomationRunDefinitionRequestSchema,
  AutomationRunNowRequestSchema,
  SidekickConversationMessageRequestSchema,
  type SidekickRunRowProjection,
  type SidekickConversationMessageRequest,
  type SidekickConversationMessageRoute,
  AutomationRunRequestSchema,
  AutomationSetAppearanceRequestSchema,
  AutomationSetAudienceRequestSchema,
  type AutomationSetAudienceRequest,
  AutomationSubmitDefinitionRequestSchema,
  AUTOMATION_RUN_ALARM_KIND,
  AUTOMATION_SCHEDULE_ALARM_KIND,
  AutomationReviewRequestSchema,
  type AutomationReviewRequest,
  SIDEKICK_REVIEW_ALARM_KIND,
  SidekickRunContinuationRequestSchema,
  SidekickRunContinuationSchema,
  SidekickSkillReadRequestSchema,
  type AutomationActor,
  type AutomationActorRequest,
  type AutomationCreateRequest,
  type AutomationExternalEventAdmission,
  type AutomationExternalEventPlan,
  type AutomationRunDefinitionRequest,
  type AutomationRunNowRequest,
  type AutomationRunRequest,
  type AutomationSetAppearanceRequest,
  type AutomationSubmitDefinitionRequest,
  type SidekickRunContinuation,
  type SidekickRunContinuationRefusalCode,
  type SidekickRunContinuationRequest,
  type SidekickRunContinuationSender,
  type SidekickSkillReadRequest,
} from "./automation-do-protocol";
import { RECEIVE_CHILD_EFFECTS_MAX_ENVELOPES, type DirectoryCommonEffect } from "./conversation-parent-object";
import { sidekickAudienceAllows } from "./sidekick-audience";
import { SCHEDULED_ALARM_RETRY_BASE_MS, scheduledAlarmRetryDelay, type ScheduledAlarm, type ScheduledAlarmOutcome, type ScheduledAlarmStore } from "./scheduled-alarms";
import { attachSidekickConversation, conversationIdOf } from "./workspace-sidekick-conversation-storage";

/**
 * A Sidekick's parent, hosted in its Organization's `WorkspaceDO`.
 *
 * Constructed per call for one Sidekick, over the Organization object's own
 * storage: the definition row is the Sidekick's `automation_directory` row,
 * and every other table leads with `sidekick_id`. This is what `SidekickDO`
 * was, moved. It reads and writes the Organization's rows directly, so a
 * method that needs several of them reads them in one statement.
 *
 * Substream `0` is the Sidekick's authoring conversation and each run is a
 * child substream whose id is the run id. Nothing a child reports leaves this
 * object: a child effect lands in the child tables and moves the run row, and
 * the receipt makes a redelivery a no-op.
 *
 * Every change to what the Sidekick has registered (publish, pause, resume,
 * remove, its home's archive) commits the definition row, the schedules, their
 * alarm entries, connector registrations and declared memory tables in one
 * transaction. Hash preparation may yield; table compatibility and metadata
 * reconciliation are synchronous at commit. `docs/automation-lifecycle.md` owns the lifecycle;
 * `docs/hosted-conversation-parents.md` owns the hosting.
 */

/** A stored entry per accepted revision whose declared memory tables are still owed. */
export const SIDEKICK_MEMORY_TABLES_ALARM_KIND = "sidekick_memory_tables";
export const SIDEKICK_DELEGATION_MIGRATION_ALARM_KIND = "sidekick_delegation_migration";
export const SIDEKICK_DELEGATION_SOURCES_ALARM_KIND = "sidekick_delegation_sources";
/**
 * When a Sidekick's wizard is asked to review its recent runs: once this many
 * run finishes have accumulated since the last request or accepted revision,
 * and no sooner than this long after the last request. Product numbers, set
 * by the request that asked for the review (every ten runs, three days
 * apart), not defensive ones; `docs/automation-lifecycle.md` has the reasoning.
 */
export const SIDEKICK_REVIEW_RUN_FLOOR = 10;
export const SIDEKICK_REVIEW_INTERVAL_MS = 3 * 24 * 60 * 60 * 1_000;
/**
 * How many runs a review reads, by outcome: failed runs, then stopped ones,
 * up to the first, runs waiting for input up to the second, and completed
 * runs spaced evenly across the window up to the third. The host picks the
 * sample so the wizard reads a bounded set however many runs there were.
 * Product numbers, set here with no measurement behind them; the team
 * changes them here and nowhere else.
 */
export const SIDEKICK_REVIEW_SAMPLE_LIMITS = { failed: 10, needsInput: 5, completed: 10 } as const;
/** The one review entry a Sidekick has; its inner key. */
const SIDEKICK_REVIEW_ALARM_INNER_KEY = "review";
/**
 * A run reached a state worth telling a person: it waits on input, or it
 * finished. Keyed `<sidekickId>:<runId>:<kind>:<instant>`, one entry per
 * transition, armed in the projection's transaction with the notice as its
 * payload; the entry records the intents and enqueues the pushes.
 */
export const SIDEKICK_RUN_NOTICE_ALARM_KIND = "sidekick_run_notice";
/** The Sidekick alarm kinds `WorkspaceDO` dispatches here. */
export const HOSTED_SIDEKICK_ALARM_KINDS: ReadonlySet<string> = new Set([
  SIDEKICK_RUN_ROW_ALARM_KIND,
  SIDEKICK_RUN_NOTICE_ALARM_KIND,
  AUTOMATION_SCHEDULE_ALARM_KIND,
  AUTOMATION_RUN_ALARM_KIND,
  SIDEKICK_MEMORY_TABLES_ALARM_KIND,
  SIDEKICK_DELEGATION_MIGRATION_ALARM_KIND,
  SIDEKICK_DELEGATION_SOURCES_ALARM_KIND,
  SIDEKICK_REVIEW_ALARM_KIND,
]);

/** `<sidekickId>:<key>`: every Sidekick entry names its Sidekick, so one Sidekick's are cancelled alone. */
export function sidekickAlarmKey(sidekickId: string, key: string): string {
  return `${sidekickId}:${key}`;
}

/** The Sidekick and the inner key a stored entry names; `null` for a key that names neither. */
export function parseSidekickAlarmKey(key: string): { sidekickId: string; key: string } | null {
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  return { sidekickId: key.slice(0, separator), key: key.slice(separator + 1) };
}

/**
 * What a child conversation's state says about the run inside it. `null` marks
 * a state that describes the conversation rather than the run.
 */
const RUN_STATE_FROM_CONVERSATION_STATE: Record<string, RunState | null> = {
  completed: "completed",
  failed: "failed",
  error: "failed",
  budget_exhausted: "failed",
  needs_input: "needs_input",
  stopped: "stopped",
  cancelled: "stopped",
  running: "running",
  scheduled: "running",
  preparing_context: "running",
  waiting_capacity: "running",
  interrupting: "running",
  idle: "running",
  archived: null,
  deleting: null,
  restoring: null,
};
const TERMINAL_RUN_STATES = new Set<RunState>(["completed", "failed", "stopped"]);

export type RunState = "pending" | "running" | "needs_input" | "completed" | "failed" | "stopped";
export type Lifecycle = "draft" | "active" | "paused" | "deleted";

/** A hosted Sidekick's row: its directory row, with every definition column filled. */
export interface HostedSidekickRow extends Record<string, SqlStorageValue> {
  automation_id: string;
  workspace_id: string;
  region: Region;
  author_user_id: string;
  run_as_user_id: string;
  legacy_account_user_id: string | null;
  delegation_migrated: number;
  delegation_attention_code: string | null;
  lifecycle: Lifecycle;
  paused_by: "person" | "room_archive" | null;
  scope: AutomationScope;
  title: string;
  description: string;
  current_definition_revision: number;
  accepted_definition_revision: number | null;
  connector_bindings_json: string;
  default_plugin_ids_json: string;
  activity_source_plugin_ids_json: string;
  evaluator_projection_json: string;
  model_override: string | null;
  effective_after_event_sequence: number | null;
  loadable: number;
  appearance_json: string | null;
  chat_appearance_json: string | null;
  authority_generation: number;
  /** Moved by every Sidekick-side stop of open runs; see `continueRun`. */
  stop_generation: number;
  /** Run finishes since the last review request or accepted revision; see `startReview`. */
  runs_since_review: number;
  /** When the wizard was last asked to review; null before the first request. */
  reviewed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface ReviewRow extends Record<string, SqlStorageValue> {
  review_id: string;
  definition_revision: number;
  coordinator_user_id: string;
  notice_json: string;
  requested_at: number;
  delivered_at: number | null;
}

interface RevisionRow extends Record<string, SqlStorageValue> {
  definition_revision: number;
  definition_json: string;
  evaluator_rules_json: string | null;
  ready: number;
  created_at: number;
}

interface ScheduleRow extends Record<string, SqlStorageValue> {
  schedule_id: string;
  schedule_kind: "calendar" | "interval";
  definition_json: string;
  next_due_at: number | null;
}

interface RunRow extends Record<string, SqlStorageValue> {
  run_id: string;
  occurrence_key: string;
  trigger_json: string;
  definition_revision: number;
  harness_run_id: string;
  state: RunState;
  summary: string | null;
  opening_json: string | null;
  /** Who the run runs as, recorded when it is provisioned; null while pending. */
  run_as_user_id: string | null;
  coordinator_user_id: string | null;
  /** Set when a non-delegate's message started the run: it acts as them alone. */
  requester_user_id: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
  updated_at: number;
}

/** One run with its Sidekick and a definition revision, read together by `runView`. */
interface RunView {
  sidekick: HostedSidekickRow;
  run: RunRow | null;
  /** The revision asked for, else the run's own; null when neither exists. */
  revision: { definition_revision: number; definition_json: string } | null;
}

interface ScheduleDefinition {
  acceptedAt: number;
  intervalSeconds?: number;
  rrule?: string;
  timezone?: string;
}

interface PreparedSchedule {
  id: string;
  kind: "calendar" | "interval";
  definition: ScheduleDefinition;
  nextDueAt: number;
}

/** What a run's provisioning needs, read once by the Queue consumer that provisions it. */
export interface SidekickRunProvisioning {
  region: Region;
  workspaceId: string;
  automationId: string;
  runId: string;
  harnessRunId: string;
  /** Who the run acts as; null when it acts as the Sidekick itself. */
  runAsUserId: string | null;
  modelOverride: string | null;
  definitionRevision: number;
  definition: AutomationRunDefinitionV1;
  /**
   * The event that started the run and the connection it came from, when the
   * host may read what the event is about (for new mail, that one message)
   * and hand it to the run. Null for every other run, and once the person
   * whose connection it is no longer lets that event in.
   */
  eventContent: { connectionId: string; connectorType: string; eventType: string; subject: Record<string, unknown> } | null;
}

/** What a review's delivery needs, read once by the Queue consumer that wakes the wizard. */
export interface SidekickReviewDelivery {
  region: Region;
  workspaceId: string;
  automationId: string;
  reviewId: string;
  coordinatorUserId: string;
  notice: SidekickReviewNoticeV1;
}

/** One request's reads of who is in the Organization, shared across the sources it checks. */
export type SidekickSourceRelationships = Map<string, Promise<WorkspaceRelationship | null>>;

/** What `WorkspaceDO` lends a hosted Sidekick. */
export interface HostedSidekickHost {
  resolveConversationToolTarget(input: ConversationToolResolveRequest): Promise<ConversationToolResolveResult>;
  env: Env;
  storage: DurableObjectStorage;
  /**
   * The Organization's alarm entries. A hosted Sidekick only writes them;
   * `WorkspaceDO` re-arms its one native alarm after every Sidekick call.
   */
  alarms: ScheduledAlarmStore;
  /**
   * Replace this Sidekick's connector registrations, inside the caller's
   * transaction, and return the connector-event sequence they take effect
   * after. Throws when a registration cannot be written; the caller's change
   * then rolls back with it.
   */
  writeRegistrations(automationId: string, evaluators: readonly unknown[]): number;
  /** Change only the differing source rows, preserving queued-event boundaries. */
  reconcileRegistrations(automationId: string, evaluators: readonly unknown[]): void;
  /** After the commit that wrote registrations: the schedule-kind refresh and the Slack source joins. */
  afterRegistrations(automationId: string, revision: number | null, evaluators: readonly unknown[]): Promise<void>;
  /** Inside the transaction that changed a directory row: the sidebar's waterline and a deleted Sidekick's bindings. */
  noteDirectoryChanged(automationId: string, deleted: boolean, now: number): void;
  /** Child execution changed, without changing the Sidekick library row. */
  noteExecutionChanged(sidekickId: string): void;
  /**
   * Inside the transaction that changed one person's read of a shared
   * conversation: their sidebar's waterline, with the Sidekick list sent only
   * to that person's sockets, since nobody else's row moved.
   */
  noteViewerReadChanged(userId: string): void;
  /**
   * Inside the transaction that touched the directory row of a Sidekick that
   * writes Canvases, with what decides who may open them (`sidekickReaderAllows`
   * over scope, lifecycle, executor and `people` list, which `canvasAdmits`
   * reads live). The host marks every viewer's Canvas list moved when that
   * differs from the last it saw, so a run's own touches cost no list push.
   */
  noteWriterReaders(sidekickId: string, readers: string): void;
  /**
   * Inside the transaction that touched the directory row of a Sidekick
   * attached to a Canvas, with what such a Canvas shows of it (name, state,
   * appearance). The host marks the Canvas list moved when that differs from
   * the last it saw.
   */
  noteAttachedSidekickFace(sidekickId: string, face: string): void;
  /** Inside the transaction that attached a Sidekick to the Canvas it was made in: that Canvas's detail and context moved. */
  noteMadeInCanvasChanged(canvasId: string): void;
  readRelationship(workspaceId: string, userId: string): Promise<WorkspaceRelationship | null>;
  /** See `HostedConversationHost.noteActivityChanged`. */
  noteActivityChanged(userId: string): void;
  /** See `HostedConversationHost.noteActivityReadMoved`. */
  noteActivityReadMoved(userId: string, parentId: string): void;
  /** Hand a run to the activity Queue, whose consumer provisions it. */
  sendRunProvision(message: { workspaceId: string; automationId: string; runId: string }): Promise<void>;
  /** Hand a review to the activity Queue, whose consumer wakes the wizard with it. */
  sendReview(message: { workspaceId: string; automationId: string; reviewId: string }): Promise<void>;
}

/** What a run says when the person who asked for it under their own access has left the Organization. */
const SIDEKICK_RUN_REQUESTER_LEFT = "Needs attention: the person who asked for this run is no longer in the Organization";

/**
 * A run's stored trigger, parsed rather than cast: a row an older or newer
 * build wrote is refused by the field it got wrong
 * (`sidekick_run_trigger_invalid:<field>`), not read as a shape it is not.
 */
function storedRunTrigger(json: string): AutomationRunTriggerV1 {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("sidekick_run_trigger_unparseable");
  }
  const parsed = AutomationRunTriggerV1Schema.safeParse(value);
  if (!parsed.success) throw new Error(zodDiagnosticCode(parsed.error, "sidekick_run_trigger") ?? "sidekick_run_trigger_invalid");
  return parsed.data;
}

function first<T extends Record<string, SqlStorageValue>>(cursor: SqlStorageCursor<T>): T | null {
  return cursor.toArray()[0] ?? null;
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

/** The payload a replay arms a run-row entry with; see `replayRunRows`. */
const SIDEKICK_RUN_ROW_REPLAY_PAYLOAD = JSON.stringify({ replay: true });

function forbidden(): ApiError {
  return new ApiError(403, "sidekick_forbidden", "You cannot manage this Sidekick");
}

function scheduleDueAfter(kind: "calendar" | "interval", definitionJson: string, after: number): number | null {
  const definition = JSON.parse(definitionJson) as ScheduleDefinition;
  if (kind === "interval") return after + definition.intervalSeconds! * 1_000;
  return nextRRuleOccurrence(
    definition.rrule!,
    definition.timezone!,
    new Date(definition.acceptedAt),
    new Date(after),
  )?.getTime() ?? null;
}



/** What a skill read says about its audience: the request without the Sidekick it names. */
type SidekickAudienceRequest = Omit<SidekickSkillReadRequest, "workspaceId" | "automationId">;

/** Instruction-use audience is independent of authoring/history admission. */
function skillAudienceAllows(row: HostedSidekickRow, request: SidekickAudienceRequest): boolean {
  return sidekickAudienceAllows({
    scope: row.scope,
    authorUserId: row.author_user_id,
    runAsUserId: row.run_as_user_id,
  }, request);
}

/**
 * A Sidekick's rail metadata for one receiving conversation, from its row
 * alone; `null` when the conversation's audience may not see it. Pure, so a
 * batch read decides every row it selected in one pass.
 */
export function skillSummary(
  row: HostedSidekickRow,
  request: SidekickAudienceRequest,
): SidekickAttachment | null {
  if (row.lifecycle === "deleted" || !skillAudienceAllows(row, request)) return null;
  return SidekickAttachmentSchema.parse({
    id: row.automation_id, name: row.title, description: row.description,
    available: row.lifecycle === "active" && row.loadable === 1
      && row.accepted_definition_revision !== null,
  });
}

/**
 * What a Sidekick lends a run as a skill, from its row and accepted revision;
 * `null` when it lends nothing to this conversation. Pure, like `skillSummary`.
 */
export function skillSource(
  row: HostedSidekickRow & { accepted_definition_json: string | null },
  request: SidekickAudienceRequest,
): SidekickSkillSource | null {
  if (row.lifecycle === "deleted" || row.accepted_definition_revision === null) return null;
  if (!request.existingExecution && (row.lifecycle !== "active" || row.loadable !== 1)) return null;
  if (!skillAudienceAllows(row, request)) return null;
  if (row.accepted_definition_json === null) throw new Error("sidekick_accepted_revision_missing");
  const definition = AutomationDraftSchema.parse(JSON.parse(row.accepted_definition_json));
  return SidekickSkillSourceSchema.parse({
    id: row.automation_id, revision: row.accepted_definition_revision, loadable: row.loadable === 1,
    name: definition.name, description: definition.description,
    whenToUse: definition.whenToUse || definition.description, instructions: definition.instructions,
  });
}

/** What a stored event is about, by its provider's ids; nothing when the row is gone. */
function eventAbout(row: {
  item_type: string | null; item_id: string | null; resource_type: string | null; provider_resource_id: string | null;
} | null | undefined): EventAbout {
  const ref = (type: string | null | undefined, id: string | null | undefined) => type && id ? { type, id } : null;
  return { item: ref(row?.item_type, row?.item_id), resource: ref(row?.resource_type, row?.provider_resource_id) };
}

export class HostedSidekick extends HostedConversation<HostedSidekickHost> {
  constructor(host: HostedSidekickHost, sidekickId: string) {
    super(host, sidekickId, "automation");
  }

  protected readonly codeNoun = "sidekick";

  get sidekickId(): string {
    return this.parentId;
  }

  protected override logFields(): Record<string, unknown> {
    const row = this.row();
    return { workspace_id: row?.workspace_id ?? null, automation_id: this.sidekickId, parent_kind: "automation" };
  }

  // ---------------------------------------------------------------------------
  // The Sidekick itself.
  // ---------------------------------------------------------------------------

  /** Bring the Sidekick into existence, in draft, with its conversation reserved. */
  async create(input: AutomationCreateRequest): Promise<{ created: boolean }> {
    const request = parseRpcInput(AutomationCreateRequestSchema, input, "create");
    if (request.automationId !== this.sidekickId) throw new Error("sidekick_identity_mismatch");
    const creatorRelationship = await this.host.readRelationship(request.workspaceId, request.authorUserId);
    const active = creatorRelationship?.status === "active";
    const author = {
      userId: request.authorUserId,
      actorRole: active && creatorRelationship.accessClass === "member" ? creatorRelationship.role ?? "member" as const : null,
    };
    const existing = this.row();
    if (existing) {
      this.assertSidekick(request.workspaceId, request.automationId);
      if (request.madeInCanvasId !== undefined) {
        if (!active) throw this.delegationError("sidekick_delegation_membership_unavailable");
        // A replay is its author's, of the same create: a caller-minted id
        // that names somebody else's Sidekick, or one this Canvas did not
        // make, is not answered as though this request had made it.
        if (existing.author_user_id !== request.authorUserId || !this.madeIn(request.madeInCanvasId)) {
          throw new ApiError(409, "sidekick_id_unavailable", "This Sidekick id is already in use");
        }
      }
      return { created: false };
    }
    if (!active) throw this.delegationError("sidekick_delegation_membership_unavailable");
    const now = Date.now();
    const madeInCanvasId = request.madeInCanvasId ?? null;
    // The insert is the existence check: a repeat finds the row and returns
    // nothing, and is answered from the row it found.
    return this.storage.transactionSync(() => {
      // A Sidekick made in a Canvas's Chat: the person asking must be in that
      // Canvas now, since the Sidekick's runs will write there for them.
      if (madeInCanvasId !== null) this.assertMadeInCanvas(request.workspaceId, madeInCanvasId, author);
      // A Canvas and a Sidekick are both conversation parents named by one
      // id space, and a Sidekick's row is asked for first: an id that names a
      // Canvas would take that Canvas's conversation over. Asked where the
      // caller chose the id, which is only the request made for a Canvas.
      if (madeInCanvasId !== null
        && this.sql.exec(`SELECT 1 FROM canvas_directory WHERE canvas_id = ? LIMIT 1`, request.automationId).toArray().length > 0) {
        throw new ApiError(409, "sidekick_id_unavailable", "This Sidekick id is already in use");
      }
      const created = this.sql.exec(
        `INSERT INTO automation_directory
           (automation_id, workspace_id, region, author_user_id, run_as_user_id, source_version, payload_hash,
            lifecycle, paused_by, scope, owning_workstream_id, owning_substream_id, owning_room_archived_at,
            title, description, next_run_at, projected_at, loadable, appearance_json,
            current_definition_revision, accepted_definition_revision, connector_bindings_json,
            default_plugin_ids_json, activity_source_plugin_ids_json, evaluator_projection_json,
            model_override, effective_after_event_sequence, authority_generation,
            stop_generation, chat_appearance_json, delegation_migrated, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'hosted', 'draft', NULL, ?, NULL, '0', NULL, '', '', NULL, ?, 0, NULL,
                 0, NULL, '{}', '[]', '{}', '[]', NULL, NULL, ?, 0, NULL, 1, ?, ?)
         ON CONFLICT(automation_id) DO NOTHING
         RETURNING automation_id`,
        request.automationId,
        request.workspaceId,
        this.env.AVALON_REGION,
        request.authorUserId,
        request.authorUserId,
        request.scope,
        now,
        request.authorityGeneration,
        now,
        now,
      ).toArray().length === 1;
      if (!created) {
        this.assertSidekick(request.workspaceId, request.automationId);
        return { created: false };
      }
      // The same transaction attaches it, so a Sidekick a Canvas made always
      // reaches that Canvas: there is no made-but-unattached state to repair.
      if (madeInCanvasId !== null) {
        attachSidekickConversation(this.sql, { automationId: this.sidekickId, madeHere: true,
          address: { parentKind: "canvas", parentId: madeInCanvasId, substreamId: "0" }, userId: request.authorUserId, now });
        this.host.noteMadeInCanvasChanged(madeInCanvasId);
      }
      this.registerChild("0", "main", request.authorUserId, now);
      if (!this.delegations().read(this.sidekickId, request.authorUserId)) {
        this.delegations().mutate({
          sidekickId: this.sidekickId, userId: request.authorUserId, actorUserId: request.authorUserId,
          operationId: request.automationId, allowed: true, expectedGeneration: 0,
          membershipIncarnation: creatorRelationship.incarnation, source: "creation", label: "New Sidekick",
        }, now);
      }
      this.host.noteDirectoryChanged(this.sidekickId, false, now);
      return { created: true };
    });
  }

  /** Whether this Canvas's Chat, or a request for this Canvas, made the Sidekick. */
  private madeIn(canvasId: string): boolean {
    return this.sql.exec(
      `SELECT 1 FROM sidekick_conversation_attachments
        WHERE automation_id = ? AND parent_kind = 'canvas' AND parent_id = ? AND substream_id = '0' AND made_here = 1`,
      this.sidekickId, canvasId,
    ).toArray().length > 0;
  }

  /** The Canvas a Sidekick is being made in: this Organization's, not archived, and open to the person asking. */
  private assertMadeInCanvas(workspaceId: string, canvasId: string, actor: { userId: string; actorRole: "owner" | "admin" | "member" | null }): void {
    const canvas = first(this.sql.exec<{
      canvas_id: string; created_by_user_id: string; writer_sidekick_id: string | null; visibility: string; archived_at: number | null;
    }>(
      `SELECT canvas_id, created_by_user_id, writer_sidekick_id, visibility, archived_at
         FROM canvas_directory WHERE canvas_id = ? AND workspace_id = ?`, canvasId, workspaceId,
    ));
    if (canvas && canvas.archived_at !== null) throw new ApiError(409, "canvas_archived", "This Canvas was archived");
    if (!canvas || !canvasReaderAllows(canvas, actor, this.sql)) throw new ApiError(404, "canvas_not_found", "This Canvas does not exist");
  }

  /**
   * Archive a Sidekick with the Canvas whose Chat made it, inside that
   * archive's transaction. No manager is asked: whoever archived the Canvas
   * manages what it made.
   * The caller owes `afterRegistrations` once the transaction commits.
   */
  archiveWithCanvas(now: number): boolean {
    const row = this.row();
    if (!row || row.lifecycle === "deleted") return false;
    this.archive(now);
    return true;
  }

  private delegations(): SidekickDelegationStorage {
    return new SidekickDelegationStorage(this.storage);
  }

  private sources(): SidekickSourceStorage {
    return new SidekickSourceStorage(this.storage);
  }

  /**
   * Whether a source is still its person's to give: they are in the
   * Organization, in the membership they gave it under. Reading the Sidekick
   * is not asked for, unlike a delegate: a person's events keep arriving
   * after they stop looking, until they take the source back.
   */
  async sourceEligible(source: SidekickSource, relationships: SidekickSourceRelationships = new Map()): Promise<boolean> {
    const row = this.row();
    if (!row || row.lifecycle === "deleted") return false;
    let pending = relationships.get(source.userId);
    if (!pending) {
      pending = this.host.readRelationship(row.workspace_id, source.userId);
      relationships.set(source.userId, pending);
    }
    const relationship = await pending;
    return relationship?.status === "active" && relationship.incarnation === source.membershipIncarnation;
  }

  private async eligibleSources(relationships: SidekickSourceRelationships = new Map()): Promise<SidekickSource[]> {
    const sources = this.sources().forSidekick(this.sidekickId);
    const eligible = await Promise.all(sources.map((source) => this.sourceEligible(source, relationships)));
    return sources.filter((_source, index) => eligible[index]);
  }

  /** Enroll missing legacy creators and retain the previous task account's grant. */
  private async migrateDelegation(): Promise<void> {
    const row = this.row();
    if (!row || row.delegation_migrated === 1) return;
    const users = [...new Set([row.author_user_id, ...(row.legacy_account_user_id ? [row.legacy_account_user_id] : [])])];
    const relationships = await Promise.all(users.map(async (userId) => ({ userId,
      relationship: await this.host.readRelationship(row.workspace_id, userId),
    })));
    this.storage.transactionSync(() => {
      const current = this.row();
      if (!current || current.delegation_migrated === 1) return;
      for (const { userId, relationship } of relationships) {
        if (relationship?.status === "active" && !this.delegations().read(this.sidekickId, userId)) {
          this.delegations().mutate({
            sidekickId: this.sidekickId, userId, actorUserId: userId,
            operationId: uuidV7(), allowed: true, expectedGeneration: 0,
            membershipIncarnation: relationship.incarnation, source: "migration", label: current.title || "Unavailable Sidekick",
          });
        }
      }
      this.sql.exec("UPDATE automation_directory SET delegation_migrated=1 WHERE automation_id=?", this.sidekickId);
    });
  }

  /** One eventually consistent authorization view shared by admission and operation selection. */
  async readExecutionDelegation(input: { workspaceId: string; automationId: string; runId?: string }): Promise<SidekickExecutionDelegation> {
    const request = parseRpcInput(z.strictObject({ workspaceId: z.string().uuid(), automationId: z.string().uuid(),
      runId: z.string().uuid().optional() }), input, "sidekick_execution_delegation");
    this.assertSidekick(request.workspaceId, request.automationId);
    // A run a non-delegate asked for acts as them alone: their own accounts,
    // never a delegate's (the PRD's "delegate access only for its own runs").
    const requester = request.runId === undefined ? null : first(this.sql.exec<{ requester_user_id: string | null; created_at: number }>(
      `SELECT requester_user_id, created_at FROM sidekick_runs WHERE sidekick_id = ? AND run_id = ?`, this.sidekickId, request.runId,
    ));
    if (requester?.requester_user_id) {
      // As `runPrincipal` decides: a requester who has left the Organization
      // leaves the run nobody to act as.
      const active = await this.requesterActive(request.workspaceId, requester.requester_user_id);
      const row = this.assertSidekick(request.workspaceId, request.automationId);
      return SidekickExecutionDelegationSchema.parse({
        sidekickId: this.sidekickId, creatorUserId: row.author_user_id,
        accountUserId: row.legacy_account_user_id ?? row.author_user_id,
        delegates: active ? [{ userId: requester.requester_user_id, generation: 0, grantedAt: requester.created_at }] : [],
        requesterUserId: requester.requester_user_id,
      });
    }
    await this.migrateDelegation();
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    const grants = this.delegations().forSidekick(this.sidekickId);
    const available = await Promise.all(grants.map(async (grant) => await this.delegationEligible(grant) ? grant : null));
    return SidekickExecutionDelegationSchema.parse({
      sidekickId: this.sidekickId, creatorUserId: row.author_user_id,
      accountUserId: row.legacy_account_user_id ?? row.author_user_id,
      delegates: available.flatMap((grant) => grant ? [{ userId: grant.userId, generation: grant.generation, grantedAt: grant.grantedAt! }] : []),
    });
  }

  private async coordinator(
    preferredUserId: string | null = null,
    audienceUserIds: readonly string[] | null = null,
    preferSource = true,
    eligibility = new Map<string, Promise<boolean>>(),
  ): Promise<string | null> {
    const initial = this.row();
    if (!initial || initial.lifecycle === "deleted") return null;
    await this.migrateDelegation();
    const row = this.row();
    if (!row || row.lifecycle === "deleted") return null;
    const grants = this.delegations().forSidekick(this.sidekickId)
      .filter((grant) => grant.allowed && (audienceUserIds === null || audienceUserIds.includes(grant.userId)));
    if (grants.length === 0) return null;
    const eligible = (userId: string): Promise<boolean> => {
      const grant = grants.find((candidate) => candidate.userId === userId);
      if (!grant) return Promise.resolve(false);
      const key = `${this.sidekickId}:${grant.userId}:${grant.generation}`;
      let pending = eligibility.get(key);
      if (!pending) {
        pending = this.delegationEligible(grant);
        eligibility.set(key, pending);
      }
      return pending;
    };
    if (preferredUserId !== null && await eligible(preferredUserId)) return preferredUserId;
    const bindingsByPlugin = JSON.parse(row.connector_bindings_json) as Record<string, string>;
    const bindings = preferSource ? Object.values(JSON.parse(row.activity_source_plugin_ids_json) as Record<string, string>)
      .flatMap((pluginId) => bindingsByPlugin[pluginId] ? [bindingsByPlugin[pluginId]!] : []) : [];
    const owners = bindings.length === 0 ? [] : this.sql.exec<{ owner_user_id: string }>(
      "SELECT owner_user_id FROM connector_connections WHERE id IN (SELECT value FROM json_each(?)) AND owner_user_id IS NOT NULL ORDER BY id",
      JSON.stringify(bindings),
    ).toArray().map((connection) => connection.owner_user_id);
    const availableOwners = await Promise.all(owners.map(eligible));
    const sourceOwner = owners.find((_userId, index) => availableOwners[index]);
    if (sourceOwner) return sourceOwner;
    if (await eligible(row.author_user_id)) return row.author_user_id;
    const available = await Promise.all(grants.map((grant) => eligible(grant.userId)));
    return grants.find((_grant, index) => available[index])?.userId ?? null;
  }

  /**
   * Whether an event may start this Sidekick, and under whose filter.
   *
   * An event the whole Organization can see needs nobody: the Sidekick
   * watches an Organization connection as itself. An event limited to an
   * audience (a person's own connection, or a private place on an
   * Organization connection) enters only through the source of somebody in
   * that audience, for that connection and that event type. Null refuses it.
   *
   * `conditions` is empty when a source lets the event in unfiltered; otherwise
   * it holds each source's written condition, any one of which admits.
   * Delegation is not read. Matching shares the relationship reads of one
   * request; delivery checks afresh.
   *
   * `audience` is whose event it is, for choosing who the run acts as: the
   * owner of a person's connection, the people a private place is limited
   * to, or null for an event the whole Organization can see.
   */
  async eventSource(
    event: WorkspaceExternalEvent, registrationId: string, relationships: SidekickSourceRelationships = new Map(),
  ): Promise<{ conditions: string[]; connectorType: string | null; audience: string[] | null } | null> {
    const stored = this.sql.exec<{
      connection_id: string; connector_type: string; connection_scope: string; connection_owner_user_id: string | null;
      target_user_ids_json: string; visibility_json: string;
    }>(`SELECT connection_id,connector_type,connection_scope,connection_owner_user_id,target_user_ids_json,visibility_json
          FROM workspace_connector_events WHERE event_id=?`, event.id).toArray()[0];
    const registered = this.sql.exec<{ connection_id: string; connector_type: string; scope: string; owner_user_id: string | null }>(
      `SELECT registration.connection_id,registration.connector_type,connection.scope,connection.owner_user_id
         FROM workspace_external_event_registrations registration
         JOIN connector_connections connection ON connection.id=registration.connection_id
        WHERE registration.registration_id=? AND registration.automation_id=?`, registrationId, this.sidekickId,
    ).toArray()[0];
    const connectionId = stored?.connection_id ?? registered?.connection_id ?? event.sourceConnectionId ?? null;
    const connectorType = stored?.connector_type ?? registered?.connector_type ?? null;
    const personal = (stored?.connection_scope ?? registered?.scope ?? event.sourceConnectionScope) === "personal";
    const owner = stored?.connection_owner_user_id ?? registered?.owner_user_id ?? event.sourceConnectionOwnerUserId ?? null;
    const restricted = stored ? restrictedActivityUserIds(stored)
      : event.audienceKind === "restricted" ? event.audienceUserIds : null;
    if (!personal && restricted === null) return { conditions: [], connectorType, audience: null };
    if (personal && (!owner || (restricted !== null && !restricted.includes(owner)))) return null;
    const audience = personal ? [owner!] : restricted!;
    if (connectionId === null) return null;
    const candidates = this.sources().forSidekick(this.sidekickId).filter((source) => source.connectionId === connectionId
      && audience.includes(source.userId) && source.eventType === event.eventType);
    const eligible = await Promise.all(candidates.map((source) => this.sourceEligible(source, relationships)));
    const admitting = candidates.filter((_source, index) => eligible[index]);
    if (admitting.length === 0) return null;
    // One person letting it in unfiltered is enough: their filter is theirs
    // alone, and nobody else's narrows it.
    const conditions = admitting.some((source) => source.condition === null) ? []
      : [...new Set(admitting.map((source) => source.condition!))];
    return { conditions, connectorType, audience };
  }

  private delegationError(code: keyof typeof SIDEKICK_DELEGATION_ERRORS): ApiError {
    return new ApiError(code === "sidekick_not_found" ? 404 : 409, code, SIDEKICK_DELEGATION_ERRORS[code]);
  }

  /**
   * Safe failure state, with no event payload or provider error retained in
   * the directory.
   *
   * `no_eligible_delegate` is also what keeps a Sidekick stopped
   * (`admitOccurrence`), so no other warning replaces it: only clearing it
   * does, which a delegate's run or a resume is what does. A warning that
   * could overwrite it would start the Sidekick with nobody's act.
   */
  noteDelegationAttention(code: SidekickDelegationAttentionCode | null): void {
    this.storage.transactionSync(() => {
      const changed = this.sql.exec(
        `UPDATE automation_directory SET delegation_attention_code=?1
          WHERE automation_id=?2 AND delegation_attention_code IS NOT ?1
            AND (?1 IS NULL OR delegation_attention_code IS NOT 'no_eligible_delegate')
          RETURNING automation_id`,
        code, this.sidekickId,
      ).toArray().length > 0;
      if (changed) this.touchDirectory(Date.now());
    });
  }

  /** The existing membership projection may lag; grant generations do not confer human access. */
  async delegationEligible(grant: SidekickDelegationGrant): Promise<boolean> {
    if (!grant.allowed) return false;
    const row = this.row();
    if (!row || row.lifecycle === "deleted") return false;
    const relationship = await this.host.readRelationship(row.workspace_id, grant.userId);
    return relationship?.status === "active" && relationship.incarnation === grant.membershipIncarnation &&
      sidekickReaderAllows(row, { userId: grant.userId, actorRole: relationship.role }, this.sql);
  }

  /** Capture before asynchronous dispatch. Withdrawal needs no viewer or membership access. */
  async prepareMyDelegation(input: z.input<typeof SidekickPrepareDelegationRequestSchema>): Promise<{ generation: number }> {
    const request = parseRpcInput(SidekickPrepareDelegationRequestSchema, input, "sidekick_delegation_prepare");
    if (request.automationId !== this.sidekickId) throw new Error("sidekick_identity_mismatch");
    // Preparation records intent, not permission; enrollment is authorized once,
    // at the mutation that could actually grant authority.
    return this.delegations().prepare(this.sidekickId, request.userId, request.operationId, request.allowed);
  }

  private async assertDelegationEnrollment(workspaceId: string, userId: string, organizationTarget = false): Promise<{ row: HostedSidekickRow; relationship: WorkspaceRelationship }> {
    const row = this.row();
    if (!row || row.workspace_id !== workspaceId || row.lifecycle === "deleted") throw this.delegationError("sidekick_not_found");
    const relationship = await this.host.readRelationship(workspaceId, userId);
    if (!relationship || relationship.status !== "active") throw this.delegationError("sidekick_delegation_membership_unavailable");
    if (!organizationTarget && !sidekickReaderAllows(row, { userId, actorRole: relationship.role }, this.sql)) throw this.delegationError("sidekick_not_found");
    return { row, relationship };
  }

  async setDelegation(input: z.input<typeof SidekickSetDelegationRequestSchema>): Promise<SidekickDelegationMutationResult> {
    const request = parseRpcInput(SidekickSetDelegationRequestSchema, input, "sidekick_delegation_set");
    if (request.automationId !== this.sidekickId) throw new Error("sidekick_identity_mismatch");
    const actorUserId = request.actorUserId ?? request.userId;
    if (actorUserId !== request.userId) {
      await this.assertDelegationEnrollment(request.workspaceId, actorUserId);
    }
    const enrollment = request.allowed ? await this.assertDelegationEnrollment(request.workspaceId, request.userId, actorUserId !== request.userId) : null;
    if (request.allowed && this.row()?.lifecycle === "deleted") throw this.delegationError("sidekick_delegation_unavailable");
    return this.storage.transactionSync(() => {
      const result = this.delegations().mutate({
        sidekickId: this.sidekickId, userId: request.userId, actorUserId,
        operationId: request.operationId, allowed: request.allowed, expectedGeneration: request.expectedGeneration,
        membershipIncarnation: enrollment?.relationship.incarnation ?? null, source: request.source,
        label: enrollment?.row.title || "Unavailable Sidekick",
      });
      if (this.row()) this.host.noteDirectoryChanged(this.sidekickId, false, Date.now());
      return result;
    });
  }

  /** Own receipt reconciliation survives loss of membership, visibility and deletion. */
  async readMyDelegationReceipt(input: z.input<typeof SidekickReadDelegationReceiptRequestSchema>) {
    const request = parseRpcInput(SidekickReadDelegationReceiptRequestSchema, input, "sidekick_delegation_receipt");
    if (request.automationId !== this.sidekickId) throw new Error("sidekick_identity_mismatch");
    if (request.actorUserId && request.actorUserId !== request.userId) {
      await this.assertDelegationEnrollment(request.workspaceId, request.actorUserId);
    }
    const found = this.delegations().receipt({ ...request, actorUserId: request.actorUserId ?? request.userId, sidekickId: this.sidekickId });
    if (found.outcome === "accepted" && found.result.allowed && !await this.delegationEligible(found.grant)) {
      return { outcome: "unavailable" as const };
    }
    return found;
  }

  async readDelegation(input: AutomationActorRequest): Promise<SidekickDelegatesResult> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "sidekick_delegation_read");
    const row = this.row();
    if (!row || row.workspace_id !== request.workspaceId || row.lifecycle === "deleted") throw this.delegationError("sidekick_not_found");
    const relationship = await this.host.readRelationship(request.workspaceId, request.actor.userId);
    if (relationship?.status !== "active" || !sidekickReaderAllows(row, {
      userId: request.actor.userId, actorRole: relationship.role,
    }, this.sql)) throw this.delegationError("sidekick_not_found");
    const grants = this.delegations().forSidekick(this.sidekickId).filter((grant) => grant.allowed);
    const [people, availability] = await Promise.all([this.env.DB.prepare(
      "SELECT id,name,avatar_url,presentation_json FROM users WHERE id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify([...new Set([row.author_user_id, ...grants.map((grant) => grant.userId)])]))
      .all<{ id: string; name: string | null; avatar_url: string | null; presentation_json: string | null }>(),
      Promise.all(grants.map((grant) => this.delegationEligible(grant))),
    ]);
    const identities = new Map(people.results.map((person) => {
      let raw: unknown;
      try { raw = person.presentation_json ? JSON.parse(person.presentation_json) : null; }
      catch { throw new Error("sidekick_delegate_presentation_invalid:presentation_json"); }
      const parsed = PersonalPresentationSchema.nullable().safeParse(raw);
      if (!parsed.success) throw new Error(codeShaped(`sidekick_delegate_presentation_invalid:${describeZodIssues(parsed.error)}`));
      return [person.id, { userId: person.id, displayName: person.name || "Rally user", avatarUrl: person.avatar_url,
        presentation: parsed.data }];
    }));
    const identity = (userId: string) => identities.get(userId) ?? { userId, displayName: "Rally user", avatarUrl: null, presentation: null };
    return SidekickDelegatesResultSchema.parse({
      sidekickId: this.sidekickId, creatorUserId: row.author_user_id,
      creator: identity(row.author_user_id),
      you: { userId: request.actor.userId, allowed: this.delegations().read(this.sidekickId, request.actor.userId)?.allowed ?? false },
      delegates: grants.map((grant, index) => ({ ...identity(grant.userId), eligible: availability[index]! })),
    });
  }

  // ---------------------------------------------------------------------------
  // Sources: whose events may start this Sidekick. docs/sidekick-sources.md.
  // ---------------------------------------------------------------------------

  /**
   * Names and faces for the people a source or a request names, in one read.
   * A stored presentation this build cannot read is left out and the person
   * is drawn by their name: a face is not worth refusing somebody their own
   * request over.
   */
  async sourcePeople(userIds: readonly string[]): Promise<(userId: string) => SidekickSourceRequestView["person"]> {
    const unique = [...new Set(userIds)];
    const people = unique.length === 0 ? [] : (await this.env.DB.prepare(
      "SELECT id,name,avatar_url,presentation_json FROM users WHERE id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(unique)).all<{ id: string; name: string | null; avatar_url: string | null; presentation_json: string | null }>()).results;
    const identities = new Map(people.map((person) => {
      let raw: unknown;
      try { raw = person.presentation_json ? JSON.parse(person.presentation_json) : null; } catch { raw = null; }
      const parsed = PersonalPresentationSchema.nullable().safeParse(raw);
      return [person.id, { userId: asUserId(person.id), displayName: person.name || "Rally user", avatarUrl: person.avatar_url,
        presentation: parsed.success ? parsed.data : null }];
    }));
    return (userId) => identities.get(userId) ?? { userId: asUserId(userId), displayName: "Rally user", avatarUrl: null, presentation: null };
  }

  private sourceRequestView(
    row: HostedSidekickRow, request: SidekickSourceRequest, viewerUserId: string, person: SidekickSourceRequestView["person"],
  ): SidekickSourceRequestView {
    return SidekickSourceRequestViewSchema.parse({
      requestId: request.requestId, sidekickId: this.sidekickId, sidekickName: row.title || "Sidekick",
      person, connectorType: request.connectorType, eventTypes: request.eventTypes, condition: request.condition,
      state: request.state, requestedByName: request.requestedByName, yours: request.userId === viewerUserId,
      connection: this.sourceConnectionState(row.workspace_id, request.userId, request.connectorType, request.eventTypes),
      connect: this.sourceConnect(request.connectorType, request.eventTypes),
      createdAt: request.createdAt, decidedAt: request.decidedAt,
    });
  }

  /**
   * Whether a person may see a request: the person asked, whoever asked,
   * anyone who reads or manages the Sidekick, and anyone who can open the
   * Canvas it was asked in, since its card is drawn there for all of them.
   */
  private async sourceRequestVisible(row: HostedSidekickRow, request: SidekickSourceRequest, actor: AutomationActor): Promise<boolean> {
    if (request.userId === actor.userId || request.requestedByUserId === actor.userId) return true;
    if (sidekickReaderAllows(row, { userId: actor.userId, actorRole: actor.actorRole ?? null }, this.sql)) return true;
    if (await this.managerAllows(row, actor)) return true;
    if (request.place?.parentKind !== "canvas") return false;
    return this.canvasOpenTo(row.workspace_id, request.place.parentId, actor);
  }

  /** Whether a person can open a Canvas now: where a request was asked, and where its notice may lead. */
  private canvasOpenTo(workspaceId: string, canvasId: string, actor: { userId: string; actorRole?: AutomationActor["actorRole"] | null | undefined }): boolean {
    const canvas = first(this.sql.exec<{
      canvas_id: string; created_by_user_id: string; writer_sidekick_id: string | null; visibility: string; archived_at: number | null;
    }>(`SELECT canvas_id, created_by_user_id, writer_sidekick_id, visibility, archived_at
          FROM canvas_directory WHERE canvas_id = ? AND workspace_id = ?`, canvasId, workspaceId));
    return canvas !== null && canvasReaderAllows(canvas, { userId: actor.userId, actorRole: actor.actorRole ?? null }, this.sql);
  }

  /** Who lets events in, and who has been asked. Read by whoever reads or manages the Sidekick. */
  async readSources(input: AutomationActorRequest): Promise<SidekickSourcesResult> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "sidekick_sources_read");
    const row = this.row();
    if (!row || row.workspace_id !== request.workspaceId || row.lifecycle === "deleted") throw forbidden();
    const relationship = await this.host.readRelationship(request.workspaceId, request.actor.userId);
    const actor = { ...request.actor, actorRole: relationship?.status === "active" ? relationship.role : null };
    if (relationship?.status !== "active"
      || !(sidekickReaderAllows(row, { userId: actor.userId, actorRole: actor.actorRole ?? null }, this.sql) || await this.managerAllows(row, actor))) {
      throw forbidden();
    }
    const sources = this.sources().forSidekick(this.sidekickId);
    const requests = this.sources().requestsForSidekick(this.sidekickId).filter((entry) => entry.state === "pending" || entry.state === "declined");
    const relationships: SidekickSourceRelationships = new Map();
    const [person, available] = await Promise.all([
      this.sourcePeople([...sources.map((source) => source.userId), ...requests.map((entry) => entry.userId)]),
      Promise.all(sources.map((source) => this.sourceEligible(source, relationships))),
    ]);
    const connections = new Map(this.sql.exec<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM connector_connections WHERE workspace_id = ?`, row.workspace_id,
    ).toArray().map((connection) => [connection.id, connection.display_name]));
    // A person reads what they let in from a connection as one line per filter: the event
    // types that share a condition, together.
    const listed = new Map<string, { source: SidekickSource; eventTypes: string[]; available: boolean }>();
    for (const [index, source] of sources.entries()) {
      const key = JSON.stringify([source.userId, source.connectionId, source.condition]);
      const entry = listed.get(key) ?? { source, eventTypes: [], available: available[index]! };
      entry.eventTypes.push(source.eventType);
      listed.set(key, entry);
    }
    return SidekickSourcesResultSchema.parse({
      sidekickId: this.sidekickId,
      sources: [...listed.values()].map(({ source, eventTypes, available: stillTheirs }) => ({
        person: person(source.userId), connectionId: source.connectionId,
        connectionName: connections.get(source.connectionId) ?? "", connectorType: source.connectorType,
        eventTypes: eventTypes.sort(), condition: source.condition, available: stillTheirs,
        yours: source.userId === actor.userId,
      })),
      requests: requests.map((entry) => this.sourceRequestView(row, entry, actor.userId, person(entry.userId))),
    });
  }

  /**
   * One request as one person may see it, for its card; null when they may
   * not. `people` is a lookup the caller already made for several requests.
   */
  async readSourceRequest(input: z.input<typeof SidekickSourceRequestReadSchema>,
    people?: (userId: string) => SidekickSourceRequestView["person"]): Promise<SidekickSourceRequestView | null> {
    const request = parseRpcInput(SidekickSourceRequestReadSchema, input, "sidekick_source_request_read");
    const row = this.row();
    const stored = this.sources().readRequest(request.requestId);
    if (!row || row.workspace_id !== request.workspaceId || !stored || stored.sidekickId !== this.sidekickId) return null;
    const relationship = await this.host.readRelationship(request.workspaceId, request.actor.userId);
    if (relationship?.status !== "active") return null;
    if (!await this.sourceRequestVisible(row, stored, { ...request.actor, actorRole: relationship.role })) return null;
    return this.sourceRequestView(row, stored, request.actor.userId, (people ?? await this.sourcePeople([stored.userId]))(stored.userId));
  }

  /**
   * The saver's own sources for the rules this save adds, inside the save's
   * transaction. An event type they already let in from that connection is
   * left exactly as it is, its condition and its request with it: saving a
   * definition never narrows, clears or widens what a person agreed to.
   */
  private putOwnSources(workspaceId: string, userId: string, incarnation: string, evaluators: readonly unknown[],
    previous: readonly unknown[], now: number): void {
    const key = (evaluator: z.infer<typeof ExternalEventEvaluatorV1Schema>) => `${evaluator.source.connectionId}\n${evaluator.source.eventType}`;
    // Only a rule this save adds is this saver's act. A save that changes
    // something else (the instructions, a schedule) lends nothing of theirs.
    const before = new Set(z.array(ExternalEventEvaluatorV1Schema).parse(previous).map(key));
    const added = new Map(z.array(ExternalEventEvaluatorV1Schema).parse(evaluators)
      .filter((evaluator) => !before.has(key(evaluator))).map((evaluator) => [key(evaluator), evaluator.source]));
    for (const { connectionId, eventType } of added.values()) {
      const connection = first(this.sql.exec<{ connector_type: string; scope: string; owner_user_id: string | null }>(
        `SELECT connector_type, scope, owner_user_id FROM connector_connections WHERE id = ? AND workspace_id = ?`,
        connectionId, workspaceId,
      ));
      if (!connection || (connection.scope === "personal" && connection.owner_user_id !== userId)) continue;
      if (this.sources().read(this.sidekickId, userId, connectionId, eventType)) continue;
      this.sources().put({
        sidekickId: this.sidekickId, userId, connectionId, connectorType: connection.connector_type, eventType,
        condition: null, membershipIncarnation: incarnation, requestId: null,
      }, now);
    }
  }

  /**
   * A rule on another person's own connection needs that person's answer.
   *
   * A manager may configure a rule on a colleague's connection only for an
   * event type that colleague approved a request for. A source the
   * colleague's own saved rule made, or the migration made from one, stands
   * for that one rule: it keeps a rule that is unchanged from the revision
   * before, and lets no new or widened rule onto their account. Without this
   * a rule about one thread could be replaced by a rule about all their mail
   * with no act of theirs. Runs in the save's transaction.
   */
  private assertRulesHaveTheirOwners(workspaceId: string, saverUserId: string, evaluators: readonly unknown[],
    previous: readonly unknown[]): void {
    const same = (evaluator: z.infer<typeof ExternalEventEvaluatorV1Schema>) =>
      JSON.stringify([evaluator.source.connectionId, evaluator.source.eventType, evaluator.source.resourceId ?? null]);
    const unchanged = new Set(z.array(ExternalEventEvaluatorV1Schema).parse(previous).map(same));
    for (const evaluator of z.array(ExternalEventEvaluatorV1Schema).parse(evaluators)) {
      if (unchanged.has(same(evaluator))) continue;
      const connection = first(this.sql.exec<{ scope: string; owner_user_id: string | null }>(
        `SELECT scope, owner_user_id FROM connector_connections WHERE id = ? AND workspace_id = ?`,
        evaluator.source.connectionId, workspaceId,
      ));
      if (!connection || connection.scope !== "personal" || connection.owner_user_id === saverUserId) continue;
      const approved = connection.owner_user_id === null ? null
        : this.sources().read(this.sidekickId, connection.owner_user_id, evaluator.source.connectionId, evaluator.source.eventType);
      if (!approved || approved.requestId === null) throw sidekickSourceError("sidekick_source_owner_must_approve");
    }
  }

  /**
   * The connections a person's source for these events covers: their own,
   * and the Organization's, where a source lets in the events limited to an
   * audience they are in. Each with the asked event types it announces, so a
   * Gmail request never lands on the same person's Drive connection, which is
   * the same connector type and carries none of the mail. What approving a
   * request lets in.
   */
  private sourceConnections(workspaceId: string, userId: string, connectorType: string, eventTypes: readonly string[]):
    { id: string; status: string; eventTypes: string[] }[] {
    const adapter = this.sourceAdapter(connectorType);
    // A connector this deployment no longer serves carries nothing; the request stays readable.
    if (!adapter) return [];
    return this.sql.exec<{ id: string; status: string; scope: string; granted_scopes_json: string; config_json: string | null }>(
      `SELECT id, status, scope, granted_scopes_json, config_json FROM connector_connections
        WHERE workspace_id = ?1 AND connector_type = ?3 AND status <> 'disabled'
          AND ((scope = 'personal' AND owner_user_id = ?2) OR scope = 'workspace')
        ORDER BY id`, workspaceId, userId, connectorType,
    ).toArray().flatMap((connection) => {
      const announced = new Set(connectorActivityTriggerDescriptors(adapter, connection.config_json,
        storedConnectionScope(connection.scope), grantedScopes(connection.granted_scopes_json))
        .map((descriptor) => descriptor.eventType));
      const carried = eventTypes.filter((eventType) => announced.has(eventType));
      return carried.length > 0 ? [{ id: connection.id, status: connection.status, eventTypes: carried }] : [];
    });
  }

  /** The connector's adapter, or null where this deployment does not serve it (the registry throws). */
  private sourceAdapter(connectorType: string): ReturnType<ReturnType<typeof connectorRegistryForEnv>["get"]> | null {
    const registry = connectorRegistryForEnv(this.env);
    return registry.list().some((manifest) => manifest.type === connectorType) ? registry.get(connectorType) : null;
  }

  /**
   * Which connection carries a request's events, and the card that makes it.
   * A connector whose events arrive only on its Organization connection is
   * made by an administrator in Settings, so no person's card can answer it.
   */
  private sourceConnect(connectorType: string, eventTypes: readonly string[]): SidekickSourceRequestView["connect"] {
    const adapter = this.sourceAdapter(connectorType);
    if (!adapter) return { scope: "personal", card: null };
    if (!connectorActivitySupportsScope(adapter, "personal")) return { scope: "workspace", card: null };
    return { scope: "personal", card: sourceConnectionCardId(connectorType, eventTypes) };
  }

  /**
   * Whether the person asked can let every asked event in now (`sourceCoverage`).
   */
  private sourceConnectionState(workspaceId: string, userId: string, connectorType: string, eventTypes: readonly string[]):
    SidekickSourceConnectionState {
    return sourceCoverage(this.sourceConnections(workspaceId, userId, connectorType, eventTypes), eventTypes);
  }

  /** The event types a connector's connections in this Organization announce, a webhook's configured ones among them. */
  private announcedEventTypes(workspaceId: string, connectorType: string): Set<string> {
    const adapter = connectorRegistryForEnv(this.env).get(connectorType);
    const announced = new Set(adapter.manifest.activityTriggers.map((trigger) => trigger.eventType));
    for (const connection of this.sql.exec<{ scope: string; granted_scopes_json: string; config_json: string | null }>(
      `SELECT scope, granted_scopes_json, config_json FROM connector_connections
        WHERE workspace_id = ? AND connector_type = ? AND status <> 'disabled'`, workspaceId, connectorType,
    )) {
      for (const descriptor of connectorActivityTriggerDescriptors(adapter, connection.config_json,
        storedConnectionScope(connection.scope), JSON.parse(connection.granted_scopes_json) as string[])) {
        announced.add(descriptor.eventType);
      }
    }
    return announced;
  }

  /** Let the person read the Sidekick their events now start. Not required for the source to keep letting them in. */
  private addSourceViewer(row: HostedSidekickRow, userId: string, actorRole: "owner" | "admin" | "member" | null, now: number): void {
    if (sidekickReaderAllows(row, { userId, actorRole }, this.sql)) return;
    this.sql.exec(`INSERT OR IGNORE INTO sidekick_audience (sidekick_id, user_id, added_at) VALUES (?, ?, ?)`, this.sidekickId, userId, now);
  }

  /**
   * A manager asks people to let events from one of their connectors start
   * this Sidekick, with an optional condition each person's events must meet.
   *
   * Everyone asked decides for themselves, the asker included: an agent
   * writes the ask and its filter, and nothing it does stands in for the
   * person's answer, their own account's no less than a colleague's. The
   * asker is told nothing about their own request: its card is in the
   * conversation they asked from, and it is listed under Wakes on. Asking
   * again for the same thing answers with the request already waiting.
   */
  async requestSources(input: z.input<typeof SidekickSourceAskRequestSchema>): Promise<SidekickSourceRequestResult> {
    const request = parseRpcInput(SidekickSourceAskRequestSchema, input, "sidekick_source_ask");
    const initial = this.assertSidekick(request.workspaceId, request.automationId);
    if (initial.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    // Who manages is the stored relationship's answer, whoever calls: the
    // route knows the role and an agent's tool does not, and both ask here.
    const asker = await this.host.readRelationship(request.workspaceId, request.actor.userId);
    const actor = { ...request.actor, actorRole: asker?.status === "active" && asker.accessClass === "member" ? asker.role ?? "member" : null };
    if (asker?.status !== "active" || !await this.managerAllows(initial, actor)) {
      throw sidekickSourceError("sidekick_source_request_requires_manager");
    }
    // A retried call answers with what it already asked, whatever has been
    // answered and whoever has left since: asking again is a new operation's to do.
    const replayed = request.ask.operationId ? this.sources().requestsForOperation(this.sidekickId, request.ask.operationId) : [];
    if (replayed.length > 0) {
      const people = await this.sourcePeople(replayed.map((entry) => entry.userId));
      return SidekickSourceRequestResultSchema.parse({
        sidekickId: this.sidekickId,
        requests: replayed.map((entry) => this.sourceRequestView(initial, entry, request.actor.userId, people(entry.userId))),
      });
    }
    const registry = connectorRegistryForEnv(this.env);
    if (!registry.list().some((candidate) => candidate.type === request.ask.connectorType)) {
      throw new ApiError(422, "sidekick_source_connector_unknown", "No connector has that type");
    }
    const declared = this.announcedEventTypes(request.workspaceId, request.ask.connectorType);
    const unknown = request.ask.eventTypes.find((eventType) => !declared.has(eventType));
    if (unknown) throw new ApiError(422, "sidekick_source_event_unknown", `That connector has no event named ${unknown}`);
    const userIds = [...new Set(request.ask.userIds)];
    const relationships = await Promise.all(userIds.map((userId) => this.host.readRelationship(request.workspaceId, userId)));
    if (relationships.some((relationship) => relationship?.status !== "active")) throw sidekickSourceError("sidekick_source_person_unavailable");
    const condition = request.ask.condition ?? null;
    const eventTypes = [...new Set(request.ask.eventTypes)].sort();
    const now = Date.now();
    // Each request's id and its notice are made before the transaction: a notice is hashed, which yields.
    const requestIds = userIds.map((_, index) => uuidV7(now + index));
    // The place is where the request's card is drawn for everybody who can open it, so it is one
    // the asker can open. A person asked from a Canvas closed to them is led to Activity, not to it.
    const placeCanvasId = request.ask.place?.parentKind === "canvas" ? request.ask.place.parentId : null;
    if (placeCanvasId !== null && !this.canvasOpenTo(request.workspaceId, placeCanvasId, actor)) {
      throw new ApiError(403, "sidekick_source_place_denied", "You cannot open the Canvas this was asked in");
    }
    const placeCanvasIds = new Map(placeCanvasId === null ? [] : userIds.flatMap((userId, index) => {
      const asked = relationships[index]!;
      return this.canvasOpenTo(request.workspaceId, placeCanvasId, { userId,
        actorRole: asked.accessClass === "member" ? asked.role ?? "member" : null }) ? [[requestIds[index]!, placeCanvasId] as const] : [];
    }));
    const askNotices = await prepareSourceRequestNotices(this.env, { sidekickId: this.sidekickId, sidekickName: initial.title || "Sidekick",
      connectorType: request.ask.connectorType, eventTypes, condition, requesterName: request.actorName, requestIds, placeCanvasIds });
    const asked = this.storage.transactionSync(() => {
      const row = this.assertSidekick(request.workspaceId, request.automationId);
      if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
      const notices: RecordedSourceNotice[] = [];
      // Two calls of one operation racing here: the second answers as the first did.
      const already = request.ask.operationId ? this.sources().requestsForOperation(this.sidekickId, request.ask.operationId) : [];
      if (already.length > 0) return { row, requests: already, notices };
      const requests: SidekickSourceRequest[] = [];
      for (const [index, userId] of userIds.entries()) {
        const waiting = this.sources().requestsForSidekick(this.sidekickId).find((entry) => entry.state === "pending"
          && entry.userId === userId && entry.connectorType === request.ask.connectorType
          && entry.condition === condition && JSON.stringify(entry.eventTypes) === JSON.stringify(eventTypes));
        if (waiting) {
          requests.push(waiting);
          continue;
        }
        const own = userId === request.actor.userId;
        // A person with no such account yet is asked all the same, the asker included:
        // the request's card connects it before Approve, so connecting is part of answering.
        const { request: created, replaced } = this.sources().ask({
          requestId: requestIds[index]!, sidekickId: this.sidekickId, userId, connectorType: request.ask.connectorType,
          eventTypes, condition, requestedByUserId: request.actor.userId, requestedByName: request.actorName,
          place: request.ask.place ?? null,
        }, now);
        // A newer ask replaced it: a cancel settles the asked person's row and tells nobody.
        if (replaced) recordSourceRequestSettled(this.host, { workspaceId: row.workspace_id, generation: row.authority_generation,
          request: replaced, answer: null, now });
        if (!own) {
          notices.push(...recordSourceRequestAsked(this.host, { workspaceId: row.workspace_id, generation: row.authority_generation,
            request: created, notice: askNotices.get(created.requestId)!, now }));
        }
        requests.push(created);
      }
      // The whole answer, a waiting request this call found among it.
      if (request.ask.operationId) this.sources().recordOperation(this.sidekickId, request.ask.operationId, requests.map((entry) => entry.requestId));
      this.touchDirectory(now);
      return { row, requests, notices };
    });
    await enqueueSourceNotices(this.host, asked.row.workspace_id, asked.notices);
    const person = await this.sourcePeople(asked.requests.map((entry) => entry.userId));
    return SidekickSourceRequestResultSchema.parse({
      sidekickId: this.sidekickId,
      requests: asked.requests.map((entry) => this.sourceRequestView(asked.row, entry, request.actor.userId, person(entry.userId))),
    });
  }

  /**
   * The person asked answers, and only they can. Approving lets events in from
   * every connection of that connector they own now, under the condition that
   * was asked, and adds them to the Sidekick's readers. An answer already
   * given reads back as it stands, so a link opened twice says the same thing.
   */
  async decideSourceRequest(input: z.input<typeof SidekickSourceDecisionRequestSchema>): Promise<SidekickSourceRequestView> {
    const request = parseRpcInput(SidekickSourceDecisionRequestSchema, input, "sidekick_source_decide");
    const initial = this.row();
    const stored = this.sources().readRequest(request.requestId);
    if (!initial || initial.workspace_id !== request.workspaceId || request.automationId !== this.sidekickId
      || !stored || stored.sidekickId !== this.sidekickId) throw sidekickSourceError("sidekick_source_request_not_found");
    if (stored.userId !== request.userId) throw sidekickSourceError("sidekick_source_request_not_yours");
    const relationship = await this.host.readRelationship(request.workspaceId, request.userId);
    const person = await this.sourcePeople([stored.userId]);
    const state = request.decision === "approve" ? "approved" as const : "declined" as const;
    const now = Date.now();
    // What whoever asked is told, made before the transaction: a notice is hashed, which yields.
    const personName = person(stored.userId).displayName;
    const answer = { personName, notice: await prepareSourceAnswerNotice(this.env, { request: stored,
      sidekickName: initial.title || "Sidekick", state, personName }) };
    const settled = this.storage.transactionSync(() => {
      const row = this.row();
      const current = this.sources().readRequest(request.requestId);
      if (!row || !current) throw sidekickSourceError("sidekick_source_request_not_found");
      if (current.state === state) return { row, request: current, notices: [] };
      if (current.state !== "pending") throw sidekickSourceError("sidekick_source_request_settled");
      if (state === "approved") {
        if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
        if (relationship?.status !== "active") throw sidekickSourceError("sidekick_source_membership_unavailable");
        const connections = this.sourceConnections(row.workspace_id, current.userId, current.connectorType, current.eventTypes);
        // An approval some asked event could not arrive through is refused, so it is noticed now
        // rather than read later as a Sidekick missing half of what it asked for. A lapsed connection
        // beside a working one still gets its rows: they let events in again once it is reconnected.
        const coverage = sourceCoverage(connections, current.eventTypes);
        if (coverage === "not_connected") throw sidekickSourceError("sidekick_source_connection_missing");
        if (coverage === "reconnect_required") throw sidekickSourceError("sidekick_source_connection_reconnect");
        for (const connection of connections) {
          for (const eventType of connection.eventTypes) {
            this.sources().put({ sidekickId: this.sidekickId, userId: current.userId, connectionId: connection.id,
              connectorType: current.connectorType, eventType, condition: current.condition,
              membershipIncarnation: relationship.incarnation, requestId: current.requestId }, now);
          }
        }
        this.addSourceViewer(row, current.userId, relationship.role, now);
        this.scheduleSourceReconciliation();
      }
      const decided = this.sources().settle(current.requestId, state, now);
      if (!decided) throw sidekickSourceError("sidekick_source_request_settled");
      const notices = recordSourceRequestSettled(this.host, { workspaceId: row.workspace_id, generation: row.authority_generation,
        request: decided, answer, now });
      this.touchDirectory(now);
      return { row, request: decided, notices };
    });
    await enqueueSourceNotices(this.host, settled.row.workspace_id, settled.notices);
    return this.sourceRequestView(settled.row, settled.request, request.userId, person(settled.request.userId));
  }

  /**
   * A person takes back what they let in from one connection. Asked of nobody
   * and open to them whatever they can still read: a source is theirs to end.
   */
  withdrawSource(input: z.input<typeof SidekickSourceWithdrawRequestSchema>): { withdrawn: boolean } {
    const request = parseRpcInput(SidekickSourceWithdrawRequestSchema, input, "sidekick_source_withdraw");
    if (request.automationId !== this.sidekickId) throw new Error("sidekick_identity_mismatch");
    return this.storage.transactionSync(() => {
      const withdrawn = this.sources().remove(this.sidekickId, request.userId, request.connectionId);
      if (withdrawn && this.row()) {
        this.scheduleSourceReconciliation();
        this.touchDirectory(Date.now());
      }
      return { withdrawn };
    });
  }

  /**
   * Record what the conversation drafted, and apply it when it says it is ready.
   * The manager check comes first, so a person who may not change the Sidekick
   * cannot leave a revision behind either.
   */
  async saveDefinition(input: AutomationSubmitDefinitionRequest & { actor: AutomationActor }): Promise<{ definitionRevision: number; ready: boolean }> {
    const { actor, ...definitionInput } = input;
    const request = parseRpcInput(AutomationSubmitDefinitionRequestSchema, definitionInput, "save_definition");
    await this.assertManager(this.assertSidekick(request.workspaceId, request.automationId), actor);
    const submitted = await this.submitDefinition(request);
    if (submitted.ready) await this.apply({ workspaceId: request.workspaceId, automationId: request.automationId, actor });
    if (request.origin === "sidekick_review") {
      logInfo(this.env, "sidekick_review_revised", {
        ...this.logFields(), definition_revision: submitted.definitionRevision, ready: submitted.ready,
        review_id: this.latestDeliveredReviewId(),
      });
    }
    return submitted;
  }

  /** The review the wizard is answering: the one most recently delivered to it. */
  private latestDeliveredReviewId(): string | null {
    return first(this.sql.exec<{ review_id: string }>(
      `SELECT review_id FROM sidekick_reviews WHERE sidekick_id = ? AND delivered_at IS NOT NULL
        ORDER BY delivered_at DESC, review_id DESC LIMIT 1`,
      this.sidekickId,
    ))?.review_id ?? null;
  }

  /**
   * Record what the conversation drafted: a new immutable revision. The title
   * and description follow the latest draft so the sidebar row names it; scope
   * follows the draft only while the Sidekick is still a draft and only between
   * the two scopes a sidebar Sidekick may take.
   */
  async submitDefinition(input: AutomationSubmitDefinitionRequest): Promise<{ definitionRevision: number; ready: boolean }> {
    const request = parseRpcInput(AutomationSubmitDefinitionRequestSchema, input, "submit_definition");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    const definitionJson = JSON.stringify(request.draft);
    const definitionHash = await sha256(definitionJson);
    const now = Date.now();
    const revision = this.storage.transactionSync(() => {
      const latest = this.assertSidekick(request.workspaceId, request.automationId);
      if (latest.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
      // A colour outside the ring, or an icon the catalog no longer offers, is
      // one nobody can pick any more, so it may only be the one this Sidekick
      // already wears, kept through an edit.
      const worn = latest.appearance_json
        ? WorkstreamAppearanceSchema.parse(JSON.parse(latest.appearance_json))
        : null;
      if (request.appearance && !(PROJECT_COLOR_RING as readonly string[]).includes(request.appearance.color)
        && worn?.color !== request.appearance.color) {
        throw new ApiError(400, "sidekick_color_not_offered",
          `color ${request.appearance.color} is kept only when it is the Sidekick's current color; choose one of ${PROJECT_COLOR_RING.join(", ")}`);
      }
      if (request.appearance && !(WORKSTREAM_ICON_KEYS as readonly string[]).includes(request.appearance.icon)
        && worn?.icon !== request.appearance.icon) {
        throw new ApiError(400, "sidekick_icon_not_offered",
          `icon ${request.appearance.icon} is kept only when it is the Sidekick's current icon; choose one from the icon catalog`);
      }
      const definitionRevision = latest.current_definition_revision + 1;
      this.sql.exec(
        `INSERT INTO sidekick_revisions
           (sidekick_id, definition_revision, definition_json, definition_hash, evaluator_rules_json, ready,
            submitted_by_run_id, review_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        this.sidekickId,
        definitionRevision,
        definitionJson,
        definitionHash,
        request.evaluatorRules ? JSON.stringify(request.evaluatorRules) : null,
        request.draft.ready ? 1 : 0,
        request.submittedByRunId,
        // Which review this revision answers, so what reviews changed is one query.
        request.origin === "sidekick_review" ? this.latestDeliveredReviewId() : null,
        now,
      );
      const scope = latest.lifecycle === "draft" ? request.draft.suggestedScope : latest.scope;
      // A submitted appearance is a new choice only when it differs from the
      // last one the chat knew of: its own previous submission, or what the
      // Sidekick wore when it first submitted. A repeat of that is the chat
      // copying its own earlier call, and writing it would undo whatever a
      // person picked since.
      const submittedAppearance = request.appearance ? JSON.stringify(request.appearance) : null;
      const knownAppearance = latest.chat_appearance_json ?? latest.appearance_json;
      const appearance = submittedAppearance !== null
        && (latest.appearance_json === null || submittedAppearance !== knownAppearance)
        ? submittedAppearance
        : latest.appearance_json;
      this.sql.exec(
        `UPDATE automation_directory
            SET current_definition_revision = ?, title = ?, description = ?, scope = ?,
                appearance_json = ?, chat_appearance_json = COALESCE(?, chat_appearance_json), updated_at = ?
          WHERE automation_id = ?`,
        definitionRevision,
        request.draft.name,
        request.draft.description,
        scope,
        appearance,
        submittedAppearance,
        now,
        this.sidekickId,
      );
      // A draft's suggested scope that moves the audience is a new choice of
      // it, so a `people` list does not outlive it.
      if (scope !== latest.scope) this.sql.exec(`DELETE FROM sidekick_audience WHERE sidekick_id = ?`, this.sidekickId);
      this.touchDirectory(now);
      return definitionRevision;
    });
    return { definitionRevision: revision, ready: request.draft.ready };
  }

  /**
   * Make the current ready revision the one that runs.
   *
   * Everything read from outside (connections, the person's timezone, the
   * email route) happens first; then one transaction writes the accepted
   * revision, replaces the schedules and their alarm entries, and replaces the
   * connector registrations. A registration that cannot be written fails the
   * whole change, so a Sidekick is never active with its registrations
   * missing. Declared memory tables and their metadata commit in that same
   * transaction; a conflict preserves the previously accepted revision.
   *
   * A paused Sidekick keeps its pause: only `resume` lifts it. An archived
   * Sidekick refuses edits and cannot be activated again.
   */
  async apply(input: AutomationActorRequest): Promise<AutomationDetail> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "apply");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    await this.assertManager(row, request.actor);
    const revision = this.revision(row.current_definition_revision);
    if (!revision || revision.ready !== 1) {
      throw new ApiError(422, "sidekick_definition_not_ready", "The Sidekick's definition is not ready to apply");
    }
    const definition = AutomationDraftSchema.parse(JSON.parse(revision.definition_json));
    if (definition.failureNotificationConversationId) {
      const destination = await this.host.resolveConversationToolTarget({
        workspaceId: asWorkspaceId(row.workspace_id), userId: asUserId(row.run_as_user_id),
        scope: { kind: "sidekick", automationId: row.automation_id },
        reference: definition.failureNotificationConversationId,
      });
      if (!destination.ok || destination.conversation.conversationId !== definition.failureNotificationConversationId) {
        throw new ApiError(422, "sidekick_failure_notification_destination_unavailable",
          "failureNotificationConversationId must name an accessible conversation in this Sidekick's scope. Attach the intended Canvas before saving this Sidekick.");
      }
    }
    if (row.lifecycle === "active" && row.accepted_definition_revision === revision.definition_revision) {
      return this.detail();
    }
    const prepared = definition.triggers.length === 0
      ? { selections: { defaultPluginIds: [], activitySourcePluginIds: {} }, connectorBindings: {}, evaluators: [], schedules: [] }
      : await this.prepareApplication(row, revision, definition, request.actor.userId);
    const memory = await this.prepareMemoryTables(row, revision.definition_revision, definition);
    // Saving a trigger on one's own connection is one's own act: it lets that
    // connection's events in. On an Organization connection it lets in the
    // events limited to an audience the saver is in. Nobody else's is touched.
    const saver = prepared.evaluators.length === 0 ? null : await this.host.readRelationship(row.workspace_id, request.actor.userId);
    const now = Date.now();
    this.storage.transactionSync(() => {
      const current = this.row();
      if (!current || current.current_definition_revision !== revision.definition_revision
        || current.lifecycle !== row.lifecycle || current.run_as_user_id !== row.run_as_user_id
        || current.scope !== row.scope
        || current.accepted_definition_revision !== row.accepted_definition_revision) {
        throw new ApiError(409, "sidekick_revision_changed", "The Sidekick changed while saving; retry the latest revision");
      }
      assertArtifactSidekickBindings(this.sql, this.sidekickId, definition.triggers);
      this.commitMemoryTables(row, memory, now);
      this.host.alarms.cancelByKeyPrefix([SIDEKICK_MEMORY_TABLES_ALARM_KIND], `${this.sidekickId}:`);
      const paused = current.lifecycle === "paused";
      this.replaceSchedules(revision.definition_revision, prepared.schedules, paused, now);
      // Runs under the previous revision are stale review evidence: the count
      // starts over, a review armed on them is dropped, and one already
      // requested but not yet delivered is retired, so the Queue cannot wake
      // the wizard to fix what the person just fixed.
      this.host.alarms.cancel(SIDEKICK_REVIEW_ALARM_KIND, this.reviewAlarmKey());
      this.sql.exec(`DELETE FROM sidekick_reviews WHERE sidekick_id = ? AND delivered_at IS NULL`, this.sidekickId);
      this.sql.exec(
        `UPDATE automation_directory
            SET lifecycle = CASE WHEN lifecycle = 'paused' THEN 'paused' ELSE 'active' END,
                accepted_definition_revision = ?, connector_bindings_json = ?, default_plugin_ids_json = ?,
                activity_source_plugin_ids_json = ?, evaluator_projection_json = ?,
                loadable = ?, updated_at = ?, runs_since_review = 0
          WHERE automation_id = ?`,
        revision.definition_revision,
        JSON.stringify(prepared.connectorBindings),
        JSON.stringify(prepared.selections.defaultPluginIds),
        JSON.stringify(prepared.selections.activitySourcePluginIds),
        JSON.stringify(prepared.evaluators),
        sidekickLoadable(definition) ? 1 : 0,
        now,
        this.sidekickId,
      );
      const previousEvaluators = JSON.parse(current.evaluator_projection_json) as unknown[];
      this.assertRulesHaveTheirOwners(row.workspace_id, request.actor.userId, prepared.evaluators, previousEvaluators);
      if (saver?.status === "active") {
        this.putOwnSources(row.workspace_id, request.actor.userId, saver.incarnation, prepared.evaluators, previousEvaluators, now);
      }
      const effectiveAfter = this.writeRegistrations(paused ? [] : prepared.evaluators);
      if (!paused) this.scheduleSourceReconciliation();
      this.touchDirectory(now, effectiveAfter);
    });
    await this.host.afterRegistrations(this.sidekickId, revision.definition_revision, prepared.evaluators);
    return this.detail();
  }

  /** Explicit reconciliation when the loading policy changes. */
  async reconcileLoadable(input: AutomationActorRequest): Promise<{ loadable: boolean }> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "reconcile_loadable");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    const revision = row.accepted_definition_revision === null ? null : this.revision(row.accepted_definition_revision);
    const definition = revision ? AutomationDraftSchema.parse(JSON.parse(revision.definition_json)) : null;
    const loadable = definition !== null && sidekickLoadable(definition);
    this.storage.transactionSync(() => {
      this.sql.exec(`UPDATE automation_directory SET loadable = ? WHERE automation_id = ?`, loadable ? 1 : 0, this.sidekickId);
      this.touchDirectory(Date.now());
    });
    return { loadable };
  }

  /**
   * Choose the Sidekick's icon or colour. The patch merges over what is stored,
   * so a colour choice cannot undo somebody's icon, and the row every client
   * reads changes in the same write.
   */
  async setAppearance(input: AutomationSetAppearanceRequest): Promise<AutomationDetail> {
    const request = parseRpcInput(AutomationSetAppearanceRequestSchema, input, "set_appearance");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    const patch = WorkstreamAppearancePatchSchema.parse(request.appearance);
    const current = row.appearance_json
      ? WorkstreamAppearanceSchema.parse(JSON.parse(row.appearance_json))
      : { icon: null, color: null };
    const appearance = WorkstreamAppearanceSchema.parse({ ...current, ...patch });
    const now = Date.now();
    this.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE automation_directory SET appearance_json = ?, updated_at = ? WHERE automation_id = ?`,
        JSON.stringify(appearance), now, this.sidekickId,
      );
      this.touchDirectory(now);
    });
    return this.detail();
  }

  /**
   * Choose who the Sidekick is shared with, and return the Sidekick that
   * results. `people` is stored as scope `personal` with its list in
   * `sidekick_audience`, so the released scope CHECK and every reader of
   * `scope` are unchanged; the other two clear the list. Everyone named must
   * be an active member or guest of the Organization.
   */
  async setAudience(input: AutomationSetAudienceRequest): Promise<AutomationDetail> {
    const request = parseRpcInput(AutomationSetAudienceRequestSchema, input, "set_audience");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    const userIds = [...new Set(request.update.userIds)].filter((userId) => userId !== row.author_user_id);
    // A list naming nobody but the author would store as personal and read
    // back as `personal`, not the `people` that was asked for.
    if (request.update.audience === "people" && userIds.length === 0) {
      throw new ApiError(422, "sidekick_audience_people_empty", "Name someone other than the author to share a Sidekick with");
    }
    await assertAudienceInOrganization((workspaceId, userId) => this.host.readRelationship(workspaceId, userId), row.workspace_id,
      userIds, () => new ApiError(422, "sidekick_audience_not_member", "Everyone a Sidekick is shared with must be in the Organization"));
    const now = Date.now();
    this.storage.transactionSync(() => {
      this.sql.exec(`DELETE FROM sidekick_audience WHERE sidekick_id = ?`, this.sidekickId);
      for (const userId of request.update.audience === "people" ? userIds : []) {
        this.sql.exec(`INSERT INTO sidekick_audience (sidekick_id, user_id, added_at) VALUES (?, ?, ?)`,
          this.sidekickId, userId, now);
      }
      this.sql.exec(
        `UPDATE automation_directory SET scope = ?, updated_at = ? WHERE automation_id = ?`,
        request.update.audience === "workspace" ? "workspace" : "personal", now, this.sidekickId,
      );
      this.touchDirectory(now);
    });
    return this.detail();
  }

  async pause(input: AutomationActorRequest): Promise<void> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "pause");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    const changed = this.storage.transactionSync(() => {
      const current = this.assertSidekick(request.workspaceId, request.automationId);
      if (current.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
      if (current.lifecycle === "paused") return false;
      if (current.lifecycle !== "active") throw new ApiError(409, "sidekick_not_active", "Only an active Sidekick can be paused");
      this.pauseByPerson(Date.now());
      return true;
    });
    if (changed) await this.host.afterRegistrations(this.sidekickId, null, []);
  }

  async resume(input: AutomationActorRequest): Promise<void> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "resume");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    const resumed = this.storage.transactionSync(() => {
      const current = this.assertSidekick(request.workspaceId, request.automationId);
      if (current.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
      if (current.lifecycle === "active") return null;
      if (current.lifecycle !== "paused") throw new ApiError(409, "sidekick_not_paused", "Only a paused Sidekick can be resumed");
      return { revision: current.accepted_definition_revision, evaluators: this.resumeFromPause(Date.now()) };
    });
    if (resumed) await this.host.afterRegistrations(this.sidekickId, resumed.revision, resumed.evaluators);
  }

  async remove(input: AutomationActorRequest): Promise<void> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "remove");
    // The one call that reads a never-imported row: archiving is how an
    // operator clears it, and every step below is keyed on the Sidekick's id.
    const row = this.assertIdentity(this.storedRow(), request.workspaceId, request.automationId);
    await this.assertManager(row, request.actor);
    if (row.lifecycle === "deleted") return;
    this.storage.transactionSync(() => this.archive(Date.now()));
    await this.host.afterRegistrations(this.sidekickId, null, []);
  }

  /** An app starts an ordinary unattended run under the Sidekick's existing execution policy. */
  async invokeArtifact(request: SidekickInvocationRequest): Promise<{ runId: string; reused: boolean }> {
    this.assertSidekick(request.workspaceId, request.automationId);
    const coordinator = await this.coordinator();
    return this.storage.transactionSync(() => {
      const row = this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId);
      if (row.lifecycle !== "active") throw new ApiError(409, "sidekick_not_active", "Only an active Sidekick can run");
      if (artifactSidekickBinding(this.sql, request.artifactId, request.bindingName) !== this.sidekickId) {
        throw new ApiError(403, "sidekick_invocation_unbound", "This Sidekick is not bound to this app and name");
      }
      const target = assertArtifactSidekickTarget(this.sql, this.sidekickId, request.artifactId);
      const { artifactId, artifactVersion, bindingName, operationId } = request;
      const fileIds = [...new Set(request.files ?? [])];
      const files = artifactUploadsForSend(this.sql, { workspaceId: request.workspaceId, artifactId, resourceIds: fileIds });
      if (!files) throw new ApiError(404, "sidekick_invocation_file_not_found", "files must name uploads this app owns");
      const opening = {
        textContent: renderAppTaskOpening({ artifactId, resourceId: target.resource_id, operationId, input: request.input, files }),
        structuredContent: { kind: "artifact_invocation", artifactId, artifactVersion, bindingName, operationId,
          resourceId: target.resource_id, input: request.input, ...(files.length > 0 ? { files } : {}) },
      };
      // Provisioning appends both serialized fields through the transcript's
      // existing message contract. Refuse before committing an unstartable run.
      if (opening.textContent.length > MESSAGE_MAX_CHARACTERS
        || JSON.stringify(opening.structuredContent).length > MESSAGE_MAX_CHARACTERS) {
        throw new ApiError(413, "sidekick_invocation_input_too_large", "invocation.input exceeds the transcript message limit");
      }
      const admitted = this.admitOccurrence(row.accepted_definition_revision,
        `invocation:${artifactId}:${operationId}`,
        { kind: "invocation", artifactId, artifactVersion, bindingName, operationId }, opening, coordinator);
      // A repeated operation id returns the first call's run, whose opening
      // already names the files it was sent; this call's are not attached.
      if (files.length > 0 && !admitted.reused) recordArtifactUploadSends(this.sql, { workspaceId: request.workspaceId, artifactId,
        automationId: this.sidekickId, runId: admitted.runId, resourceIds: fileIds, now: Date.now() });
      return admitted;
    });
  }

  async runNow(input: AutomationRunNowRequest): Promise<{ runId: string; reused: boolean }> {
    const request = parseRpcInput(AutomationRunNowRequestSchema, input, "run_now");
    await this.assertManager(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
    const coordinator = await this.coordinator(request.actor.userId, null, false);
    // Read after the access check's await: a revision applied or a pause
    // made meanwhile is what the run must see.
    const row = this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId);
    if (row.lifecycle !== "active") throw new ApiError(409, "sidekick_not_active", "Only an active Sidekick can run");
    const definition = row.accepted_definition_json ? AutomationDraftSchema.parse(JSON.parse(row.accepted_definition_json)) : null;
    if (!definition || (definition.triggers.length === 0)) {
      throw new ApiError(409, "sidekick_not_runnable", "Use this Sidekick in a conversation");
    }
    const admitted = this.admitOccurrence(
      row.accepted_definition_revision,
      `manual:${request.idempotencyKey}`,
      { kind: "manual", requestedByUserId: asUserId(request.actor.userId) },
      null,
      coordinator,
    );
    return admitted;
  }

  /**
   * Who answers a person's input in the Sidekick's shared conversation
   * (substream `"0"`), once it is addressed to an agent.
   *
   * The conversation keeps the wizard and run separation the PRD's decision
   * log records, and a manager marks a wizard edit explicitly (its 2026-11-07
   * entry): input for the wizard (`intent: "edit_sidekick"`) is the wizard's
   * when its sender manages the Sidekick and refused otherwise; anything else
   * starts a run under the Sidekick's definition, from a manager as from
   * anyone, the path `runNow` takes, with the message as the run's opening,
   * and the run answers in its own child conversation. The conversation's
   * loop itself never acts on the Sidekick's definition.
   *
   * The run acts only as its sender: as a delegate when the sender is an
   * eligible one, and otherwise under the sender's own access, recorded as the
   * run's requester (`requester_user_id`), which its continuations keep and
   * its connector operations are limited to. A person must not read, through
   * the Sidekick, what they cannot read themselves, and borrowing another
   * delegate's access here would be exactly that. A guest on the Sidekick's
   * list runs under their own access as a member does.
   * Idempotent on the message's turn id, so a retried claim admits nothing
   * twice.
   */
  async admitConversationMessage(input: SidekickConversationMessageRequest): Promise<SidekickConversationMessageRoute> {
    const request = parseRpcInput(SidekickConversationMessageRequestSchema, input, "admit_conversation_message");
    const initial = this.assertSidekick(request.workspaceId, request.automationId);
    if (request.intent === "edit_sidekick") {
      return await this.managerAllows(initial, request.actor)
        ? { route: "wizard" }
        : { route: "refused", code: "sidekick_edit_requires_manager" };
    }
    if (initial.lifecycle !== "active") return { route: "refused", code: "sidekick_not_active" };
    const coordinator = await this.coordinator(request.actor.userId, [request.actor.userId], false);
    // Read after the awaits, as `runNow` does: a pause or a revision applied
    // meanwhile is what the run must see.
    const row = this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId);
    if (row.lifecycle !== "active") return { route: "refused", code: "sidekick_not_active" };
    const definition = row.accepted_definition_json ? AutomationDraftSchema.parse(JSON.parse(row.accepted_definition_json)) : null;
    if (!definition || (definition.triggers.length === 0)) {
      return { route: "refused", code: "sidekick_not_runnable" };
    }
    // Someone who is not a delegate, a guest among them, gets a run under
    // their own access: the run acts as them, and an operation that would
    // need an account they lack is refused by name.
    const requester = coordinator === null && await this.requesterActive(row.workspace_id, request.actor.userId)
      ? request.actor.userId : null;
    if (coordinator === null && requester === null) return { route: "refused", code: "run_no_eligible_delegate" };
    const admitted = this.admitOccurrence(
      row.accepted_definition_revision,
      `message:${request.messageId}`,
      { kind: "manual", requestedByUserId: asUserId(request.actor.userId) },
      conversationMessageOpening({
        messageId: request.messageId,
        authorUserId: request.actor.userId,
        authorName: request.authorName,
        text: request.text,
      }),
      coordinator ?? requester,
      requester,
    );
    return { route: "run", runId: admitted.runId, reused: admitted.reused };
  }

  /** Whether a run may act as this person under their own access: they are still in the Organization, as a member or a guest. */
  private async requesterActive(workspaceId: string, userId: string): Promise<boolean> {
    const relationship = await this.host.readRelationship(workspaceId, userId);
    return relationship?.status === "active";
  }

  /**
   * Who a run acts as now: its requester while they are still a member, for a
   * run a non-delegate started; otherwise an eligible delegate, preferring the
   * one it had. Null when nobody is left to act.
   *
   * A run an event that belongs to somebody started picks only among the
   * people it belongs to, as its admission did (`admitExternalEvent`): a
   * re-pick that widened to any delegate would act on Jane's mail with a
   * third person's mailbox.
   */
  private async runPrincipal(run: {
    coordinator_user_id: string | null; requester_user_id: string | null; trigger_json: string;
  }): Promise<string | null> {
    if (run.requester_user_id !== null) {
      const row = this.row();
      return row && await this.requesterActive(row.workspace_id, run.requester_user_id) ? run.requester_user_id : null;
    }
    const audience = this.runAudience(run.trigger_json);
    if (audience === "unknown") {
      // Its event has aged out, so whose it was can no longer be read: the run
      // keeps the person it had while they are eligible, and otherwise acts as
      // the Sidekick itself rather than as somebody it may not belong to.
      const kept = run.coordinator_user_id;
      return this.coordinator(kept, kept === null ? [] : [kept], false);
    }
    return audience === null ? this.coordinator(run.coordinator_user_id)
      : this.coordinator(run.coordinator_user_id, audience, false);
  }

  /**
   * Whose a run's starting event is, read the way `eventSource` reads it: the
   * people it is limited to, null for a run no event started or an event the
   * whole Organization can see, and `unknown` once the event's stored body is
   * past retention.
   */
  private runAudience(triggerJson: string): string[] | null | "unknown" {
    const trigger = storedRunTrigger(triggerJson);
    if (trigger.kind !== "external_event") return null;
    const stored = this.sql.exec<{
      connection_scope: string; connection_owner_user_id: string | null; target_user_ids_json: string; visibility_json: string;
    }>(`SELECT connection_scope,connection_owner_user_id,target_user_ids_json,visibility_json
          FROM workspace_connector_events WHERE event_id=?`, trigger.workspaceEventId).toArray()[0];
    return stored ? restrictedActivityUserIds(stored) : "unknown";
  }

  /**
   * Whether this person manages the Sidekick, for a caller that must refuse
   * before it writes anything: the shared conversation asks it before it
   * records an answer to a question the wizard asked, which only a manager
   * may give.
   */
  allowsManager(input: z.input<typeof AutomationActorRequestSchema>): Promise<boolean> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "allows_manager");
    return this.managerAllows(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
  }

  /**
   * What this delivery has to do before it may admit its event. Every check
   * `admitExternalEvent` applies lives here and is read by both.
   */
  private externalEventPlan(
    request: AutomationExternalEventAdmission,
    row: HostedSidekickRow & { accepted_definition_json: string | null },
  ): AutomationExternalEventPlan {
    if (row.lifecycle !== "active") return { kind: "refuse", outcomeCode: `sidekick_${row.lifecycle}` };
    const definition = row.accepted_definition_json ? AutomationDraftSchema.parse(JSON.parse(row.accepted_definition_json)) : null;
    const registration = this.sql.exec<{ evaluator_json: string; state: string; effective_after_event_sequence: number }>(
      "SELECT evaluator_json,state,effective_after_event_sequence FROM workspace_external_event_registrations WHERE registration_id=? AND automation_id=?",
      request.registrationId, this.sidekickId,
    ).toArray()[0];
    if (!registration || registration.state !== "active") return { kind: "refuse", outcomeCode: "sidekick_trigger_removed" };
    if (definition?.definitionVersion === 2) {
      const sources = z.array(z.object({ evaluatorId: z.string(), source: z.object({ eventType: z.string() }) })).parse(JSON.parse(row.evaluator_projection_json));
      const registered = ExternalEventEvaluatorV1Schema.parse(JSON.parse(registration.evaluator_json));
      const configuredId = registered.sourceEvaluatorId ?? registered.evaluatorId;
      if (!definition.triggers.some(isExternalEventTrigger) || !sources.some((entry) => entry.evaluatorId === configuredId && entry.source.eventType === request.event.eventType)) {
        return { kind: "refuse", outcomeCode: "sidekick_trigger_removed" };
      }
    }
    if (request.event.eventSequence <= registration.effective_after_event_sequence) {
      // Reactivation begins at a new source cutoff. An accepted occurrence
      // may replay its receipt, but a delayed envelope cannot start old work.
      const accepted = this.sql.exec(
        "SELECT 1 FROM sidekick_runs WHERE sidekick_id=? AND occurrence_key=?",
        this.sidekickId, externalEventOccurrenceKey(request.event),
      ).toArray().length > 0;
      if (!accepted) return { kind: "refuse", outcomeCode: "sidekick_event_before_activation_boundary" };
    }
    if (row.effective_after_event_sequence === null
      || request.event.eventSequence <= row.effective_after_event_sequence) {
      return { kind: "refuse", outcomeCode: "sidekick_event_before_activation_boundary" };
    }
    const semantic = semanticConditionsForEventType(definition, request.event.eventType);
    if (semantic.conditions.length > 0) {
      return { kind: "judge", conditions: semantic.conditions, connectorType: semantic.connectorType };
    }
    // A Sidekick that gates events and whose join found none of them is
    // refused, not admitted: admitting would run it ungated.
    return semantic.gated
      ? { kind: "refuse", outcomeCode: "sidekick_semantic_condition_unresolved" }
      : { kind: "admit" };
  }

  /**
   * Admit one matched external event, once.
   *
   * Two filters stand between an event and a run, and each belongs to
   * somebody different. The source's condition is the person's whose events
   * these are: it is their permission, and no edit to the Sidekick widens it.
   * The trigger's condition is the Sidekick's own interest. An event enters
   * only when both hold, and a filter that arrives without a verdict is
   * refused with what there is to judge.
   */
  async admitExternalEvent(input: AutomationExternalEventAdmission): Promise<{
    admitted: boolean;
    outcomeCode: string;
    judge?: { conditions: string[]; sourceConditions: string[]; connectorType: string | null };
  }> {
    const request = parseRpcInput(AutomationExternalEventAdmissionSchema, input, "admit_external_event");
    const initial = this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId);
    const initialPlan = this.externalEventPlan(request, initial);
    if (initialPlan.kind === "refuse") return { admitted: false, outcomeCode: initialPlan.outcomeCode };
    const source = await this.eventSource(request.event, request.registrationId);
    // Who the run acts as follows whose event it is. An event that belongs
    // to somebody (a person's mail, a private place) starts a run that acts
    // as one of them when they are a delegate, so a reply goes through their
    // mailbox, and as the Sidekick itself when none of them is: a person who
    // let their events in lent no account, and their mail is not acted on
    // with a third person's. An event the whole Organization can see is
    // anybody's, so any delegate serves it, and with none the Sidekick itself.
    const coordinator = source === null ? null
      : source.audience === null ? await this.coordinator() : await this.coordinator(null, source.audience, false);
    const row = this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId);
    const plan = this.externalEventPlan(request, row);
    if (plan.kind === "refuse") return { admitted: false, outcomeCode: plan.outcomeCode };
    if (source === null) {
      this.noteDelegationAttention("event_no_eligible_delegate");
      return { admitted: false, outcomeCode: "sidekick_source_not_permitted" };
    }
    const conditions = plan.kind === "judge" ? plan.conditions : [];
    const unjudged = (conditions.length > 0 && !request.conditionVerdict)
      || (source.conditions.length > 0 && !request.sourceVerdict);
    if (unjudged) {
      // The refusal carries what to judge, so the caller needs no separate
      // planning call and cannot admit by not asking.
      return {
        admitted: false,
        outcomeCode: source.conditions.length > 0 && !request.sourceVerdict
          ? "sidekick_source_condition_unjudged" : "sidekick_semantic_condition_unjudged",
        judge: {
          conditions,
          sourceConditions: source.conditions,
          connectorType: (plan.kind === "judge" ? plan.connectorType : null) ?? source.connectorType,
        },
      };
    }
    // The person's permission is checked first: an event their filter keeps
    // out is not the Sidekick's to weigh.
    if (source.conditions.length > 0) {
      const verdict = request.sourceVerdict!;
      // A verdict answers for the filter it judged. One that changed while
      // the classifier ran was not judged, and the event is refused.
      if (JSON.stringify([...verdict.conditions].sort()) !== JSON.stringify([...source.conditions].sort())) {
        return { admitted: false, outcomeCode: "sidekick_source_condition_changed" };
      }
      if (!verdict.admit || verdict.code !== "condition_met") {
        return { admitted: false, outcomeCode: `sidekick_source_${verdict.code}` };
      }
    }
    if (conditions.length > 0) {
      const verdict = request.conditionVerdict!;
      if (!verdict.admit || verdict.code !== "condition_met") {
        return { admitted: false, outcomeCode: `sidekick_semantic_${verdict.code}` };
      }
    }
    const about = eventAbout(first(this.sql.exec<{
      item_type: string | null; item_id: string | null; resource_type: string | null; provider_resource_id: string | null;
    }>("SELECT item_type, item_id, resource_type, provider_resource_id FROM workspace_connector_events WHERE event_id = ?",
      request.event.id)));
    const admitted = this.admitOccurrence(row.accepted_definition_revision, externalEventOccurrenceKey(request.event), {
      kind: "external_event",
      workspaceEventId: request.event.id,
      eventType: request.event.eventType,
      occurredAt: request.event.occurredAt,
      payloadHash: request.payloadHash,
    }, externalEventOpening(request.event, about), coordinator);
    return {
      admitted: true,
      outcomeCode: admitted.reused ? "sidekick_occurrence_replayed" : "sidekick_occurrence_admitted",
    };
  }

  /** Minimal rail metadata for an already admitted receiving conversation. */
  readSkillSummary(input: SidekickSkillReadRequest): SidekickAttachment | null {
    const request = SidekickSkillReadRequestSchema.parse(input);
    const row = this.row();
    if (!row) return null;
    return skillSummary(this.assertIdentity(row, request.workspaceId, request.automationId), request);
  }

  /** What a run reads at start: its definition by revision, and how it was triggered. */
  readSkillSource(input: SidekickSkillReadRequest): SidekickSkillSource | null {
    const request = parseRpcInput(SidekickSkillReadRequestSchema, input, "read_skill_source");
    return skillSource(this.assertIdentity(this.withAccepted(), request.workspaceId, request.automationId), request);
  }


  readRunDefinition(input: AutomationRunDefinitionRequest): AutomationRunDefinitionV1 {
    const request = parseRpcInput(AutomationRunDefinitionRequestSchema, input, "read_run_definition");
    // A continued run names the revision it continued under; a scheduled start
    // names the one it was admitted under, which is the run row's own.
    return this.runDefinition(this.assertRunView(
      this.runView(request.runId, request.definitionRevision ?? null), request.workspaceId, request.automationId,
    ));
  }

  private runDefinition({ sidekick, run, revision }: RunView): AutomationRunDefinitionV1 {
    if (!run) throw new ApiError(404, "sidekick_run_not_found", "This run does not exist");
    if (!revision) throw new ApiError(404, "sidekick_definition_not_found", "The run's definition revision is missing");
    const definition = AutomationDraftSchema.parse(JSON.parse(revision.definition_json));
    const opening = run.opening_json ? JSON.parse(run.opening_json) as NonNullable<AutomationRunDefinitionV1["opening"]> : null;
    const trigger = storedRunTrigger(run.trigger_json);
    return AutomationRunDefinitionV1Schema.parse({
      schemaVersion: 1,
      automationId: sidekick.automation_id,
      runId: run.run_id,
      definitionRevision: revision.definition_revision,
      definition: {
        name: definition.name,
        description: definition.description,
        overview: definition.overview,
        instructions: definition.instructions,
        requiredCapabilities: definition.requiredCapabilities,
        expectedOutputs: definition.expectedOutputs,
        ...(definition.failureNotificationConversationId === undefined ? {}
          : { failureNotificationConversationId: definition.failureNotificationConversationId }),
        defaultBehavior: definition.defaultBehavior,
        recommendedPlugins: definition.recommendedPlugins,
        memoryTables: definition.memoryTables,
        customTools: definition.customTools,
      },
      defaultPluginIds: JSON.parse(sidekick.default_plugin_ids_json),
      activitySourcePluginIds: JSON.parse(sidekick.activity_source_plugin_ids_json),
      connectorBindings: JSON.parse(sidekick.connector_bindings_json),
      scope: sidekick.scope,
      runAsUserId: sidekick.run_as_user_id,
      coordinatorUserId: run.coordinator_user_id,
      modelOverride: sidekick.model_override,
      trigger,
      opening,
      state: run.state,
    });
  }

  /**
   * Whether a run may still act: its own state, and the Sidekick's.
   * `stopGeneration` counts this Sidekick's stops of its open runs, so a
   * continued run can tell a stop it was approved after from one since.
   */
  async readRunState(input: AutomationRunRequest): Promise<{
    state: RunState; lifecycle: Lifecycle; completedAt: number | null; stopGeneration: number;
  } | null> {
    const request = parseRpcInput(AutomationRunRequestSchema, input, "read_run_state");
    const { sidekick, run } = this.assertRunView(this.runView(request.runId), request.workspaceId, request.automationId);
    return run
      ? { state: run.state, lifecycle: sidekick.lifecycle, completedAt: run.completed_at, stopGeneration: sidekick.stop_generation }
      : null;
  }

  /** A refused activation post stays actionable even when the model finishes its reply. */
  notePermissionReportUnavailable(input: AutomationRunRequest): void {
    const request = parseRpcInput(AutomationRunRequestSchema, input, "sidekick_permission_report_unavailable");
    this.assertSidekick(request.workspaceId, request.automationId);
    if (this.sql.exec("SELECT 1 FROM sidekick_runs WHERE sidekick_id=? AND run_id=?", this.sidekickId, request.runId).toArray().length > 0) {
      this.noteDelegationAttention("permission_report_unavailable");
    }
  }

  /**
   * Whether this sender's input may continue a run that acts as `principal`,
   * by the rule `continueRun` states. `coordinator` answers only with an
   * eligible delegate, so a sender who is the principal it picked is one.
   */
  private async senderRefusal(
    run: { requester_user_id: string | null },
    sender: SidekickRunContinuationSender,
    principal: string | null,
  ): Promise<"run_continuation_requires_requester" | "run_continuation_requires_delegate" | "run_continuation_requires_manager"
    | "run_continuation_requires_rally_user" | null> {
    // A run nobody is behind acts as the Sidekick itself: nobody's access is
    // lent by continuing it, so an agent acting for nobody may, and of people
    // the ones who manage the Sidekick may.
    const itself = principal === null && run.requester_user_id === null;
    // An agent acting for nobody continues no run that acts as somebody.
    // Outside text is not screened: it arrives only through a binding
    // the run's own outbound message made, as the answer the run asked for.
    if (sender.kind === "unattributed") return itself ? null : "run_continuation_requires_rally_user";
    if (sender.kind !== "person") return null;
    if (run.requester_user_id !== null) {
      return sender.userId === run.requester_user_id ? null : "run_continuation_requires_requester";
    }
    if (itself) {
      const row = this.row();
      const relationship = row ? await this.host.readRelationship(row.workspace_id, sender.userId) : null;
      return row && relationship?.status === "active" && await this.managerAllows(row, {
        userId: sender.userId, actorRole: relationship.accessClass === "guest" ? null : relationship.role,
        participantOfOwningWorkstream: false,
      }) ? null : "run_continuation_requires_manager";
    }
    if (sender.userId === principal) return null;
    return await this.coordinator(sender.userId, [sender.userId], false) === sender.userId
      ? null : "run_continuation_requires_delegate";
  }

  /**
   * The refusal `continueRun` would give this sender's input to the run, for
   * a caller that must refuse before it records anything: a run child asks it
   * before it records an answer to a question the run asked, which would
   * otherwise close the question for the person who may answer it.
   */
  async runInputRefusal(input: SidekickRunContinuationRequest): Promise<SidekickRunContinuationRefusalCode | null> {
    const request = parseRpcInput(SidekickRunContinuationRequestSchema, input, "run_input_refusal");
    this.assertSidekick(request.workspaceId, request.automationId);
    const run = this.runView(request.runId)?.run;
    if (!run) return null;
    return this.senderRefusal(run, request.sender, await this.runPrincipal(run));
  }

  /**
   * Whether input that reached a run child may continue the run, and with
   * what: the `automationRun` block and run-as principal, against the
   * Sidekick's currently accepted revision. Replaces an unavailable coordinator.
   *
   * Everyone the Sidekick is shared with is seated in every run child, so the
   * sender decides whether their input may continue the run, because the run
   * keeps acting as its principal and not as them. A run under its
   * requester's own access continues only from the requester; a run under a
   * delegate's access continues from a person only while they are an
   * eligible delegate themselves. Anyone else is refused by name, never given
   * a new run in its place: the input stays in the transcript, said to the
   * room. Another agent's message counts as the person it acts for, and
   * outside text from a bound provider thread as the Rally user its sender
   * resolved to, or else is refused (`continuationSender` decides who sent
   * it). Rally's own input (a scheduled wake-up, a review notice) is not
   * screened by sender.
   */
  async continueRun(input: SidekickRunContinuationRequest): Promise<SidekickRunContinuation> {
    const request = parseRpcInput(SidekickRunContinuationRequestSchema, input, "continue_run");
    if (!this.row()) return { outcome: "refused", code: "run_not_found" };
    const before = this.runView(request.runId)?.run;
    // A requester's run keeps its requester; any other run keeps or re-picks a delegate.
    const coordinator = before ? await this.runPrincipal(before) : null;
    // Asked before the reads below, as the principal is.
    const senderRefusal = before ? await this.senderRefusal(before, request.sender, coordinator) : null;
    const view = this.runView(request.runId);
    if (!view) return { outcome: "refused", code: "run_not_found" };
    const { sidekick, run } = view;
    this.assertIdentity(sidekick, request.workspaceId, request.automationId);
    if (sidekick.lifecycle === "deleted") return { outcome: "refused", code: "sidekick_deleted" };
    if (sidekick.lifecycle === "paused") return { outcome: "refused", code: "sidekick_paused" };
    if (!run || sidekick.lifecycle !== "active" || sidekick.accepted_definition_revision === null) {
      return { outcome: "refused", code: "run_not_found" };
    }
    // Only a run somebody asked for under their own access has nobody to act
    // as once they are gone; any other goes on as the Sidekick itself.
    if (coordinator === null && run.requester_user_id !== null) return { outcome: "refused", code: "run_no_eligible_delegate" };
    if (senderRefusal) return { outcome: "refused", code: senderRefusal };
    if (coordinator !== run.coordinator_user_id) {
      this.sql.exec("UPDATE sidekick_runs SET coordinator_user_id=?,updated_at=? WHERE sidekick_id=? AND run_id=?",
        coordinator, Date.now(), this.sidekickId, run.run_id);
    }
    return SidekickRunContinuationSchema.parse({
      outcome: "continue",
      automationRun: {
        schemaVersion: 1,
        automationId: asAutomationId(sidekick.automation_id),
        runId: run.run_id,
        definitionRevision: sidekick.accepted_definition_revision,
        trigger: storedRunTrigger(run.trigger_json),
      },
      executionPrincipal: coordinator === null
        ? { type: "workspace", workspaceId: asWorkspaceId(sidekick.workspace_id) }
        : { type: "user", userId: asUserId(coordinator) },
      stopGeneration: sidekick.stop_generation,
    });
  }

  async readDetail(input: AutomationActorRequest): Promise<AutomationDetail> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "read_detail");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertReader(row, request.actor);
    return this.detail();
  }

  async listRuns(input: AutomationActorRequest): Promise<{ items: AutomationRun[] }> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "list_runs");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertReader(row, request.actor);
    return { items: this.runSummaries(50) };
  }

  /** Wizard history uses a stable keyset, including runs older than the UI's recent list. */
  async listRunsPage(input: AutomationRunListRequest) {
    const request = parseRpcInput(AutomationRunListRequestSchema, input, "list_runs_page");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    await this.assertReader(row, request.actor);
    // Reuse the existing run-history page size; callers can choose another size.
    const limit = request.limit ?? 50;
    const rows = this.runSummaryRows(limit + 1, request.before);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { items: page.map((run) => ({ ...this.runSummary(run), definitionRevision: run.definition_revision })),
      nextCursor: rows.length > limit && last ? { createdAt: last.created_at, runId: last.run_id } : null };
  }

  async readRunForReview(input: AutomationRunReadRequest): Promise<AutomationRunDefinitionV1 & { resultSummary: string | null }> {
    const request = parseRpcInput(AutomationRunReadRequestSchema, input, "read_run_for_review");
    await this.assertReader(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
    const view = this.assertRunView(this.runView(request.runId), request.workspaceId, request.automationId);
    return { ...this.runDefinition(view), resultSummary: view.run?.summary ?? null };
  }

  /** The runs the latest delivered review asked for, in the notice's order, for a reader that names no run. */
  async reviewRunsToRead(input: AutomationActorRequest): Promise<{ reviewId: string; runIds: string[] } | null> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "review_runs_to_read");
    await this.assertReader(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
    const review = first(this.sql.exec<ReviewRow>(
      `SELECT review_id, definition_revision, coordinator_user_id, notice_json, requested_at, delivered_at
         FROM sidekick_reviews WHERE sidekick_id = ? AND delivered_at IS NOT NULL
        ORDER BY delivered_at DESC, review_id DESC LIMIT 1`,
      this.sidekickId,
    ));
    if (!review) return null;
    const { sample } = SidekickReviewNoticeV1Schema.parse(JSON.parse(review.notice_json));
    return { reviewId: review.review_id, runIds: [...sample.failed, ...sample.needsInput, ...sample.completed] };
  }

  /** Installed clients' claim enrolls the caller without changing human access. */
  async claimExecutionPrincipal(input: AutomationActorRequest): Promise<AutomationExecutionPrincipalClaim> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "claim_execution_principal");
    await this.assertManager(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
    const claimant = request.actor.userId;
    const operationId = uuidV7();
    const prepared = this.delegations().prepare(this.sidekickId, claimant, operationId, true);
    const relationship = await this.host.readRelationship(request.workspaceId, claimant);
    if (relationship?.status !== "active") throw this.delegationError("sidekick_delegation_membership_unavailable");
    const claim = this.storage.transactionSync(() => {
      const row = this.assertSidekick(request.workspaceId, request.automationId);
      if (row.lifecycle === "deleted") throw this.delegationError("sidekick_delegation_unavailable");
      const result = this.delegations().mutate({
        sidekickId: this.sidekickId, userId: claimant, actorUserId: claimant, operationId,
        allowed: true, expectedGeneration: prepared.generation, membershipIncarnation: relationship.incarnation,
        source: "self_service", label: row.title || "Unavailable Sidekick",
      });
      this.scheduleSourceReconciliation();
      if (result.changed) this.touchDirectory(Date.now());
      return result.changed;
    });
    return AutomationExecutionPrincipalClaimSchema.parse({
      principalUserId: claimant, reboundPluginIds: [], unboundProviders: [], changed: claim,
    });
  }

  // ---------------------------------------------------------------------------
  // The conversation-parent contract.
  // ---------------------------------------------------------------------------

  /** No participant admission and no projection-dependent permission decision. */
  readAuthorizationFacts(input: ConversationAuthorizationRequest) {
    const request = parseRpcInput(ConversationAuthorizationRequestSchema, input, "read_authorization_facts");
    const row = this.row();
    if (!row || row.lifecycle === "deleted") return { exists: false as const, validatedAt: Date.now() };
    this.assertIdentity(row, request.workspaceId, request.parentId);
    return {
      exists: true as const, scope: row.scope,
      author: row.author_user_id === request.userId,
      shared: sidekickSharedWith(this.sql, this.sidekickId, request.userId),
      executor: row.run_as_user_id === request.userId,
      children: this.childRegistry().map((child) => child.substreamId),
      revision: JSON.stringify([row.authority_generation, row.updated_at]), validatedAt: Date.now(),
    };
  }

  /** The Sidekick's row, as the hosted conversation contract reads it. */
  protected identity(): HostedConversationIdentity | null {
    const row = this.row();
    return row ? { workspaceId: row.workspace_id, authorityGeneration: row.authority_generation, archived: row.lifecycle === "deleted" } : null;
  }

  protected assertParent(workspaceId: string, parentId: string): HostedConversationIdentity {
    const row = this.assertSidekick(workspaceId, parentId);
    return { workspaceId: row.workspace_id, authorityGeneration: row.authority_generation, archived: row.lifecycle === "deleted" };
  }

  /**
   * Whoever the Sidekick is shared with (`sidekickReaderAllows`). A guest is
   * admitted only from its `people` list, whichever path asks: the role is
   * read from the person's relationship, as `HostedCanvas.admitsViewer` reads
   * it, so a caller that did not say `requireGrantAuthority` for a guest (a
   * mention's notice asks for whoever was named) still withholds Organization
   * scope from them.
   */
  protected async admitsViewer(request: ConversationParentAuthorizeViewerRequest, relationship: WorkspaceRelationship): Promise<boolean> {
    const row = this.row()!;
    const actorRole = !request.requireGrantAuthority && relationship.accessClass === "member"
      ? relationship.role ?? "member" : null;
    return sidekickReaderAllows(this.row() ?? row, { userId: request.userId, actorRole }, this.sql);
  }

  protected onViewerReadChanged(userId: string): void {
    this.host.noteViewerReadChanged(userId);
  }

  /**
   * What a child's newer projection moves: the sidebar row for the shared
   * conversation's latest message (for anyone who has read it) and for
   * whether it waits on input, and a run's own row.
   */
  protected onChildProjection(substreamId: string, effect: DirectoryCommonEffect,
    prior: PriorChildProjection | null, now: number): void {
    if (projectionIsRunning(prior) !== projectionIsRunning(effect)) {
      this.host.noteExecutionChanged(this.sidekickId);
    }
    if (substreamId === "0") {
      const unreadMoved = (prior?.latestAttentionOrdinal ?? null) !== (effect.latestAttentionOrdinal ?? null) && this.hasReaders();
      if (unreadMoved || (prior?.state === "needs_input") !== (effect.state === "needs_input")) {
        this.host.noteDirectoryChanged(this.sidekickId, false, now);
      }
    }
    this.onChildCommonProjection(substreamId, effect, now);
  }

  /**
   * A run's conversation moved; the run row follows it, driven by the
   * accepted projection only, so a stale `completed` from an earlier
   * activation cannot close a continued run. A finished run reopens only on a
   * live state other than `idle`, and only while the Sidekick is active; one
   * finished state never replaces another.
   */
  private onChildCommonProjection(substreamId: string, effect: DirectoryCommonEffect, now: number): void {
    if (substreamId === "0") return;
    const next = RUN_STATE_FROM_CONVERSATION_STATE[effect.state] ?? null;
    if (next === null) return;
    const live = !TERMINAL_RUN_STATES.has(next);
    // Read inside the same transaction as the update below: the state it
    // moves from is what says whether this projection is a transition.
    const before = first(this.sql.exec<{ state: RunState; summary: string | null }>(
      `SELECT state, summary FROM sidekick_runs WHERE sidekick_id = ? AND run_id = ?`, this.sidekickId, substreamId,
    ));
    // Whose Needs input row about this run clears if it stops waiting, read
    // before the update below moves it, and only when it is leaving a wait:
    // not on every working step.
    const waiting = before?.state === "needs_input" && next !== "needs_input"
      ? waitingRunActivityRecipients(this.sql, this.sidekickId, substreamId) : [];
    // One statement. An open run takes the new summary, and the new state when
    // it differs. A finished run is left alone unless it reopens: a live state
    // other than `idle`, while the Sidekick is active. `completed_at` is
    // written only when the row moves into a finished state, so the returned
    // instant equal to `now` is the witness that this projection finished it.
    const moved = first(this.sql.exec<{ completed_at: number | null; definition_revision: number }>(
      `UPDATE sidekick_runs
          SET summary = ?1, updated_at = ?2, step_count = COALESCE(?9, step_count),
              state = CASE WHEN state <> ?3 THEN ?3 ELSE state END,
              completed_at = CASE WHEN state <> ?3 AND ?4 = 0 THEN ?2 ELSE completed_at END
        WHERE sidekick_id = ?5 AND run_id = ?6
          AND (state NOT IN (SELECT value FROM json_each(?8))
            OR (?4 = 1 AND ?7 = 1 AND (
              SELECT lifecycle FROM automation_directory WHERE automation_id = ?5
            ) = 'active'))
        RETURNING completed_at, definition_revision`,
      (effect.reply ?? effect.preview) || null, now, next, live ? 1 : 0, this.sidekickId, substreamId, effect.state !== "idle" ? 1 : 0,
      JSON.stringify([...TERMINAL_RUN_STATES]), effect.stepCount ?? null,
    ));
    // A run moving into or out of Working or Needs input, or a waiting run's
    // question arriving, moves the Sidekick's sidebar row
    // (`AUTOMATION_VIEWER_SQL` and `AUTOMATION_RUN_STATE_SQL` read its runs),
    // so the list is sent again. A working run's step and progress text do
    // not: the row shows neither, and they move on every tool call.
    const summary = (effect.reply ?? effect.preview) || null;
    if (moved && (sidekickRowRunState(before?.state) !== sidekickRowRunState(next)
      || (next === "needs_input" && before?.summary !== summary))) {
      this.host.noteDirectoryChanged(this.sidekickId, false, now);
    }
    if (moved && before && TERMINAL_RUN_STATES.has(before.state) !== TERMINAL_RUN_STATES.has(next)) {
      this.host.noteExecutionChanged(this.sidekickId);
    }
    if (moved && before?.state === "needs_input") for (const userId of waiting) this.host.noteActivityChanged(userId);
    if (!live && moved?.completed_at === now) {
      this.noteRunFinished(moved.definition_revision, now);
      this.armRunNotice(substreamId, "run_finished", next, (effect.reply ?? effect.preview) || null, now);
    } else if (moved && next === "needs_input" && before?.state !== "needs_input") {
      this.armRunNotice(substreamId, "needs_input", next, (effect.reply ?? effect.preview) || null, now);
    }
  }

  /**
   * Arm the entry that tells people about this run's transition, inside the
   * transaction that made it. The notice is captured now, so the push says
   * what the run said when it got here rather than whatever it says later.
   */
  private armRunNotice(runId: string, kind: SidekickRunNotification["kind"], state: RunState, reply: string | null, now: number): void {
    const notice: SidekickRunNotification = {
      kind, sidekickId: this.sidekickId, runId, sidekickName: this.row()?.title || "New Sidekick",
      state: state as SidekickRunNotification["state"], reply, occurredAt: now,
    };
    this.host.alarms.schedule({
      kind: SIDEKICK_RUN_NOTICE_ALARM_KIND, key: sidekickAlarmKey(this.sidekickId, `${runId}:${kind}:${now}`), dueAt: now,
      payload: JSON.stringify(notice),
    }, now);
  }

  /**
   * Who hears about a run's transition (the Canvases and Sidekicks PRD's
   * decision log): a run that needs input tells the person whose request
   * started it, when a person's did, and whoever manages the Sidekick; a
   * finished run tells only the person whose request started it, so a
   * scheduled run tells nobody (its row in the shared conversation and its
   * unread are the signal). A recipient who has left the Organization is
   * dropped here, and the push consumer checks again before sending.
   */
  private async runNoticeRecipients(row: HostedSidekickRow, runId: string, kind: SidekickRunNotification["kind"]): Promise<string[]> {
    const run = first(this.sql.exec<{ trigger_json: string }>(
      `SELECT trigger_json FROM sidekick_runs WHERE sidekick_id = ? AND run_id = ?`, this.sidekickId, runId,
    ));
    if (!run) return [];
    const trigger: { kind: string; requestedByUserId?: string } = storedRunTrigger(run.trigger_json);
    const candidates = new Set<string>();
    if (trigger.kind === "manual" && trigger.requestedByUserId) candidates.add(trigger.requestedByUserId);
    if (kind === "needs_input") {
      candidates.add(row.author_user_id);
      if (row.run_as_user_id) candidates.add(row.run_as_user_id);
      if (row.scope === "workspace") {
        const administrators = await workspaceRegionalDatabase(this.env).prepare(
          `SELECT user_id FROM workspace_members
            WHERE workspace_id = ? AND status = 'active' AND role IN ('owner', 'admin')`,
        ).bind(row.workspace_id).all<{ user_id: string }>();
        for (const administrator of administrators.results) candidates.add(administrator.user_id);
      }
    }
    const recipients: string[] = [];
    for (const userId of candidates) {
      if (await this.requesterActive(row.workspace_id, userId)) recipients.push(userId);
      else logInfo(this.env, "sidekick_run_notice_skipped", { ...this.logFields(), run_id: runId, kind, user_id: userId,
        reason: "recipient_inactive" });
    }
    return recipients.sort();
  }

  /** Record a run notice's intents and hand each to the push queue. */
  private async deliverRunNotice(innerKey: string, payload: string | null): Promise<ScheduledAlarmOutcome> {
    const parsed = SidekickRunNotificationSchema.safeParse(payload === null ? null : JSON.parse(payload));
    if (!parsed.success) {
      logWarn(this.env, "sidekick_run_notice_rejected", { ...this.logFields(), alarm_key: innerKey,
        code: zodDiagnosticCode(parsed.error, "sidekick_run_notice") });
      return { progressed: true };
    }
    const notice = parsed.data;
    const row = this.row();
    if (!row || row.lifecycle === "deleted") {
      logInfo(this.env, "sidekick_run_notice_skipped", { ...this.logFields(), run_id: notice.runId, kind: notice.kind,
        reason: "sidekick_deleted" });
      return { progressed: true };
    }
    const recipientUserIds = await this.runNoticeRecipients(row, notice.runId, notice.kind);
    const payloadJson = JSON.stringify(notice);
    const intents = recordSidekickRunNotices(this.host.storage, {
      workspaceId: row.workspace_id, sidekickId: this.sidekickId, sourceId: `sidekick_run:${notice.runId}:${notice.kind}:${notice.occurredAt}`,
      kind: notice.kind, generation: row.authority_generation, payloadJson, payloadHash: await sha256(payloadJson), recipientUserIds,
      runId: notice.runId, reply: notice.reply,
    }, Date.now(), (userId) => this.host.noteActivityChanged(userId));
    for (const intent of intents) {
      await enqueueNotice(this.env, { workspaceId: row.workspace_id, recipientUserId: intent.recipientUserId, intentId: intent.intentId },
        chosenChannels(this.host.storage.sql, intent.recipientUserId, notice.kind));
    }
    logInfo(this.env, "sidekick_run_notice_recorded", { ...this.logFields(), run_id: notice.runId, kind: notice.kind,
      recipients: intents.length });
    return { progressed: true };
  }

  // ---------------------------------------------------------------------------
  // A run's row in the shared conversation: a projection of `sidekick_runs`.
  // ---------------------------------------------------------------------------

  /**
   * Write one run, as it stands now, into the Sidekick's shared conversation.
   *
   * The entry that calls this is armed by `sidekick_runs`' own triggers on
   * every change to what the row shows, and this reads the run when it runs
   * rather than carrying a copy, so the row is always the table's: a lost or
   * repeated delivery converges on the next one, and `replayRunRows` rebuilds
   * every row from the table. `replay` is set for a replay's entry, and has
   * the conversation apply the row even over a newer version it holds. A
   * throw retries on the scheduler's backoff.
   */
  /**
   * The files an app sent with this run (`send({ files })`), for its row: the
   * row shows them as a sent message shows its own. Read from the uploads
   * the run holds, so a file deleted since is simply not there.
   */
  private runRowAttachments(runId: string): Pick<SidekickRunRowProjection, "attachments"> {
    const rows = this.sql.exec<Record<string, SqlStorageValue>>(
      `SELECT resource.id, resource.connection_id, resource.resource_type, resource.provider,
              resource.provider_resource_id, resource.title, resource.mime_type, resource.content_ref,
              resource.canonical_url, resource.metadata_json
         FROM artifact_upload_sends sent JOIN resources resource ON resource.id = sent.resource_id
        WHERE sent.run_id = ? AND sent.automation_id = ?
        ORDER BY sent.rowid`, runId, this.sidekickId,
    ).toArray();
    return rows.length === 0 ? {} : {
      attachments: rows.map((resource) => ({
        resourceId: String(resource.id), resourceJson: JSON.stringify(resourceLinkDescriptor(resource)),
      })),
    };
  }

  private async projectRunRow(runId: string, replay: boolean): Promise<void> {
    const row = first(this.sql.exec<{
      workspace_id: string; region: string | null; title: string; trigger_json: string; state: RunState;
      summary: string | null; step_count: number; created_at: number; updated_at: number; requester_user_id: string | null;
      run_number: number;
    }>(
      `SELECT directory.workspace_id, directory.region, directory.title, run.trigger_json, run.state, run.summary,
              run.step_count, run.created_at, run.updated_at,
              -- The run's ordinal, oldest first by start, a tie counted by
              -- run id (a UUIDv7, so by when it was minted); a run is never
              -- deleted, so the number never changes.
              (SELECT COUNT(*) FROM sidekick_runs earlier
                WHERE earlier.sidekick_id = run.sidekick_id
                  AND (earlier.created_at < run.created_at
                    OR (earlier.created_at = run.created_at AND earlier.run_id <= run.run_id))) AS run_number,
              COALESCE(run.requester_user_id, json_extract(run.trigger_json, '$.requestedByUserId')) AS requester_user_id
         FROM sidekick_runs run JOIN automation_directory directory ON directory.automation_id = run.sidekick_id
        WHERE run.sidekick_id = ? AND run.run_id = ? AND directory.lifecycle <> 'deleted'`,
      this.sidekickId, runId,
    ));
    if (!row) return;
    const workspaceId = asWorkspaceId(row.workspace_id);
    const projection: SidekickRunRowProjection = {
      workspaceId,
      automationId: this.sidekickId,
      runId,
      automationName: row.title || "New Sidekick",
      triggerKind: storedRunTrigger(row.trigger_json).kind,
      createdAt: row.created_at,
      state: row.state,
      stepCount: row.step_count,
      // The reply is what the run said last, once it stopped working: a
      // finish, or the question it is waiting on. While it works the summary
      // is whatever it said most recently, which is progress, not a reply.
      reply: row.state === "pending" || row.state === "running" ? null : row.summary,
      version: row.updated_at,
      requesterUserId: row.requester_user_id,
      runNumber: row.run_number,
      replay,
      ...this.runRowAttachments(runId),
    };
    const conversation = await durableObjectStubForWorkspace(this.env, this.env.SUBSTREAM_AGENTS, workspaceId,
      conversationObjectName(row.region ?? this.env.AVALON_REGION, workspaceId, this.sidekickId, asSubstreamId("0")));
    const written = await conversation.projectSidekickRunRow(projection);
    if (written.outcome === "refused") {
      logWarn(this.env, "sidekick_run_row_refused", { ...this.logFields(), run_id: runId, code: written.code });
    }
    // The write's directory effects, applied here at once rather than when
    // the Queue brings them one by one: the row's new attention ordinal
    // (`directory_common`) and the requester's seat at it (`directory_user`)
    // are one write in the conversation, and applied one per delivery they
    // were two sidebar frames, the first of which lit the requester's own
    // row unread for a moment (vis2-v2 R2-6). The receipts make the Queue's
    // copies no-ops; an effect for another region is left to the Queue.
    // A conversation with many readers writes one `directory_user` each, so
    // the envelopes go in chunks of what one call takes; the list is still
    // sent once, after the alarm that called this.
    const envelopes = (written.envelopesJson ? JSON.parse(written.envelopesJson) as { region?: unknown }[] : [])
      .filter((envelope) => envelope.region === this.env.AVALON_REGION);
    try {
      const size = RECEIVE_CHILD_EFFECTS_MAX_ENVELOPES;
      for (let start = 0; start < envelopes.length; start += size) {
        // Parsed there, as a delivery's are; a refusal names the field.
        this.receiveChildEffects({ substreamId: "0", envelopes: envelopes.slice(start, start + size) });
      }
    } catch (error) {
      logWarn(this.env, "sidekick_run_row_effects_deferred", { ...this.logFields(), run_id: runId,
        code: diagnosticErrorCode(error, "sidekick_run_row_effects_failed") });
    }
  }

  /**
   * Rebuild every run's row in the shared conversation from `sidekick_runs`,
   * newest last. Each entry is armed as a replay, which the conversation
   * applies whatever version it holds. A run is never deleted from
   * `sidekick_runs`, so there is no row whose run is gone to remove; a trigger
   * that re-arms an entry before it runs replaces it with an ordinary one.
   */
  async replayRunRows(input: AutomationActorRequest): Promise<{ armed: number }> {
    const request = parseRpcInput(AutomationActorRequestSchema, input, "replay_run_rows");
    await this.assertManager(this.assertSidekick(request.workspaceId, request.automationId), request.actor);
    const now = Date.now();
    const runs = this.sql.exec<{ run_id: string }>(
      `SELECT run_id FROM sidekick_runs WHERE sidekick_id = ? ORDER BY created_at, run_id`, this.sidekickId,
    ).toArray();
    for (const run of runs) {
      this.host.alarms.schedule({
        kind: SIDEKICK_RUN_ROW_ALARM_KIND, key: sidekickAlarmKey(this.sidekickId, run.run_id), dueAt: now,
        payload: SIDEKICK_RUN_ROW_REPLAY_PAYLOAD,
      }, now);
    }
    return { armed: runs.length };
  }

  // ---------------------------------------------------------------------------
  // The scheduled self-review: a run finish counts, enough finishes arm one
  // entry, and the entry asks the wizard once the interval has passed.
  // ---------------------------------------------------------------------------

  private reviewAlarmKey(): string {
    return sidekickAlarmKey(this.sidekickId, SIDEKICK_REVIEW_ALARM_INNER_KEY);
  }

  /**
   * One more finish toward the next review, counted only for a run admitted
   * under the accepted revision: a run still in flight when a revision was
   * applied is the previous procedure's evidence, and `apply` reset the count
   * for exactly that reason. A run that finishes twice (a continued run)
   * counts twice: its second finish is a second activation's evidence. Inside
   * the projection's transaction.
   */
  private noteRunFinished(definitionRevision: number, now: number): void {
    this.sql.exec(
      `UPDATE automation_directory SET runs_since_review = runs_since_review + 1
        WHERE automation_id = ? AND accepted_definition_revision = ?`,
      this.sidekickId, definitionRevision,
    );
    this.armReviewIfDue(now);
  }

  /**
   * Arm the review entry once the floor is reached, no earlier than the
   * interval after the last request, and only while none is armed: a rewrite
   * at a later instant would reset the gate the drain earned.
   */
  private armReviewIfDue(now: number): void {
    const row = first(this.sql.exec<{ runs_since_review: number; reviewed_at: number | null; lifecycle: Lifecycle }>(
      `SELECT runs_since_review, reviewed_at, lifecycle FROM automation_directory WHERE automation_id = ?`, this.sidekickId,
    ));
    if (!row || row.lifecycle !== "active" || row.runs_since_review < SIDEKICK_REVIEW_RUN_FLOOR) return;
    if (this.host.alarms.get(SIDEKICK_REVIEW_ALARM_KIND, this.reviewAlarmKey())) return;
    this.scheduleReview(Math.max(now, (row.reviewed_at ?? 0) + SIDEKICK_REVIEW_INTERVAL_MS), now);
  }

  private scheduleReview(dueAt: number, now: number): void {
    this.host.alarms.schedule({ kind: SIDEKICK_REVIEW_ALARM_KIND, key: this.reviewAlarmKey(), dueAt }, now);
  }

  private pendingReview(): ReviewRow | null {
    return first(this.sql.exec<ReviewRow>(
      `SELECT review_id, definition_revision, coordinator_user_id, notice_json, requested_at, delivered_at
         FROM sidekick_reviews WHERE sidekick_id = ? AND delivered_at IS NULL ORDER BY requested_at LIMIT 1`,
      this.sidekickId,
    ));
  }

  /**
   * Ask the wizard to review the Sidekick's recent runs, without waiting on it.
   *
   * The request row, the counter reset and `reviewed_at` commit together; then
   * one Queue message, whose consumer admits the notice into the authoring
   * conversation and reports back with `reviewDelivered`. Until it does, the
   * entry sends again later, as a run's provisioning does. A request nobody
   * could deliver inside one interval is abandoned, so a Sidekick whose
   * delegates lapsed does not carry it forever.
   */
  private async startReview(): Promise<ScheduledAlarmOutcome> {
    const row = this.row();
    if (!row || row.lifecycle !== "active") return { progressed: true };
    const now = Date.now();
    const pending = this.pendingReview();
    if (pending) {
      if (pending.requested_at + SIDEKICK_REVIEW_INTERVAL_MS <= now) {
        this.sql.exec(`DELETE FROM sidekick_reviews WHERE sidekick_id = ? AND review_id = ?`, this.sidekickId, pending.review_id);
        logWarn(this.env, "sidekick_review_abandoned", { ...this.logFields(), review_id: pending.review_id });
      } else {
        await this.host.sendReview({ workspaceId: row.workspace_id, automationId: this.sidekickId, reviewId: pending.review_id });
        if (this.pendingReview()?.review_id === pending.review_id) this.armReviewResend(pending.requested_at, now);
        return { progressed: true };
      }
    }
    if (row.runs_since_review < SIDEKICK_REVIEW_RUN_FLOOR || row.accepted_definition_revision === null) return { progressed: true };
    const earliest = (row.reviewed_at ?? 0) + SIDEKICK_REVIEW_INTERVAL_MS;
    if (earliest > now) {
      this.scheduleReview(earliest, now);
      return { progressed: true };
    }
    const coordinator = await this.reviewCoordinator(row);
    const current = this.row();
    if (!current || current.lifecycle !== "active" || current.accepted_definition_revision !== row.accepted_definition_revision) {
      return { progressed: true };
    }
    if (coordinator === null) {
      logWarn(this.env, "sidekick_review_skipped", { ...this.logFields(), code: "no_managing_delegate" });
      // Asked again after the interval rather than after every finish.
      this.scheduleReview(now + SIDEKICK_REVIEW_INTERVAL_MS, now);
      return { progressed: true };
    }
    const reviewId = uuidV7(now);
    const notice = this.reviewNotice(current, reviewId, now);
    this.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO sidekick_reviews(sidekick_id, review_id, definition_revision, coordinator_user_id, notice_json, requested_at, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        this.sidekickId, reviewId, notice.definitionRevision, coordinator, JSON.stringify(notice), now,
      );
      // Subtract what this review covers rather than zeroing: a finish that
      // landed during the delegate lookup above is after `now`, outside this
      // notice's window, and stays counted toward the next.
      this.sql.exec(
        `UPDATE automation_directory SET runs_since_review = MAX(0, runs_since_review - ?), reviewed_at = ? WHERE automation_id = ?`,
        row.runs_since_review, now, this.sidekickId,
      );
    });
    logInfo(this.env, "sidekick_review_requested", {
      ...this.logFields(), review_id: reviewId, definition_revision: notice.definitionRevision,
      finished_completed: notice.finished.completed, finished_failed: notice.finished.failed,
      finished_stopped: notice.finished.stopped, needs_input: notice.finished.needsInput,
    });
    await this.host.sendReview({ workspaceId: row.workspace_id, automationId: this.sidekickId, reviewId });
    // The report can land while the send is awaited; a delivered review needs no resend.
    if (this.pendingReview()?.review_id === reviewId) this.armReviewResend(now, now);
    return { progressed: true };
  }

  /**
   * Who the review executes as: an eligible delegate, as a run's coordinator
   * is, who may also manage the Sidekick, because the review's one write is
   * `saveDefinition` and that checks the manager rule. The author first, then
   * any other delegate; `null` when no delegate can both execute and save.
   */
  private async reviewCoordinator(row: HostedSidekickRow): Promise<string | null> {
    const authority = await this.readExecutionDelegation({ workspaceId: row.workspace_id, automationId: this.sidekickId });
    const candidates = [...authority.delegates].sort((a, b) =>
      Number(b.userId === row.author_user_id) - Number(a.userId === row.author_user_id));
    for (const grant of candidates) {
      const relationship = await this.host.readRelationship(row.workspace_id, grant.userId);
      if (relationship?.status !== "active") continue;
      if (await this.managerAllows(row, { userId: grant.userId, actorRole: relationship.role, participantOfOwningWorkstream: false })) {
        return grant.userId;
      }
    }
    return null;
  }

  /** The entry moved later: the wait grows with the request's age, as a run's resend does. */
  private armReviewResend(requestedAt: number, now: number): void {
    const step = 1 + Math.floor(Math.log2(1 + Math.max(0, now - requestedAt) / SCHEDULED_ALARM_RETRY_BASE_MS));
    this.scheduleReview(now + scheduledAlarmRetryDelay(step), now);
  }

  /**
   * What the wizard is told: counts of the finishes in the window since the
   * last request, by state, and the sample. Only runs under the accepted
   * revision: `apply` resets the count and not the clock, so the window can
   * reach back past a revision, and a run before it followed a procedure the
   * person already changed.
   */
  private reviewNotice(row: HostedSidekickRow, reviewId: string, now: number): SidekickReviewNoticeV1 {
    const since = row.reviewed_at ?? 0;
    const revision = row.accepted_definition_revision!;
    // Bounded above as well, so a finish landing while this notice is built
    // belongs to the next window, as the counter treats it.
    const counts = first(this.sql.exec<{ completed: number; failed: number; stopped: number; needs_input: number }>(
      `SELECT COALESCE(SUM(state = 'completed'), 0) AS completed, COALESCE(SUM(state = 'failed'), 0) AS failed,
              COALESCE(SUM(state = 'stopped'), 0) AS stopped, COALESCE(SUM(state = 'needs_input'), 0) AS needs_input
         FROM sidekick_runs
        WHERE sidekick_id = ?1 AND definition_revision = ?3
          AND ((completed_at IS NOT NULL AND completed_at > ?2 AND completed_at <= ?4)
            OR (state = 'needs_input' AND updated_at > ?2 AND updated_at <= ?4))`,
      this.sidekickId, since, revision, now,
    ));
    const limits = SIDEKICK_REVIEW_SAMPLE_LIMITS;
    const ids = (cursor: SqlStorageCursor<{ run_id: string }>) => cursor.toArray().map((entry) => entry.run_id);
    // Failures before stops: a pause stops every open run at once, and those
    // would otherwise fill the list ahead of the failures it exists to show.
    const failed = ids(this.sql.exec<{ run_id: string }>(
      `SELECT run_id FROM sidekick_runs
        WHERE sidekick_id = ?1 AND definition_revision = ?5 AND state IN ('failed', 'stopped') AND completed_at > ?2 AND completed_at <= ?4
        ORDER BY state = 'failed' DESC, completed_at DESC, run_id LIMIT ?3`,
      this.sidekickId, since, limits.failed, now, revision,
    ));
    const needsInput = ids(this.sql.exec<{ run_id: string }>(
      `SELECT run_id FROM sidekick_runs
        WHERE sidekick_id = ?1 AND definition_revision = ?5 AND state = 'needs_input' AND updated_at > ?2 AND updated_at <= ?4
        ORDER BY updated_at DESC, run_id LIMIT ?3`,
      this.sidekickId, since, limits.needsInput, now, revision,
    ));
    // Every `step`th completed run, newest first, where `step` is what spreads
    // the limit across the window: the newest is always read, the oldest
    // within one step of it.
    const completed = ids(this.sql.exec<{ run_id: string }>(
      `WITH finished AS (
         SELECT run_id, ROW_NUMBER() OVER (ORDER BY completed_at DESC, run_id) - 1 AS position, COUNT(*) OVER () AS total
           FROM sidekick_runs
          WHERE sidekick_id = ?1 AND definition_revision = ?5 AND state = 'completed' AND completed_at > ?2 AND completed_at <= ?4
       )
       SELECT run_id FROM finished WHERE position % MAX(1, (total + ?3 - 1) / ?3) = 0 ORDER BY position LIMIT ?3`,
      this.sidekickId, since, limits.completed, now, revision,
    ));
    return {
      kind: "sidekick_review_due",
      schemaVersion: 1,
      reviewId,
      automationId: asAutomationId(this.sidekickId),
      definitionRevision: revision,
      since: iso(row.reviewed_at),
      until: new Date(now).toISOString(),
      // Nothing reads it, but a Worker from before the schema made it
      // optional still requires it; the write stops a deploy later.
      announceTo: conversationIdOf({ parentId: this.sidekickId, substreamId: "0" }),
      finished: {
        completed: counts?.completed ?? 0, failed: counts?.failed ?? 0,
        needsInput: counts?.needs_input ?? 0, stopped: counts?.stopped ?? 0,
      },
      sample: { failed, needsInput, completed },
    };
  }

  /** What the review consumer needs for one undelivered review; `null` once it is delivered, abandoned, or the Sidekick is not active. */
  async reviewDelivery(input: AutomationReviewRequest): Promise<SidekickReviewDelivery | null> {
    const request = parseRpcInput(AutomationReviewRequestSchema, input, "review_delivery");
    const row = this.assertSidekick(request.workspaceId, request.automationId);
    if (row.lifecycle !== "active") return null;
    const review = first(this.sql.exec<ReviewRow>(
      `SELECT review_id, definition_revision, coordinator_user_id, notice_json, requested_at, delivered_at
         FROM sidekick_reviews WHERE sidekick_id = ? AND review_id = ? AND delivered_at IS NULL`,
      this.sidekickId, request.reviewId,
    ));
    if (!review) return null;
    // A revision accepted since the request supersedes its evidence.
    if (review.definition_revision !== row.accepted_definition_revision) return null;
    const authority = await this.readExecutionDelegation({ workspaceId: request.workspaceId, automationId: request.automationId });
    if (!authority.delegates.some((grant) => grant.userId === review.coordinator_user_id)) return null;
    return {
      region: row.region,
      workspaceId: row.workspace_id,
      automationId: row.automation_id,
      reviewId: review.review_id,
      coordinatorUserId: review.coordinator_user_id,
      notice: SidekickReviewNoticeV1Schema.parse(JSON.parse(review.notice_json)),
    };
  }

  /** The review consumer admitted the notice into the wizard's conversation: record it and settle the entry. */
  reviewDelivered(input: AutomationReviewRequest): void {
    const request = parseRpcInput(AutomationReviewRequestSchema, input, "review_delivered");
    this.assertSidekick(request.workspaceId, request.automationId);
    const now = Date.now();
    this.storage.transactionSync(() => {
      const delivered = this.sql.exec<{ review_id: string }>(
        `UPDATE sidekick_reviews SET delivered_at = ? WHERE sidekick_id = ? AND review_id = ? AND delivered_at IS NULL RETURNING review_id`,
        now, this.sidekickId, request.reviewId,
      ).toArray().length === 1;
      if (delivered) {
        this.host.alarms.cancel(SIDEKICK_REVIEW_ALARM_KIND, this.reviewAlarmKey());
        logInfo(this.env, "sidekick_review_delivered", { ...this.logFields(), review_id: request.reviewId });
        // Finishes that accumulated while this one waited found the resend
        // entry armed and left it; the next review is theirs to arm now.
        this.armReviewIfDue(now);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Alarm entries: schedules fire, runs are handed to provisioning, memory
  // tables are materialized.
  // ---------------------------------------------------------------------------

  async runAlarm(alarm: ScheduledAlarm, innerKey: string): Promise<ScheduledAlarmOutcome> {
    if (alarm.kind === SIDEKICK_DELEGATION_SOURCES_ALARM_KIND) {
      await this.reconcileSourceRegistrations();
      return { progressed: true };
    }
    if (alarm.kind === SIDEKICK_DELEGATION_MIGRATION_ALARM_KIND) {
      await this.migrateDelegation();
      return { progressed: true };
    }
    if (alarm.kind === AUTOMATION_SCHEDULE_ALARM_KIND) {
      await this.executeSchedule(innerKey);
      return { progressed: true };
    }
    if (alarm.kind === AUTOMATION_RUN_ALARM_KIND) return this.startRun(innerKey, alarm.attempt);
    if (alarm.kind === SIDEKICK_RUN_ROW_ALARM_KIND) {
      // A trigger's arm carries no payload; a replay's forces the write.
      await this.projectRunRow(innerKey, alarm.payload === SIDEKICK_RUN_ROW_REPLAY_PAYLOAD);
      return { progressed: true };
    }
    if (alarm.kind === SIDEKICK_REVIEW_ALARM_KIND) return this.startReview();
    if (alarm.kind === SIDEKICK_RUN_NOTICE_ALARM_KIND) return this.deliverRunNotice(innerKey, alarm.payload);
    if (alarm.kind === SIDEKICK_MEMORY_TABLES_ALARM_KIND) {
      try {
        await this.materializeMemoryTables(Number(innerKey));
      } catch (error) {
        const permanent = asApiError(error);
        if (permanent?.details?.retryable !== false) throw error;
        this.host.alarms.cancel(SIDEKICK_MEMORY_TABLES_ALARM_KIND, alarm.key);
        logWarn(this.env, "sidekick_memory_tables_rejected", {
          ...this.logFields(), definition_revision: Number(innerKey), code: permanent.code,
          diagnostic_code: permanent.diagnosticCode, retryable: false,
        });
      }
      return { progressed: true };
    }
    throw new Error(`sidekick_unknown_alarm_kind:${alarm.kind}`);
  }

  private async executeSchedule(scheduleId: string): Promise<void> {
    // Only an active Sidekick's due schedule fires; anything else reads nothing.
    // Due means its occurrence has arrived: an entry that ran after a pause and
    // resume, or an apply that kept the schedule, moved `next_due_at` into the
    // future, and admitting that occurrence now would start its run early.
    // The transaction below re-checks the instant read here, so it stays due.
    const now = Date.now();
    const due = first(this.sql.exec<ScheduleRow & { accepted_definition_revision: number | null }>(
      `SELECT schedule.schedule_id, schedule.schedule_kind, schedule.definition_json, schedule.next_due_at,
              directory.accepted_definition_revision
         FROM sidekick_schedules schedule
         JOIN automation_directory directory ON directory.automation_id = schedule.sidekick_id
        WHERE schedule.sidekick_id = ? AND schedule.schedule_id = ?
          AND schedule.next_due_at IS NOT NULL AND schedule.next_due_at <= ? AND directory.lifecycle = 'active'`,
      this.sidekickId, scheduleId, now,
    ));
    if (!due || due.next_due_at === null) return;
    const dueAt = due.next_due_at;
    const nextDueAt = scheduleDueAfter(due.schedule_kind, due.definition_json, now);
    const coordinator = await this.coordinator();
    if (this.row()?.lifecycle !== "active") return;
    this.storage.transactionSync(() => {
      const stillDue = this.sql.exec(`SELECT 1 FROM sidekick_schedules schedule JOIN automation_directory directory
        ON directory.automation_id=schedule.sidekick_id WHERE schedule.sidekick_id=? AND schedule.schedule_id=?
        AND schedule.next_due_at=? AND directory.lifecycle='active' AND directory.accepted_definition_revision=?`,
      this.sidekickId, scheduleId, dueAt, due.accepted_definition_revision).toArray().length > 0;
      if (!stillDue) return;
      this.admitOccurrence(due.accepted_definition_revision, `schedule:${scheduleId}:${dueAt}`, {
        kind: "schedule",
        scheduleId,
        scheduleKind: due.schedule_kind,
        plannedFor: dueAt,
      }, null, coordinator);
      this.sql.exec(
        `UPDATE sidekick_schedules SET next_due_at = ?, updated_at = ? WHERE sidekick_id = ? AND schedule_id = ?`,
        nextDueAt, now, this.sidekickId, scheduleId,
      );
      if (nextDueAt !== null) {
        this.host.alarms.schedule({
          kind: AUTOMATION_SCHEDULE_ALARM_KIND, key: sidekickAlarmKey(this.sidekickId, scheduleId), dueAt: nextDueAt,
        }, now);
      }
      this.touchDirectory(now);
    });
  }

  /**
   * Record one occurrence and arm the entry that starts its run, in the
   * caller's transaction. Idempotent on the occurrence key: a retried
   * admission answers with the run it already made. The run id is also the
   * child substream id.
   */
  private admitOccurrence(
    acceptedRevision: number | null,
    occurrenceKey: string,
    trigger: AutomationRunTriggerV1,
    opening: AutomationRunDefinitionV1["opening"],
    coordinatorUserId: string | null,
    requesterUserId: string | null = null,
  ): { runId: string; reused: boolean } {
    if (acceptedRevision === null) {
      throw new ApiError(409, "sidekick_not_active", "The Sidekick has no accepted definition");
    }
    const sidekick = this.row();
    if (sidekick?.lifecycle !== "active") throw new ApiError(409, "sidekick_not_active", "Only an active Sidekick can run");
    // A Sidekick that had already stopped for want of a delegate stays
    // stopped: people withdrew to stop it, and running as itself is not
    // something they agreed to by a deploy. Lending it an account again, or
    // pausing and resuming it, is the act that starts it (`resumeFromPause`).
    const stopped = coordinatorUserId === null && sidekick.delegation_attention_code === "no_eligible_delegate";
    const now = Date.now();
    const runId = uuidV7(now);
    // One statement either way: a new occurrence returns the run it made, a
    // repeated one the run it made before (the no-op update is what lets the
    // conflict branch return its row).
    const run = first(this.sql.exec<{ run_id: string; state: RunState }>(
      `INSERT INTO sidekick_runs
         (sidekick_id, run_id, occurrence_key, trigger_json, definition_revision, harness_run_id, state,
          summary, opening_json, created_at, started_at, completed_at, updated_at, coordinator_user_id,
          requester_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
       ON CONFLICT(sidekick_id, occurrence_key) DO UPDATE SET occurrence_key = excluded.occurrence_key
       RETURNING run_id, state`,
      this.sidekickId,
      runId,
      occurrenceKey,
      JSON.stringify(trigger),
      acceptedRevision,
      uuidV7(now + 1),
      // A run nobody is behind is not blocked: it acts as the Sidekick itself,
      // with the Organization's connections and its attached Canvases, and a
      // delegate's accounts are what it lacks (docs/automation-lifecycle.md,
      // "Who a run acts as").
      stopped ? "needs_input" : "pending",
      stopped ? SIDEKICK_DELEGATION_ATTENTION_MESSAGES.no_eligible_delegate : null,
      opening ? JSON.stringify(opening) : null,
      now,
      now,
      coordinatorUserId,
      requesterUserId,
    ));
    if (!run) throw new Error("sidekick_occurrence_missing");
    // A new run is the Sidekick's newest, Working or waiting: its row moves.
    if (run.run_id === runId) this.host.noteDirectoryChanged(this.sidekickId, false, now);
    // An admission clears every warning but a source's, which only its source
    // coming back clears, and the stop above. A delegate's run clears the stop:
    // somebody lends the Sidekick an account again. A run a person asked for
    // under their own access does not: they lent it nothing, and clearing it
    // would start the Sidekick's schedules as itself on a passer-by's message.
    const attention = this.row()?.delegation_attention_code ?? null;
    const keepsStop = stopped || (requesterUserId !== null && attention === "no_eligible_delegate");
    if (!keepsStop && attention !== "event_no_eligible_delegate") this.noteDelegationAttention(null);
    if (run.state === "pending") this.armRunStart(run.run_id, now);
    // Admitted stopped: a Needs input the managers hear about, as a run that later asks is.
    else if (run.state === "needs_input" && run.run_id === runId) {
      this.armRunNotice(run.run_id, "needs_input", "needs_input", SIDEKICK_DELEGATION_ATTENTION_MESSAGES.no_eligible_delegate, now);
    }
    return { runId: run.run_id, reused: run.run_id !== runId };
  }

  private armRunStart(runId: string, now: number): void {
    this.host.alarms.schedule({ kind: AUTOMATION_RUN_ALARM_KIND, key: sidekickAlarmKey(this.sidekickId, runId), dueAt: now }, now);
  }

  /**
   * Hand a pending run to provisioning, without waiting on it.
   *
   * Records whose transcript the run will hold and registers its child first,
   * because `continueRun` relies on both; then one Queue message, whose
   * consumer opens the child and starts its loop and reports back with
   * `runProvisioned`. The entry is moved later and sends again if no report
   * comes first; every step of provisioning is idempotent
   * on the run id. Awaiting the child here would hold every other alarm job in
   * the Organization behind one cold conversation.
   */
  private async startRun(runId: string, attempt: number): Promise<ScheduledAlarmOutcome> {
    const view = this.runView(runId);
    if (!view?.run || view.run.state !== "pending") return { progressed: true };
    const { sidekick: row, run } = view;
    const now = Date.now();
    if (row.lifecycle !== "active") {
      this.sql.exec(
        `UPDATE sidekick_runs SET state = 'stopped', completed_at = ?, updated_at = ? WHERE sidekick_id = ? AND run_id = ?`,
        now, now, this.sidekickId, runId,
      );
      // No longer Working (`AUTOMATION_RUN_STATE_SQL`).
      this.host.noteDirectoryChanged(this.sidekickId, false, now);
      return { progressed: true };
    }
    const coordinator = await this.runPrincipal(run);
    // Only a run somebody asked for under their own access needs that person:
    // once they have left it has nobody to act as. Every other run with no
    // delegate goes on as the Sidekick itself.
    if (coordinator === null && run.requester_user_id !== null) {
      this.sql.exec("UPDATE sidekick_runs SET state='needs_input',summary=?,updated_at=? WHERE sidekick_id=? AND run_id=? AND state='pending'",
        SIDEKICK_RUN_REQUESTER_LEFT, now, this.sidekickId, runId);
      // This run's own trouble, and not the Sidekick's: `no_eligible_delegate`
      // on the Sidekick is what keeps one stopped (`admitOccurrence`).
      this.touchDirectory(now);
      return { progressed: true };
    }
    if (this.row()?.lifecycle !== "active") return { progressed: true };
    this.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE sidekick_runs SET run_as_user_id=COALESCE(run_as_user_id,?),coordinator_user_id=?
         WHERE sidekick_id=? AND run_id=?`,
        coordinator, coordinator, this.sidekickId, runId,
      );
      this.registerChild(runId, "child", null, now);
    });
    await this.host.sendRunProvision({ workspaceId: row.workspace_id, automationId: this.sidekickId, runId });
    // The report can land while the send is awaited; a run it settled needs
    // no resend.
    if (this.runState(runId) !== "pending") return { progressed: true };
    // Asked again later unless the report comes first. The drain deletes an
    // entry at the instant that ran whatever the handler returned, and nothing
    // rebuilds a run's entry from its row, so the resend is this entry moved
    // to a later instant, which the delete does not match. Moving it resets
    // the drain's attempt count, so the wait grows with the run's age instead:
    // a run whose report never comes is asked about less and less often.
    void attempt;
    const step = 1 + Math.floor(Math.log2(1 + Math.max(0, now - run.created_at) / SCHEDULED_ALARM_RETRY_BASE_MS));
    this.host.alarms.schedule({
      kind: AUTOMATION_RUN_ALARM_KIND,
      key: sidekickAlarmKey(this.sidekickId, runId),
      dueAt: now + scheduledAlarmRetryDelay(step),
    }, now);
    return { progressed: true };
  }

  /** What the provisioning consumer needs for one pending run; `null` once it is not pending. */
  async runProvisioning(input: AutomationRunRequest): Promise<SidekickRunProvisioning | null> {
    const request = parseRpcInput(AutomationRunRequestSchema, input, "run_provisioning");
    const view = this.assertRunView(this.runView(request.runId), request.workspaceId, request.automationId);
    const { sidekick, run } = view;
    if (!run || run.state !== "pending" || sidekick.lifecycle !== "active") return null;
    const authority = await this.readExecutionDelegation({ workspaceId: request.workspaceId, automationId: request.automationId,
      runId: request.runId });
    // A run acting as a person waits until that person may be acted as; a run
    // acting as the Sidekick itself (no coordinator, nobody's request) waits on nobody.
    if (run.coordinator_user_id ? !authority.delegates.some((grant) => grant.userId === run.coordinator_user_id)
      : run.requester_user_id !== null) return null;
    return {
      region: sidekick.region,
      workspaceId: sidekick.workspace_id,
      automationId: sidekick.automation_id,
      runId: run.run_id,
      harnessRunId: run.harness_run_id,
      runAsUserId: run.coordinator_user_id,
      modelOverride: sidekick.model_override,
      definitionRevision: run.definition_revision,
      definition: this.runDefinition(view),
      eventContent: await this.runEventContent(storedRunTrigger(run.trigger_json)),
    };
  }

  /**
   * Which event's content the host may read for a run, checked again here
   * rather than trusted from admission: a person's connection is read only
   * while its owner's source still lets that event in, so a source taken back
   * between admission and provisioning hands the run the event's summary and
   * nothing more. An Organization connection is the Sidekick's own.
   */
  private async runEventContent(trigger: AutomationRunTriggerV1): Promise<SidekickRunProvisioning["eventContent"]> {
    if (trigger.kind !== "external_event") return null;
    const event = first(this.sql.exec<{
      connection_id: string; connector_type: string; event_type: string; subject_json: string;
      connection_scope: string; connection_owner_user_id: string | null;
      target_user_ids_json: string; visibility_json: string;
    }>(`SELECT connection_id, connector_type, event_type, subject_json, connection_scope, connection_owner_user_id,
               target_user_ids_json, visibility_json
          FROM workspace_connector_events WHERE event_id = ?`, trigger.workspaceEventId));
    if (!event) return null;
    // The same rule as admission (`eventSource`): an event limited to an
    // audience is read only while somebody in that audience still lets it in.
    const audience = event.connection_scope === "personal"
      ? (event.connection_owner_user_id === null ? [] : [event.connection_owner_user_id])
      : restrictedActivityUserIds(event);
    if (audience !== null) {
      const candidates = this.sources().forSidekick(this.sidekickId).filter((source) => source.connectionId === event.connection_id
        && audience.includes(source.userId) && source.eventType === event.event_type);
      const eligible = await Promise.all(candidates.map((source) => this.sourceEligible(source)));
      if (!eligible.some(Boolean)) return null;
    }
    let subject: unknown;
    try { subject = JSON.parse(event.subject_json); } catch { return null; }
    if (typeof subject !== "object" || subject === null || Array.isArray(subject)) return null;
    return { connectionId: event.connection_id, connectorType: event.connector_type, eventType: event.event_type,
      subject: subject as Record<string, unknown> };
  }

  /** The provisioning consumer started the run's loop: mark it running and settle its entry. */
  runProvisioned(input: AutomationRunRequest): void {
    const request = parseRpcInput(AutomationRunRequestSchema, input, "run_provisioned");
    this.assertSidekick(request.workspaceId, request.automationId);
    const now = Date.now();
    this.storage.transactionSync(() => {
      this.sql.exec(
        `UPDATE sidekick_runs SET state = 'running', started_at = ?, updated_at = ?
          WHERE sidekick_id = ? AND run_id = ? AND state = 'pending'`,
        now, now, this.sidekickId, request.runId,
      );
      this.host.alarms.cancel(AUTOMATION_RUN_ALARM_KIND, sidekickAlarmKey(this.sidekickId, request.runId));
    });
  }

  private async prepareMemoryTables(row: HostedSidekickRow, definitionRevision: number, definition: AutomationDraft) {
    const scopeId = first(this.sql.exec<{ memory_scope_id: string }>(
      `SELECT memory_scope_id FROM memory_scopes WHERE workspace_id = ? AND kind = 'sidekick' AND owner_id = ?`,
      row.workspace_id, this.sidekickId,
    ))?.memory_scope_id ?? uuidV7();
    const tables = await prepareAutomationMemoryTables({
      workspaceId: row.workspace_id, automationId: this.sidekickId,
      definitionRevision, runAsUserId: row.run_as_user_id,
      memoryScopeId: scopeId, tables: definition.triggers.length > 0 ? definition.memoryTables : [],
    });
    return { scopeId, tables };
  }

  private commitMemoryTables(
    row: HostedSidekickRow,
    { scopeId, tables }: { scopeId: string; tables: PreparedAutomationMemoryTable[] },
    now: number,
  ): void {
    if (tables.length > 0) {
      const scope = ensureWorkspaceMemoryScope(this.storage, {
        workspaceId: row.workspace_id, proposedScopeId: scopeId, kind: "sidekick", ownerId: this.sidekickId,
        at: new Date(now).toISOString(),
      });
      if (scope.memoryScopeId !== scopeId) {
        throw new ApiError(409, "sidekick_memory_scope_changed", "The Sidekick's memory scope changed while saving; retry publication.");
      }
      for (const [index, { request: table, legacyInputHash }] of tables.entries()) {
        let outcome = createWorkspaceMemoryTable(this.storage, table);
        if (outcome.outcome === "receipt_mismatch") outcome = createWorkspaceMemoryTable(this.storage, {
          ...table, mutation: { ...table.mutation, inputHash: legacyInputHash },
        });
        automationMemoryTableResult(outcome, table, index);
      }
    }
  }

  /**
   * Materialize the memory tables an accepted revision declares. A revision
   * that is no longer the accepted one owes nothing, so an older publish never
   * acts after a newer one.
   */
  private async materializeMemoryTables(definitionRevision: number): Promise<void> {
    const row = this.row();
    if (!row || row.lifecycle === "deleted" || row.accepted_definition_revision !== definitionRevision) {
      this.host.alarms.cancel(SIDEKICK_MEMORY_TABLES_ALARM_KIND, sidekickAlarmKey(this.sidekickId, String(definitionRevision)));
      return;
    }
    const revision = this.revision(definitionRevision);
    if (!revision) throw new Error("sidekick_accepted_revision_missing");
    const definition = AutomationDraftSchema.parse(JSON.parse(revision.definition_json));
    const memory = await this.prepareMemoryTables(row, definitionRevision, definition);
    this.storage.transactionSync(() => {
      const current = this.row();
      if (current && current.lifecycle !== "deleted" && current.accepted_definition_revision === definitionRevision) {
        this.commitMemoryTables(current, memory, Date.now());
      }
      this.host.alarms.cancel(SIDEKICK_MEMORY_TABLES_ALARM_KIND, sidekickAlarmKey(this.sidekickId, String(definitionRevision)));
    });
  }

  // ---------------------------------------------------------------------------
  // Lifecycle helpers, each inside the caller's transaction.
  // ---------------------------------------------------------------------------

  private archive(now: number): void {
    this.stopOpenRuns(now);
    this.cancelSidekickAlarms();
    this.sql.exec(
      `UPDATE automation_directory
          SET lifecycle = 'deleted', paused_by = NULL, stop_generation = stop_generation + 1, updated_at = ?
        WHERE automation_id = ?`,
      now, this.sidekickId,
    );
    this.touchDirectory(now, this.writeRegistrations([]));
  }

  private pauseByPerson(now: number): void {
    this.stopOpenRuns(now);
    this.cancelSidekickAlarms();
    this.sql.exec(
      `UPDATE automation_directory
          SET lifecycle = 'paused', paused_by = 'person', stop_generation = stop_generation + 1, updated_at = ?
        WHERE automation_id = ?`,
      now, this.sidekickId,
    );
    this.touchDirectory(now, this.writeRegistrations([]));
  }

  /** Returns the registrations it restored, for the caller's post-commit step. */
  private resumeFromPause(now: number): unknown[] {
    // Each schedule's next instant is computed here (a calendar rule needs
    // the recurrence library), then written in one statement.
    const due = this.schedules().map((schedule) => ({
      id: schedule.schedule_id, dueAt: scheduleDueAfter(schedule.schedule_kind, schedule.definition_json, now),
    }));
    this.sql.exec(
      `UPDATE sidekick_schedules
          SET next_due_at = due.value ->> '$.dueAt', updated_at = ?1
         FROM json_each(?3) due
        WHERE sidekick_schedules.sidekick_id = ?2 AND sidekick_schedules.schedule_id = due.value ->> '$.id'`,
      now, this.sidekickId, JSON.stringify(due),
    );
    this.scheduleEntries(due, now);
    // Resuming is a person's act: a Sidekick that had stopped for want of a
    // delegate runs from here on as itself (`admitOccurrence`).
    const resumed = first(this.sql.exec<{ evaluator_projection_json: string }>(
      `UPDATE automation_directory SET lifecycle = 'active', paused_by = NULL, updated_at = ?,
              delegation_attention_code = CASE WHEN delegation_attention_code = 'no_eligible_delegate' THEN NULL
                                               ELSE delegation_attention_code END
        WHERE automation_id = ? RETURNING evaluator_projection_json`,
      now, this.sidekickId,
    ));
    if (!resumed) throw new Error("sidekick_missing");
    // The pause cancelled the review entry. A request still owed to the wizard
    // is sent again now; otherwise finishes counted before the pause still count.
    if (this.pendingReview()) this.scheduleReview(now, now);
    else this.armReviewIfDue(now);
    const evaluators = JSON.parse(resumed.evaluator_projection_json) as unknown[];
    this.touchDirectory(now, this.writeRegistrations(evaluators));
    this.scheduleSourceReconciliation();
    return evaluators;
  }

  /**
   * Stop this Sidekick's open runs. The caller moves `stop_generation` in the
   * same transaction, in the update that changes the lifecycle, so no
   * continuation can be approved between the two and read the old count with
   * the new stop.
   */
  private stopOpenRuns(now: number): void {
    // A stopped run no longer waits: its Needs input rows read as seen.
    for (const userId of waitingRunActivityRecipients(this.sql, this.sidekickId)) this.host.noteActivityChanged(userId);
    this.sql.exec(
      `UPDATE sidekick_runs SET state = 'stopped', completed_at = ?, updated_at = ?
        WHERE sidekick_id = ? AND state IN ('pending', 'running', 'needs_input')`,
      now, now, this.sidekickId,
    );
  }

  /**
   * Cancel this Sidekick's schedule and run-start entries, and no other
   * Sidekick's: every entry key starts with the Sidekick's id.
   */
  private cancelSidekickAlarms(): void {
    this.host.alarms.cancelByKeyPrefix(
      [AUTOMATION_SCHEDULE_ALARM_KIND, AUTOMATION_RUN_ALARM_KIND, SIDEKICK_DELEGATION_SOURCES_ALARM_KIND, SIDEKICK_REVIEW_ALARM_KIND],
      sidekickAlarmKey(this.sidekickId, ""),
    );
  }

  /** The schedules of a newly accepted revision, and their entries, replacing the last ones. */
  private replaceSchedules(definitionRevision: number, schedules: readonly PreparedSchedule[], paused: boolean, now: number): void {
    this.host.alarms.cancelByKeyPrefix([AUTOMATION_SCHEDULE_ALARM_KIND], sidekickAlarmKey(this.sidekickId, ""));
    this.sql.exec(`DELETE FROM sidekick_schedules WHERE sidekick_id = ?`, this.sidekickId);
    this.sql.exec(
      `INSERT INTO sidekick_schedules
         (sidekick_id, schedule_id, definition_revision, schedule_kind, definition_json, next_due_at, updated_at)
       SELECT ?1, schedule.value ->> '$.id', ?2, schedule.value ->> '$.kind', schedule.value ->> '$.definition',
              schedule.value ->> '$.nextDueAt', ?3
         FROM json_each(?4) schedule`,
      this.sidekickId, definitionRevision, now,
      JSON.stringify(schedules.map((schedule) => ({ ...schedule, definition: JSON.stringify(schedule.definition) }))),
    );
    if (!paused) this.scheduleEntries(schedules.map((schedule) => ({ id: schedule.id, dueAt: schedule.nextDueAt })), now);
  }

  /** Arm one schedule entry per due schedule. The store writes one row per entry; there is no set form of it. */
  private scheduleEntries(entries: readonly { id: string; dueAt: number | null }[], now: number): void {
    for (const entry of entries) {
      if (entry.dueAt === null) continue;
      this.host.alarms.schedule({
        kind: AUTOMATION_SCHEDULE_ALARM_KIND, key: sidekickAlarmKey(this.sidekickId, entry.id), dueAt: entry.dueAt,
      }, now);
    }
  }

  /**
   * Replace this Sidekick's registrations and return the event sequence they
   * take effect after; the caller's `touchDirectory` records it on the row.
   */
  private writeRegistrations(evaluators: readonly unknown[]): number {
    return this.host.writeRegistrations(this.sidekickId, evaluators);
  }

  /** Host-owned invalidations use the same durable source refresh as self-service. */
  scheduleSourceReconciliation(): void {
    queueSidekickSourceReconciliation(this.storage, this.sidekickId);
  }

  private async reconcileSourceRegistrations(): Promise<void> {
    const initial = this.row();
    if (!initial || initial.lifecycle !== "active") return;
    const sources = await this.eligibleSources();
    const expanded = this.storage.transactionSync(() => {
      const current = this.row();
      if (!current || current.lifecycle !== "active" || current.accepted_definition_revision !== initial.accepted_definition_revision) return null;
      const configured = z.array(ExternalEventEvaluatorV1Schema).parse(JSON.parse(current.evaluator_projection_json));
      const evaluators = sidekickSourceRegistrations({ storage: this.storage, workspaceId: current.workspace_id,
        sidekickId: this.sidekickId, registry: connectorRegistryForEnv(this.env),
        sources, evaluators: configured });
      this.host.reconcileRegistrations(this.sidekickId, evaluators);
      const covered = new Set(evaluators.map((evaluator) => evaluator.sourceEvaluatorId ?? evaluator.evaluatorId));
      if (configured.some((evaluator) => !covered.has(evaluator.evaluatorId))) {
        if (current.delegation_attention_code !== "permission_report_unavailable") this.noteDelegationAttention("event_no_eligible_delegate");
      } else if (current.delegation_attention_code === "event_no_eligible_delegate") {
        this.noteDelegationAttention(null);
      }
      return evaluators;
    });
    if (expanded) await this.host.afterRegistrations(this.sidekickId, initial.accepted_definition_revision, expanded);
  }

  /**
   * Everything applying a revision needs from outside: which connection each
   * selected plugin binds to, the registrations the Organization will match
   * on, and the schedules with their first due instants. Every registration
   * is parsed against the shape the Organization stores, here, so a refusal
   * names its field before anything is written.
   */
  private async prepareApplication(
    row: HostedSidekickRow,
    revision: RevisionRow,
    definition: AutomationDraft,
    actorUserId: string,
  ): Promise<{
    selections: ReturnType<typeof automationAcceptanceSelections>;
    connectorBindings: Record<string, string>;
    evaluators: unknown[];
    schedules: PreparedSchedule[];
  }> {
    const selections = automationAcceptanceSelections(definition);
    const selectedPluginIds = [...new Set([
      ...selections.defaultPluginIds,
      ...Object.values(selections.activitySourcePluginIds),
    ])];
    // A person's connection can be configured by them, or by a manager once
    // that person let its events in. Delegation is not asked: it lends
    // accounts to tools, not events to triggers.
    const sourced = new Set((await this.eligibleSources()).map((source) => source.connectionId));
    const existingBindings = JSON.parse(row.connector_bindings_json) as Record<string, string>;
    // This Organization's own rows, read with `sql.exec` rather than the
    // runtime database adapter, which parses each statement and does a
    // request's bookkeeping that an in-object read does not need.
    const connections = selectedPluginIds.length === 0 ? [] : this.sql.exec<{
      id: string; connector_type: string; scope: string; owner_user_id: string | null;
      model_plugin_id: string; display_name: string; status: string; config_json: string | null; granted_scopes_json: string;
    }>(
      `SELECT id, connector_type, scope, owner_user_id, model_plugin_id, display_name, status, config_json, granted_scopes_json
         FROM connector_connections WHERE workspace_id = ? AND status <> 'disabled' ORDER BY id`,
      row.workspace_id,
    ).toArray();
    const connectionsByPlugin = new Map(connections.filter((connection) => connection.scope === "workspace"
      || connection.owner_user_id === actorUserId || sourced.has(connection.id)
      || Object.values(existingBindings).includes(connection.id)).flatMap((connection) => connectorPluginBindingViews(
      connection.connector_type, connection.model_plugin_id, JSON.parse(connection.granted_scopes_json) as string[], connection.display_name,
    ).map((view) => [view.modelPluginId, { ...connection, grantedScopes: view.grantedScopes }] as const)));
    const connectorBindings: Record<string, string> = {};
    for (const pluginId of selectedPluginIds) {
      const connection = connectionsByPlugin.get(pluginId);
      if (!connection) throw new ApiError(422, "sidekick_plugin_unavailable", `No connection is available for ${pluginId}`);
      // Binding records configured work, not permission for its events. Keep an
      // existing source while its person is unavailable; admission checks it.
      connectorBindings[pluginId] = connection.id;
    }

    const registry = connectorRegistryForEnv(this.env);
    // The drafting tool's normalization, so a revision written before it
    // existed is read the same way.
    const rules = AutomationSetEvaluatorRulesInputV1Schema.parse(withoutUnusableAutomationResourceIds(
      revision.evaluator_rules_json ? JSON.parse(revision.evaluator_rules_json) : { schemaVersion: 1, evaluators: [] },
      (pluginId) => {
        const connection = connectionsByPlugin.get(pluginId);
        return connection
          ? connectorActivityTriggerDescriptors(
            registry.get(connection.connector_type),
            connection.config_json,
            storedConnectionScope(connection.scope),
            connection.grantedScopes,
          )
          : undefined;
      },
    ));
    const blocker = automationDraftAcceptanceBlocker(definition, rules);
    if (blocker) throw new ApiError(422, blocker, "The Sidekick's definition cannot be applied");
    const selectedByBinding = new Map(Object.entries(selections.activitySourcePluginIds));
    const inspectedPlugins = new Map<string, {
      pluginId: string;
      activityTriggers: ReturnType<typeof registry.get>["manifest"]["activityTriggers"];
      eventFamilies: Record<string, string[]>;
    }>();
    for (const evaluator of rules.evaluators) {
      const connection = connectionsByPlugin.get(evaluator.source.suggestedSourcePluginId);
      if (!connection) throw new ApiError(422, "sidekick_plugin_unavailable", "An evaluator names a plugin with no connection");
      const descriptors = connectorActivityTriggerDescriptors(
        registry.get(connection.connector_type),
        connection.config_json,
        storedConnectionScope(connection.scope),
        connection.grantedScopes,
      );
      const eventFamilies: Record<string, string[]> = {};
      for (const descriptor of descriptors) {
        for (const family of descriptor.eventFamilies) {
          eventFamilies[family] = [...(eventFamilies[family] ?? []), descriptor.eventType];
        }
      }
      inspectedPlugins.set(evaluator.source.suggestedSourcePluginId, {
        pluginId: evaluator.source.suggestedSourcePluginId,
        activityTriggers: descriptors,
        eventFamilies,
      });
    }
    const referencedPersonIds = new Set<string>();
    for (const evaluator of rules.evaluators) {
      if (evaluator.when.kind !== "all") continue;
      for (const leaf of evaluator.when.allOf) {
        if (leaf.kind !== "person_id" && leaf.kind !== "person_id_array") continue;
        for (const value of Array.isArray(leaf.value) ? leaf.value : [leaf.value]) referencedPersonIds.add(value);
      }
    }
    const resolvedPersonIds = new Set<string>();
    if (referencedPersonIds.size > 0) {
      const ids = [...referencedPersonIds];
      const members = await this.env.DB.prepare(
        `SELECT user_id FROM workspace_members
          WHERE workspace_id = ? AND status = 'active'
            AND user_id IN (${ids.map(() => "?").join(",")})`,
      ).bind(row.workspace_id, ...ids).all<{ user_id: string }>();
      for (const member of members.results ?? []) resolvedPersonIds.add(member.user_id);
      if (resolvedPersonIds.size !== referencedPersonIds.size) {
        throw new ApiError(422, "sidekick_person_not_found", "An evaluator names a person who is not in the workspace");
      }
    }
    const referencedResources = new Map<string, { pluginId: string; sourceBindingKey: string; resourceType: string }>();
    // Every resource the evaluators watch, in one read.
    const resourceIds = [...new Set(rules.evaluators.flatMap((evaluator) => evaluator.source.resourceId ? [evaluator.source.resourceId] : []))];
    const resources = new Map(resourceIds.length === 0 ? [] : this.sql.exec<{
      id: string; connection_id: string | null; resource_type: string;
    }>(
      `SELECT id, connection_id, resource_type FROM resources
        WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))`,
      row.workspace_id, JSON.stringify(resourceIds),
    ).toArray().map((resource) => [resource.id, resource]));
    for (const evaluator of rules.evaluators) {
      if (!evaluator.source.resourceId) continue;
      const selectedPluginId = selectedByBinding.get(evaluator.source.sourceBindingKey);
      const selectedConnection = selectedPluginId ? connectionsByPlugin.get(selectedPluginId) : undefined;
      const resource = resources.get(evaluator.source.resourceId);
      if (!resource || resource.connection_id !== selectedConnection?.id || !selectedPluginId) {
        throw new ApiError(422, "sidekick_resource_not_found", "An evaluator names a resource this Sidekick cannot watch");
      }
      referencedResources.set(resource.id, {
        pluginId: evaluator.source.suggestedSourcePluginId,
        sourceBindingKey: evaluator.source.sourceBindingKey,
        resourceType: resource.resource_type,
      });
    }
    const externalTriggers = definition.triggers.filter(isExternalEventTrigger);
    const validated = externalTriggers.length === 0
      ? []
      : validateDraftEvaluatorRules(rules, { inspectedPlugins, personIds: resolvedPersonIds, resources: referencedResources });
    const evaluators = validated.flatMap(({ evaluator, expandedEventTypes }) => {
      const pluginId = selectedByBinding.get(evaluator.source.sourceBindingKey)!;
      const connection = connectionsByPlugin.get(pluginId)!;
      return expandedEventTypes.map((eventType) => ({
        evaluatorId: uuidV7(),
        source: {
          connectorType: connection.connector_type,
          connectionId: connection.id,
          eventType,
          ...(evaluator.source.resourceId ? { resourceId: evaluator.source.resourceId } : {}),
        },
        when: evaluator.when,
      }));
    });
    // The shape the Organization stores, checked before the transaction so a
    // refusal names the field that failed rather than aborting a write.
    const checked = ExternalEventRegistrationProjectionV1Schema.safeParse({
      schemaVersion: 1,
      workspaceId: row.workspace_id,
      destination: { kind: "automation", automationId: row.automation_id },
      evaluators,
    });
    if (!checked.success) {
      throw new ApiError(422, zodDiagnosticCode(checked.error, "sidekick_registration") ?? "sidekick_registration_invalid",
        "A trigger of this Sidekick cannot be registered");
    }

    const now = Date.now();
    const needsDefaultTimezone = definition.triggers.some(
      (trigger) => trigger.type === "calendar" && trigger.timezone === null,
    );
    const timezone = needsDefaultTimezone ? await this.defaultTimezone(row) : "UTC";
    const schedules: PreparedSchedule[] = [];
    for (const trigger of definition.triggers) {
      if (trigger.type === "interval") {
        schedules.push({
          id: uuidV7(),
          kind: "interval",
          definition: { intervalSeconds: trigger.intervalSeconds, acceptedAt: now },
          nextDueAt: now + trigger.intervalSeconds * 1_000,
        });
        continue;
      }
      if (trigger.type !== "calendar") continue;
      const effectiveTimezone = trigger.timezone ?? timezone;
      const next = nextRRuleOccurrence(trigger.rrule, effectiveTimezone, new Date(now), new Date(now));
      if (!next) throw new ApiError(422, "sidekick_recurrence_has_no_future", "The schedule never occurs again");
      schedules.push({
        id: uuidV7(),
        kind: "calendar",
        definition: { rrule: trigger.rrule, timezone: effectiveTimezone, acceptedAt: now },
        nextDueAt: next.getTime(),
      });
    }
    return { selections, connectorBindings, evaluators, schedules };
  }

  private async defaultTimezone(row: HostedSidekickRow): Promise<string> {
    const stored = row.scope === "personal"
      ? await this.env.DB.prepare(`SELECT timezone FROM users WHERE id = ?`).bind(row.run_as_user_id)
        .first<{ timezone: string | null }>()
      : await this.env.DB.prepare(`SELECT timezone FROM workspaces WHERE id = ?`).bind(row.workspace_id)
        .first<{ timezone: string | null }>();
    const timezone = stored?.timezone ?? "UTC";
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
    } catch {
      throw new ApiError(422, "sidekick_timezone_invalid", "The schedule's timezone is not valid");
    }
    return timezone;
  }

  // ---------------------------------------------------------------------------
  // Reads and the directory.
  // ---------------------------------------------------------------------------

  /**
   * The Sidekick's row. `region` is set on every row a hosted Sidekick wrote;
   * a row without it is one a retired Organization never imported, and reads
   * as no Sidekick to everything but `remove`.
   */
  row(): HostedSidekickRow | null {
    const row = first(this.sql.exec<HostedSidekickRow>(
      `SELECT * FROM automation_directory WHERE automation_id = ? AND region IS NOT NULL`, this.sidekickId,
    ));
    return row;
  }

  /**
   * The row as stored, imported or not. A never-imported row holds only what
   * the directory projection carried (most hosted columns are NULL), so read
   * nothing from it but who may manage it and its lifecycle.
   */
  private storedRow(): HostedSidekickRow | null {
    return first(this.sql.exec<HostedSidekickRow>(
      `SELECT * FROM automation_directory WHERE automation_id = ?`, this.sidekickId,
    ));
  }

  private assertSidekick(workspaceId: string, automationId: string): HostedSidekickRow {
    return this.assertIdentity(this.row(), workspaceId, automationId);
  }

  private assertIdentity<T extends HostedSidekickRow>(row: T | null, workspaceId: string, automationId: string): T {
    if (!row) throw new ApiError(404, "sidekick_not_found", "This Sidekick does not exist");
    if (row.workspace_id !== workspaceId || row.automation_id !== automationId) {
      throw new Error("sidekick_identity_mismatch");
    }
    return row;
  }

  /** The Sidekick with its accepted revision's definition, in one read; `accepted_definition_json` is null with none. */
  private withAccepted(): (HostedSidekickRow & { accepted_definition_json: string | null }) | null {
    return first(this.sql.exec<HostedSidekickRow & { accepted_definition_json: string | null }>(
      `SELECT directory.*, revision.definition_json AS accepted_definition_json
         FROM automation_directory directory
         LEFT JOIN sidekick_revisions revision
           ON revision.sidekick_id = directory.automation_id
          AND revision.definition_revision = directory.accepted_definition_revision
        WHERE directory.automation_id = ? AND directory.region IS NOT NULL`,
      this.sidekickId,
    ));
  }

  private assertRunView(view: RunView | null, workspaceId: string, automationId: string): RunView {
    if (!view) throw new ApiError(404, "sidekick_not_found", "This Sidekick does not exist");
    this.assertIdentity(view.sidekick, workspaceId, automationId);
    return view;
  }

  /**
   * The Sidekick, one of its runs and a revision of its definition, in one
   * read: `definitionRevision` when given, else the run's own. `null` when
   * the Sidekick does not exist; `run` is null when the run does not.
   */
  private runView(runId: string, definitionRevision: number | null = null): RunView | null {
    const row = first(this.sql.exec<HostedSidekickRow & { run: string | null; revision: string | null }>(
      `SELECT directory.*,
              CASE WHEN run.run_id IS NULL THEN NULL ELSE json_object(
                'run_id', run.run_id, 'occurrence_key', run.occurrence_key, 'trigger_json', run.trigger_json,
                'definition_revision', run.definition_revision, 'harness_run_id', run.harness_run_id,
                'state', run.state, 'summary', run.summary, 'opening_json', run.opening_json,
                'run_as_user_id', run.run_as_user_id, 'coordinator_user_id', run.coordinator_user_id,
                'requester_user_id', run.requester_user_id, 'created_at', run.created_at,
                'started_at', run.started_at, 'completed_at', run.completed_at, 'updated_at', run.updated_at
              ) END AS run,
              CASE WHEN revision.definition_revision IS NULL THEN NULL ELSE json_object(
                'definition_revision', revision.definition_revision, 'definition_json', revision.definition_json
              ) END AS revision
         FROM automation_directory directory
         LEFT JOIN sidekick_runs run ON run.sidekick_id = directory.automation_id AND run.run_id = ?2
         LEFT JOIN sidekick_revisions revision
           ON revision.sidekick_id = directory.automation_id
          AND revision.definition_revision = COALESCE(?3, run.definition_revision)
        WHERE directory.automation_id = ?1 AND directory.region IS NOT NULL`,
      this.sidekickId, runId, definitionRevision,
    ));
    if (!row) return null;
    const { run, revision, ...sidekick } = row;
    return {
      sidekick: sidekick as HostedSidekickRow,
      run: run === null ? null : JSON.parse(run) as RunRow,
      revision: revision === null ? null : JSON.parse(revision) as RunView["revision"],
    };
  }

  private revision(definitionRevision: number): RevisionRow | null {
    if (definitionRevision <= 0) return null;
    return first(this.sql.exec<RevisionRow>(
      `SELECT definition_revision, definition_json, evaluator_rules_json, ready, created_at
         FROM sidekick_revisions WHERE sidekick_id = ? AND definition_revision = ?`,
      this.sidekickId, definitionRevision,
    ));
  }

  private schedules(): ScheduleRow[] {
    return this.sql.exec<ScheduleRow>(
      `SELECT schedule_id, schedule_kind, definition_json, next_due_at FROM sidekick_schedules
        WHERE sidekick_id = ? ORDER BY schedule_id`,
      this.sidekickId,
    ).toArray();
  }

  private runState(runId: string): RunState | null {
    return first(this.sql.exec<{ state: RunState }>(
      `SELECT state FROM sidekick_runs WHERE sidekick_id = ? AND run_id = ?`, this.sidekickId, runId,
    ))?.state ?? null;
  }

  /**
   * Who may change a Sidekick (`sidekickManages`): its author, the person it
   * runs as, an Organization one's owners and administrators, and everyone
   * the Canvas whose Chat made it admits.
   */
  private async assertManager(row: HostedSidekickRow, actor: AutomationActor): Promise<void> {
    if (!await this.managerAllows(row, actor)) throw forbidden();
  }

  private async managerAllows(row: HostedSidekickRow, actor: AutomationActor): Promise<boolean> {
    return sidekickManages(row, actor, this.sql);
  }

  /** The management API's read check (`sidekickReader`). */
  private async assertReader(row: HostedSidekickRow, actor: AutomationActor): Promise<void> {
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    if (sidekickReaderAllows(row, { userId: actor.userId, actorRole: actor.actorRole ?? null }, this.sql)) return;
    throw new ApiError(404, "sidekick_not_found", "This Sidekick does not exist");
  }

  /** The detail as this reader sees it. */
  async detail(): Promise<AutomationDetail> {
    // The row with both revisions and its last run in one read; the recent
    // runs are the second. `next_run_at` is kept by `touchDirectory`.
    const row = first(this.sql.exec<HostedSidekickRow & {
      next_run_at: number | null; current_definition_json: string | null;
      accepted_definition_json: string | null; last_run_at: number | null;
    }>(
      `SELECT directory.*, current.definition_json AS current_definition_json,
              accepted.definition_json AS accepted_definition_json,
              (SELECT MAX(created_at) FROM sidekick_runs WHERE sidekick_id = directory.automation_id) AS last_run_at
         FROM automation_directory directory
         LEFT JOIN sidekick_revisions current
           ON current.sidekick_id = directory.automation_id
          AND current.definition_revision = directory.current_definition_revision
         LEFT JOIN sidekick_revisions accepted
           ON accepted.sidekick_id = directory.automation_id
          AND accepted.definition_revision = directory.accepted_definition_revision
        WHERE directory.automation_id = ? AND directory.region IS NOT NULL`,
      this.sidekickId,
    ));
    if (!row) throw new ApiError(404, "sidekick_not_found", "This Sidekick does not exist");
    if (row.lifecycle === "deleted") throw new ApiError(404, "sidekick_not_found", "This Sidekick was archived");
    const acceptedDefinition = row.accepted_definition_json
      ? AutomationDraftSchema.parse(JSON.parse(row.accepted_definition_json))
      : null;
    const sharedWithUserIds = this.sql.exec<{ user_id: string }>(
      `SELECT user_id FROM sidekick_audience WHERE sidekick_id = ? ORDER BY added_at, user_id`, this.sidekickId,
    ).toArray().map((shared) => shared.user_id);
    return AutomationDetailSchema.parse({
      id: row.automation_id,
      ...(row.appearance_json ? { appearance: WorkstreamAppearanceSchema.parse(JSON.parse(row.appearance_json)) } : {}),
      name: row.title || "New Sidekick",
      loadable: row.loadable === 1,
      description: row.description,
      scope: row.scope,
      status: row.lifecycle,
      nextRunAt: iso(row.lifecycle === "active" ? row.next_run_at : null),
      lastRunAt: iso(row.last_run_at),
      updatedAt: iso(row.updated_at),
      lifecycle: row.lifecycle,
      authorUserId: row.author_user_id,
      runAsUserId: row.run_as_user_id,
      madeInCanvasId: first(this.sql.exec<{ parent_id: string }>(
        `SELECT parent_id FROM sidekick_conversation_attachments
          WHERE automation_id = ? AND parent_kind = 'canvas' AND substream_id = '0' AND made_here = 1`, this.sidekickId,
      ))?.parent_id ?? null,
      delegationAttention: row.delegation_attention_code === null ? null : {
        code: SidekickDelegationAttentionCodeSchema.parse(row.delegation_attention_code),
        message: SIDEKICK_DELEGATION_ATTENTION_MESSAGES[SidekickDelegationAttentionCodeSchema.parse(row.delegation_attention_code)],
      },
      currentDefinition: row.current_definition_json ? JSON.parse(row.current_definition_json) : null,
      currentDefinitionRevision: row.current_definition_revision,
      acceptedDefinitionRevision: row.accepted_definition_revision,
      runnable: acceptedDefinition !== null
        && (acceptedDefinition.triggers.length > 0),
      connectorBindings: JSON.parse(row.connector_bindings_json),
      recentRuns: this.runSummaries(20),
      audience: sharedWithUserIds.length > 0 ? "people" : row.scope === "workspace" ? "workspace" : "personal",
      sharedWithUserIds,
    });
  }

  private runSummaries(limit: number): AutomationRun[] {
    return this.runSummaryRows(limit).map((run) => this.runSummary(run));
  }

  private runSummaryRows(limit: number, before?: AutomationRunListRequest["before"]) {
    return this.sql.exec<RunRow>(
      `SELECT run_id, trigger_json, definition_revision, state, summary, coordinator_user_id,
              created_at, started_at, completed_at
         FROM sidekick_runs WHERE sidekick_id = ?
         ${before ? "AND (created_at < ? OR (created_at = ? AND run_id > ?))" : ""}
         ORDER BY created_at DESC, run_id LIMIT ?`,
      this.sidekickId, ...(before ? [before.createdAt, before.createdAt, before.runId] : []), limit,
    ).toArray();
  }

  private runSummary(run: RunRow): AutomationRun {
    const trigger = storedRunTrigger(run.trigger_json);
    return AutomationRunSchema.parse({
      id: run.run_id,
      automationId: this.sidekickId,
      coordinatorUserId: run.coordinator_user_id,
      triggerType: trigger.kind,
      plannedFor: trigger.kind === "schedule" ? iso(trigger.plannedFor) : null,
      startedAt: iso(run.started_at),
      completedAt: iso(run.completed_at),
      status: run.state,
      resultSummary: run.summary,
      createdAt: iso(run.created_at),
    });
  }

  /**
   * The directory columns that are derived rather than written: the version
   * every reader of this row keys its change on, the next run, and when the
   * row last moved. Inside the caller's transaction; the sidebar learns from
   * the host.
   */
  private touchDirectory(now: number, effectiveAfterEventSequence?: number): void {
    const touched = first(this.sql.exec<{ lifecycle: Lifecycle }>(
      `UPDATE automation_directory
          SET source_version = source_version + 1, payload_hash = 'hosted', projected_at = ?1,
              next_run_at = CASE WHEN lifecycle = 'active' THEN (
                SELECT MIN(next_due_at) FROM sidekick_schedules WHERE sidekick_id = ?2
              ) END,
              effective_after_event_sequence = COALESCE(?3, effective_after_event_sequence)
        WHERE automation_id = ?2
        RETURNING lifecycle`,
      now, this.sidekickId, effectiveAfterEventSequence ?? null,
    ));
    if (!touched) throw new Error("sidekick_missing");
    this.host.noteDirectoryChanged(this.sidekickId, touched.lifecycle === "deleted", now);
    // A Canvas it writes admits whoever the Sidekick admits, so a change to
    // any input of that rule (an audience change, an archive or restore, an
    // executor change) moves those Canvases on every open list now, not at
    // reconnect. Read here, once, so every writer of the row is covered.
    const readers = first(this.sql.exec<{ readers: string }>(
      `SELECT directory.scope || '|' || directory.lifecycle || '|' || COALESCE(directory.run_as_user_id, '') || '|'
              || COALESCE((SELECT group_concat(user_id, ',') FROM (
                   SELECT user_id FROM sidekick_audience WHERE sidekick_id = ?1 ORDER BY user_id)), '') AS readers
         FROM automation_directory directory
        WHERE directory.automation_id = ?1
          AND EXISTS (SELECT 1 FROM canvas_directory WHERE writer_sidekick_id = ?1)`,
      this.sidekickId,
    ));
    if (readers) this.host.noteWriterReaders(this.sidekickId, readers.readers);
    // A Canvas it is attached to shows its name, state, mark and triggers, on its card
    // and in its menu. Read here for the reason above; the host pushes the
    // Canvas list only when these differ from what it last saw, so a run's
    // own touches cost nothing.
    const face = first(this.sql.exec<{ face: string; trigger_kinds: string }>(
      `SELECT directory.title || '|' || directory.lifecycle || '|' || COALESCE(directory.appearance_json, '') AS face,
              ${AUTOMATION_TRIGGER_KINDS_SQL}
         FROM automation_directory directory
        WHERE directory.automation_id = ?1
          AND EXISTS (SELECT 1 FROM sidekick_conversation_attachments
                       WHERE automation_id = ?1 AND parent_kind = 'canvas' AND substream_id = '0')`,
      this.sidekickId,
    ));
    if (face) this.host.noteAttachedSidekickFace(this.sidekickId, JSON.stringify(face));
  }
}

/** For a reader that has a stored entry in hand: which Sidekick it names, if any. */
export function hostedSidekickAlarmTarget(alarm: ScheduledAlarm): { sidekickId: string; key: string } | null {
  if (!HOSTED_SIDEKICK_ALARM_KINDS.has(alarm.kind)) return null;
  return parseSidekickAlarmKey(alarm.key);
}

/**
 * Whether every asked event type can arrive: each needs a connection that
 * carries it, and one that works. One with no carrier reads `not_connected`;
 * one carried only by lapsed sign-ins reads `reconnect_required`. A
 * connection in `error` counts as working: reconnecting is not its fix.
 */
function sourceCoverage(connections: readonly { status: string; eventTypes: readonly string[] }[],
  eventTypes: readonly string[]): SidekickSourceConnectionState {
  let lapsed = false;
  for (const eventType of eventTypes) {
    const carriers = connections.filter((connection) => connection.eventTypes.includes(eventType));
    if (carriers.length === 0) return "not_connected";
    if (carriers.every((connection) => connection.status === "needs_reconnect")) lapsed = true;
  }
  return lapsed ? "reconnect_required" : "connected";
}

/** A connection's stored grants; a row that does not parse grants nothing, rather than failing every request view. */
function grantedScopes(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    return [];
  }
}

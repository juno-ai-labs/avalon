import { ArtifactSidekickInvocationSchema, type ArtifactSidekickInvocation } from "@rally/contracts";
import { artifactSidekickBinding } from "./artifact-sidekick-bindings";
import { ArtifactHostnameStubSchema } from '@rally/contracts';
import { CANVAS_ARTIFACT_ACCESS_ALARM, canvasArtifactAccessSnapshot, canvasArtifactAccessForReader, canvasArtifactTargets, canvasArtifactFile } from './canvas-artifact-access';
import { ArtifactAccessMessageSchema } from '@rally/contracts/artifact-access';
import { CANVAS_SHARE_FEDERATION_ALARM, guestSharedCanvases } from './canvas-share-federation';
import type { SharedCanvasesRefreshMessage } from '@rally/contracts/canvas-share-federation';

import {
  automationSummary,
  AUTOMATION_AUDIENCE_SQL,
  AUTOMATION_VIEWER_JOINS,
  SIDEBAR_SIDEKICK_LISTED_SQL,
  AUTOMATION_RUN_STATE_JOINS,
  AUTOMATION_RUN_STATE_SQL,
  AUTOMATION_RUNNING_SQL,
  AUTOMATION_SCHEDULE_TIME_ZONE_SQL,
  AUTOMATION_TRIGGER_KINDS_SQL,
  AUTOMATION_VIEWER_SQL,
  type AutomationDirectoryRow,
  type InvalidAppearanceReport,
} from "./sidekick-directory-sql";

import { RESOURCE_READ_PROJECTION_SQL } from '../services/resource-read-projection';
import { WorkspaceConversationView } from "./workspace-conversation-view";
import { ConversationViewProjectionSchema } from "./conversation-view-projection";
import { writeConnectorEventPeople, readConnectorEventPeople, copyConnectorEventPeople } from "./connector-event-people";
import { applyScopeGrantDirectory, scopeGrantCandidates, ScopeGrantCandidatesRequestSchema } from "./scope-grant-directory";

import { ParentEffectEnvelopeSchema } from "@rally/contracts/conversation-effects";
import { ConversationEffectEnvelopeSchema, type ConversationEffectEnvelope } from "@rally/contracts/conversation-effects";
import type {
  ConversationParentAuthorityRequest,
  ConversationParentAuthorityResult,
  ConversationParentAuthorizeViewerRequest,
  ConversationParentAuthorizeViewerResult,
  ConversationParentListChildrenRequest,
  ConversationParentListChildrenResult,
  ConversationParentReserveChildRequest,
  ConversationParentReserveChildResult,
  ConversationParentTerminalDeadlinesRequest,
  ConversationParentTerminalDeadlinesResult,
} from "@rally/contracts/conversation-parent";

/**
 * One object the retirement walk has to close before this workspace can report
 * complete: a Canvas or a Sidekick. `workspace_retirement_graph`'s CHECK also
 * admits the Thread and Channel kinds, which a graph recorded before migration
 * 141 can still hold.
 */
interface RetirementGraphNode {
  parentKind: RetirementParentKind;
  parentId: string;
}
import {
  SlackIngressQueueMessageSchema,
  WorkspaceSocketClientEventTypeSchema,
  isUnknownSocketEvent,
  safeParseSocketEvent,
  type AutomationDetail,
  type CanvasNoticeChoices,
  type SidekickAttachment,
  type SidekickSkillSource,
} from "@rally/contracts";
import {
  InstallationCreateSchema,
  InstallationReadSchema,
  InstallationBatchReadSchema,
  type InstallationBatchRead,
  InstallationClaimSchema,
  InstallationDeliverySchema,
  InstallationSettleSchema,
  InstallationChangeSchema,
  type InstallationCreate,
  type InstallationClaim,
  type InstallationDelivery,
  type InstallationSettle,
  type InstallationChange,
  InstallationCredentialReplaceSchema,
  InstallationMaintenanceCancelSchema,
  InstallationMaintenanceSchema,
  InstallationRotationPrepareSchema,
  type InstallationCredentialReplace,
  type InstallationMaintenance,
  type InstallationMaintenanceCancel,
  type InstallationRotationPrepare,
} from './connector-installation-protocol';
import { createInstallation, readInstallation, readInstallations, claimInstallation, recordInstallationDelivery, settleInstallation, changeInstallation, cancelInstallationMaintenance, prepareInstallationMaintenance, prepareInstallationRotation, replaceInstallationCredentials } from './connector-installation-storage';
import { applyMeetingRetirementMigrations } from "./meeting-notes-retirement";

import { AgentIdSchema, type AgentId, type RetirementParentKind } from "@rally/contracts";
import { AgentTeamStorage, agentTeamResult, type AgentMessageRoute, type AgentTeamResult } from "./agent-team-storage";
import type { WorkspaceNotificationIntentDelivery } from "./workspace-notification-intent-protocol";
import { readNotificationIntentForDelivery as readStoredPushIntent } from "./workspace-notification-intent-storage";

import {
  ExternalEventEvaluatorV1Schema,
  ExternalEventRegistrationProjectionV1Schema,
  WorkspaceExternalEventDeliveryQueueMessageSchema,
  WorkspaceExternalEventMatchResultSchema,
  asSubstreamId,
  asUserId,
  asWorkspaceId,
  asArtifactId,
  IdSchema,
  ArtifactIdSchema,
  UserIdSchema,
  SubstreamIdSchema,
  WORKSPACE_SOCKET_INVALID_MESSAGE_CODE,
  WORKSPACE_SOCKET_SESSION_INACTIVE_CODE,
  WORKSPACE_SYNC_TOPICS,
  WORKSTREAM_SOCKET_ACCESS_REVOKED_CODE,
  WorkspaceIdSchema,
  WorkspaceAttentionSchema,
  WorkspaceSidebarListEventSchema,
  WorkspaceCanvasListEventSchema,
  SidebarPinOrderRequestSchema,
  WorkspaceActivityListEventSchema,
  WorkspaceSidebarSchema,
  WorkspaceSocketClientEventSchema,
  WorkspacePresenceEventSchema,
  type ResourceHead,
  type WorkspaceResourceVersionsEvent,
  WorkspaceSocketSyncEventSchema,
  type MemberPreferences,
  WorkspaceSyncTopicSchema,
  WorkstreamIdSchema,
  type AutomationSummary,
  type WorkspaceSidebar,
  type WorkspaceSocketSyncEvent,
  type WorkspaceSyncTopic,
  UpdateOnboardingJourneySchema,
  type OnboardingJourney,
  type UpdateOnboardingJourney,
} from "@rally/contracts";
import { CANVAS_NOTICE_ACTIVITY_CLIENT_CONTRACT, RALLY_HEADERS, SOURCE_ACTIVITY_CLIENT_CONTRACT, USAGE_PLANS_CLIENT_CONTRACT, readRallyHeader } from "@rally/contracts/http-headers";
import type { OrganizationUsage, WorkspaceUsageEvent } from "@rally/contracts/usage";

import { sendInteractive } from "../services/interactive-queue";
import { z } from "zod";
import {
  RevokeImpersonationRelationshipsRequestSchema,
  UpsertImpersonationRelationshipsRequestSchema,
} from "@rally/contracts";
import { WorkspaceImpersonationStorage } from "./workspace-impersonation-storage";
import {
  AuthorizationSnapshotSchema, AuthorizationSubjectSchema, AuthorizationResourceSchema,
  admitsOrganizationWide, connectionAdmits, sidekickAdmits, type Viewer,
} from '../services/authorization-policy';
import { SearchAuthorizationSnapshotSchema, SearchAuthorizationTargetSchema, searchAuthorizationKey, searchDecisionFingerprint } from '../services/search-authorization';
import { flushAuthorizationDeliveries, type AuthorizationProjectionJob } from './authorization-projection';
import { AuthorizationStorage, AUTHORIZATION_STORAGE_TABLES, AuthorizationLocationSchema } from './authorization-storage';
import { OnboardingJourneyStore, type OnboardingJourneyRefusal } from './onboarding-journey';
import { ResourceSearchProjectionSchema, ResourceSearchRevisionRequestSchema, resourceSearchRevision, nextResourceSearchDueAt, publishResourceSearch, prepareResourceSearch, type ResourceSearchPace } from './resource-search-projection';
import { resolveResourceSearchBodies } from '../services/resource-search-text';
import { isDraftUpload, requiresAttachment, resourceCanvasState } from '../services/resource-read-rules';
import { searchAudienceGroup, searchAudienceGroupIds } from '../services/search-audience';

import { observeSqlWrites } from './sql-write-observer';
import { enumerateSearchAuthorizationUniverse, type SearchAuthorizationTarget } from './search-authorization-universe';
import { resolveWorkspaceEventResources } from "./workspace-event-resources";

import type { ParentEffectEnvelope } from "@rally/contracts/conversation-effects";
import type { AuthContext, Env } from "../env";
import { restrictedActivityUserIds } from "../lib/activity-visibility";
import { ApiError } from "../lib/api-error";
import {
  assertDurableObjectJurisdiction,
  durableObjectStubForWorkspace,
  durableObjectStubForArtifact,
  isWorkspacePlacementAffinityForRegion,
  workspacePlacementAffinity,
  type WorkspacePlacementAffinity,
} from "../lib/durable-object-namespace";
import { withDurableObjectSelf } from "../lib/durable-object-self";
import { judgeUnheardSockets, missedClientCount, nextFirstFrameDeadline, type UnheardSocket } from "./socket-first-frame-watch";
import { parseRpcInput } from "../lib/rpc-input";
import { uuidV7 } from "../lib/uuid-v7";

import { diagnosticErrorCode, logError, logInfo, logWarn } from "../observability/logger";
import {
  publishAccessRevocation,
  revocationClosesSession,
  SocketAccessRevocationSchema,
  type SocketAccessRevocation,
} from "../services/access-revocation";
import { resolveClientFeatureFlagsForSubject } from "../services/client-feature-flags";
import {
  readWorkspaceRelationship,
  WorkspaceRelationshipSchema,
  type WorkspaceRelationship,
} from "../services/workspace-relationship-service";
import { evaluateExternalEventPredicate } from "../services/external-event-evaluator";
import { SIDEBAR_LIST_LIMIT } from "../services/sidebar-reads";

import { googleConnectorReplayCompatibility, workspaceConnectorEventContentFingerprint, workspaceConnectorEventPayloadHash } from "../services/workspace-connector-event-ingress";
import { withWorkspaceRuntimeDatabase } from "../services/workspace-runtime-database";
import {
  recordWorkspaceScheduleFailure,
  runWorkspaceScheduleTarget,
  workspaceScheduleTargets,
  WORKSPACE_ALARM_SOURCE_KINDS,
  WORKSPACE_SCHEDULE_ALARM_KINDS,
  type WorkspaceScheduleContext,
  type WorkspaceScheduleTargetKind,
} from "../services/workspace-schedule-execution";
import {
  acceptsNewWorkstreamWork,
  readWorkstreamAuthorityControl,
} from "../services/workstream-authority";

import type { DurableObjectMigrationPlan } from "./migratable-durable-object";
import { artifactHostDOName, conversationObjectName, workspaceDOName } from "./names";
import { applyRetirementGate, droppedEnvelopeReceipts, isRetirementRefusal, readObjectRetirement, retiredObjectResponse } from "./object-retirement";
import {
  responseToRpcResult,
  type DurableObjectRpcResult,
} from "./rpc-result";
import { reportScheduledAlarmAttempt } from "./scheduled-alarm-report";
import { SCHEDULED_ALARM_DRAIN_LIMIT, ScheduledDurableObject, scheduledAlarmRetryDelay, type ScheduledAlarm, type ScheduledAlarmOutcome } from "./scheduled-alarms";

import {
  observableWorkspaceScheduledAlarmKind,
  WorkspaceAlarmInstrumentation,
  type ObservableWorkspaceScheduledAlarmKind,
  type WorkspaceScheduledAlarmPhase,
} from "./workspace-alarm-instrumentation";
import {
  WorkspaceConnectorOAuthAttemptAbandonRequestSchema,
  WorkspaceConnectorOAuthAttemptExtendRequestSchema,
  WorkspaceConnectorOAuthAttemptFinishRequestSchema,
  WorkspaceConnectorOAuthAttemptReadRequestSchema,
  WorkspaceConnectorOAuthAttemptStartRequestSchema,
  WorkspaceConnectorOAuthAttemptTelemetryBindRequestSchema,
  WorkspaceWebhookReceiptClaimRequestSchema,
  type WorkspaceConnectorOAuthAttemptAbandonRequest,
  type WorkspaceConnectorOAuthAttemptExtendRequest,
  type WorkspaceConnectorOAuthAttemptFinishRequest,
  type WorkspaceConnectorOAuthAttemptFinishResult,
  type WorkspaceConnectorOAuthAttemptReadRequest,
  type WorkspaceConnectorOAuthAttemptReadResult,
  type WorkspaceConnectorOAuthAttemptStartRequest,
  type WorkspaceConnectorOAuthAttemptTelemetryBindRequest,
  type WorkspaceWebhookReceiptClaimRequest,
  type WorkspaceWebhookReceiptClaimResult,
} from "./workspace-connections-protocol";
import {
  abandonWorkspaceConnectorOAuthAttempt,
  bindWorkspaceConnectorOAuthAttemptTelemetry,
  claimWorkspaceWebhookReceipt,
  extendWorkspaceConnectorOAuthAttempt,
  finishWorkspaceConnectorOAuthAttempt,
  readWorkspaceConnectorOAuthAttempt,
  startWorkspaceConnectorOAuthAttempt,
} from "./workspace-connections-storage";
import {
  LegacyWorkspaceConnectorEventClaimResultSchema,
  WorkspaceConnectorEventClaimRpcRequestSchema,
  WorkspaceConnectorEventClaimRequestSchema,
  WorkspaceConnectorEventClaimResultSchema,
  WorkspaceConnectorEventIngestRequestSchema,
  WorkspaceConnectorEventIngestResultSchema,
  WorkspaceConnectorEventRequestSchema,
  WorkspaceConnectorEventSchema,
  WorkspaceConnectorEventSettleRpcRequestSchema,
  type WorkspaceConnectorEvent,
  type WorkspaceConnectorEventClaimRequest,
  type WorkspaceConnectorEventClaimRpcRequest,
  type WorkspaceConnectorEventClaimRpcResult,
  type WorkspaceConnectorEventIngestRequest,
  type WorkspaceConnectorEventIngestResult,
  type WorkspaceConnectorEventRequest,
  type WorkspaceConnectorEventSettleRequest,
  type WorkspaceConnectorEventSettleRpcRequest,
} from "./workspace-connector-event-protocol";
import {
  WorkspaceAttentionRequestSchema,
  WorkspaceLinkTitleRequestSchema,
  WorkspaceDirectoryNotificationRequestSchema,
  WorkspaceDirectoryNotificationStateSchema,
  type WorkspaceAttentionRequest,
  type WorkspaceAttentionResult,
  type WorkspaceDirectoryNotificationRequest,
  type WorkspaceDirectoryNotificationState,
} from "./workspace-directory-protocol";

import {
  WorkspaceReleaseDraftAttachmentsRequestSchema,
  WorkspaceReleaseDraftAttachmentsResultSchema,
  WorkspaceReserveDraftAttachmentsRequestSchema,
  WorkspaceReserveDraftAttachmentsResultSchema,
  type WorkspaceReleaseDraftAttachmentsRequest,
  type WorkspaceReleaseDraftAttachmentsResult,
  type WorkspaceReserveDraftAttachmentsRequest,
  type WorkspaceReserveDraftAttachmentsResult,
} from "./workspace-draft-attachment-protocol";
import {
  WorkspaceMemoryReceiptRequestSchema,
  WorkspaceMemoryScopeEnsureRequestSchema,
  WorkspaceMemoryTableCreateRequestSchema,
  WorkspaceMemoryTableInsertRowsRequestSchema,
  WorkspaceMemoryTableInvalidateRowsRequestSchema,
  WorkspaceMemoryTableQueryRequestSchema,
  WorkspaceMemoryTableRequestSchema,
  WorkspaceMemoryTableRowsByIdRequestSchema,
  WorkspaceMemoryTableSearchRequestSchema,
  WorkspaceMemoryTableUpdateRowsRequestSchema,
  type WorkspaceMemoryReceiptRequest,
  type WorkspaceMemoryReceiptResult,
  type WorkspaceMemoryScope,
  type WorkspaceMemoryScopeEnsureRequest,
  type WorkspaceMemoryTableCreateRequest,
  type WorkspaceMemoryTableCreateResult,
  type WorkspaceMemoryTableInsertRowsRequest,
  type WorkspaceMemoryTableInsertRowsResult,
  type WorkspaceMemoryTableInvalidateRowsRequest,
  type WorkspaceMemoryTableQueryRequest,
  type WorkspaceMemoryTableQueryResult,
  type WorkspaceMemoryTableRequest,
  type WorkspaceMemoryTableResult,
  type WorkspaceMemoryTableRowList,
  type WorkspaceMemoryTableRowsByIdRequest,
  type WorkspaceMemoryTableSearchRequest,
  type WorkspaceMemoryTableSearchResult,
  type WorkspaceMemoryTableUpdateRowsRequest,
  type WorkspaceMemoryTableWriteResult,
} from "./workspace-memory-protocol";
import {
  createWorkspaceMemoryTable,
  ensureWorkspaceMemoryScope,
  insertWorkspaceMemoryTableRows,
  invalidateWorkspaceMemoryTableRows,
  queryWorkspaceMemoryTableRows,
  searchWorkspaceMemoryTables,
  updateWorkspaceMemoryTableRows,
  workspaceMemoryTableMutationReceipt,
  workspaceMemoryTableRowsById,
  workspaceMemoryTableWithColumns,
} from "./workspace-memory-storage";
import {
  WorkspaceMemoryApplySweepRequestSchema,
  WorkspaceMemoryDigestRequestSchema,
  WorkspaceMemoryForgetRequestSchema,
  WorkspaceMemoryRecallRequestSchema,
  WorkspaceMemoryRememberRequestSchema,
  WorkspaceMemoryReviewForgetRequestSchema,
  WorkspaceMemoryReviewRequestSchema,
  WorkspaceMemorySweepCandidatesRequestSchema,
  type MemoryReader,
  type WorkspaceMemoryApplySweepResult,
  type WorkspaceMemoryDigestResult,
  type WorkspaceMemoryForgetResult,
  type WorkspaceMemoryRecallResult,
  type WorkspaceMemoryRememberResult,
  type WorkspaceMemoryReviewForgetResult,
  type WorkspaceMemoryReviewResult,
  type WorkspaceMemorySweepCandidatesResult,
} from "./workspace-memory-facts-protocol";
import { applyMemorySweep, forgetMemoryFact, forgetReviewedMemoryFact, memoryDigestFacts, memorySweepCandidates, recallMemoryFacts, rememberMemoryFact, reviewMemoryFacts } from "./workspace-memory-facts-storage";
import { MemoryDigestSyncMessageSchema, MemoryDigestSyncWorkSchema, completeMemoryDigestSync, memoryDigestSyncWork, nextMemoryDigestSyncAt, publishMemoryDigestSync, releaseMemoryDigestSync, type MemoryDigestSyncMessage, type MemoryDigestSyncWork } from "./memory-digest-sync";
import {
  WorkspaceNotificationIntentClaimResultSchema,
  WorkspaceNotificationIntentMaintenanceRequestSchema,
  WorkspaceNotificationIntentMaintenanceTargetSchema,
  WorkspaceNotificationIntentReapRequestSchema,
  WorkspaceNotificationIntentReapResultSchema,
  WorkspaceNotificationIntentRequestSchema,
  WorkspaceNotificationIntentTransitionRequestSchema,
  WorkspaceNotificationIntentTransitionResultSchema,
  type WorkspaceNotificationIntentClaimResult,
  type WorkspaceNotificationIntentMaintenanceRequest,
  type WorkspaceNotificationIntentMaintenanceTarget,
  type WorkspaceNotificationIntentReapRequest,
  type WorkspaceNotificationIntentReapResult,
  type WorkspaceNotificationIntentRequest,
  type WorkspaceNotificationIntentTransitionRequest,
  type WorkspaceNotificationIntentTransitionResult,
} from "./workspace-notification-intent-protocol";
import {
  claimWorkspaceNotificationIntent as claimStoredWorkspaceNotificationIntent,
  reapSettledWorkspaceNotificationIntents as reapStoredWorkspaceNotificationIntents,
  transitionWorkspaceNotificationIntent as transitionStoredWorkspaceNotificationIntent,
  workspaceNotificationIntentMaintenanceTarget as storedWorkspaceNotificationIntentMaintenanceTarget,
} from "./workspace-notification-intent-storage";

import { WorkspacePinStorage } from "./workspace-pin-storage";
import { advanceCanvasArtifactRecency, drainResourceVersionChanges, readResourceHeads, resourceVersionLedgerReady } from "./workspace-resource-versions";

import { PersonalSystemPromptReadRequestSchema, PersonalSystemPromptWriteRequestSchema, type PersonalSystemPromptReadRequest, type PersonalSystemPromptRecord, type PersonalSystemPromptWriteRequest } from "./personal-system-prompt";
import { MemberPreferencesReadRequestSchema, MemberPreferencesWriteRequestSchema, NotificationAllowsRequestSchema, mergePushPreferences, notificationAllows, savedNotify, storedMemberPreferences, storedPushPreferences, type NotificationAllowsRequest, type MemberPreferencesReadRequest, type MemberPreferencesWriteRequest } from "./member-preferences";
import { CanvasSharingDefaultsReadRequestSchema, CanvasSharingDefaultsWriteRequestSchema, readCanvasSharingDefaults, saveCanvasSharingDefaults, type CanvasSharingDefaultsReadRequest, type CanvasSharingDefaultsWriteRequest } from "./canvas-sharing-defaults";
import type { CanvasSharingDefaults } from "@rally/contracts/canvases";

import { ReceiveChildEffectsRequestSchema, type ReceiveChildEffectsRequest } from "./conversation-parent-object";
import type { HostedConversation } from "./hosted-conversation";
import { zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import {
  PARTICIPANT_MIGRATION_ALARM,
  PARTICIPANT_PROJECTION_ALARM,
} from "./scope-grant-storage";
import { SCOPE_INVITATION_DELIVERY_ALARM, SCOPE_INVITATION_INDEX_ALARM } from "./scope-invitation-storage";
import {
  WorkspaceConnectorResourceResolveRequestSchema,
  WorkspaceDiscoveredResourcesRequestSchema,
  WorkspaceExpiredDraftReapRequestSchema,
  WorkspaceReapableResourceObjectListRequestSchema,
  WorkspaceResourceDescriptorsRequestSchema,
  WorkspaceResourceExistsRequestSchema,
  WorkspaceResourceHydrationPublishRequestSchema,
  WorkspaceResourceHydrationRefreshRequestSchema,
  WorkspaceResourceRenameRequestSchema,
  WorkspaceResourceObjectFailureRequestSchema,
  WorkspaceResourceObjectRefRequestSchema,
  WorkspaceResourceSlugBacklogRequestSchema,
  WorkspaceResourceSlugClaimRequestSchema,
  WorkspaceResourceVersionListRequestSchema,
  WorkspaceResourceWatchDisableRequestSchema,
  WorkspaceResourceWatchEnableRequestSchema,
  WorkspaceUploadDraftCreateRequestSchema,
  WorkspaceUploadDraftDeleteRequestSchema,
  WorkspaceArtifactUploadCreateRequestSchema,
  WorkspaceArtifactUploadDeleteRequestSchema,
  WorkspaceArtifactUploadKeepRequestSchema,
  type WorkspaceArtifactUploadCreateRequest,
  type WorkspaceArtifactUploadCreateResult,
  type WorkspaceArtifactUploadDeleteRequest,
  type WorkspaceArtifactUploadDeleteResult,
  type WorkspaceArtifactUploadKeepRequest,
  type WorkspaceArtifactUploadKeepResult,
  type WorkspaceConnectorResourceResolveRequest,
  type WorkspaceConnectorResourceResolveResult,
  type WorkspaceDiscoveredResourcesRequest,
  type WorkspaceExpiredDraftReapRequest,
  type WorkspaceExpiredDraftReapResult,
  type WorkspaceReapableResourceObjectList,
  type WorkspaceReapableResourceObjectListRequest,
  type WorkspaceResourceDescriptorList,
  type WorkspaceResourceDescriptorsRequest,
  type WorkspaceResourceExistsRequest,
  type WorkspaceResourceExistsResult,
  type WorkspaceResourceHydrationPublishRequest,
  type WorkspaceResourceHydrationRefreshRequest,
  type WorkspaceResourceHydrationResult,
  type WorkspaceResourceRenameRequest,
  type WorkspaceResourceRenameResult,
  type WorkspaceResourceObjectFailureRequest,
  type WorkspaceResourceObjectRefRequest,
  type WorkspaceResourceObjectRemovalResult,
  type WorkspaceResourceObjectRetireResult,
  type WorkspaceResourceSlugBacklog,
  type WorkspaceResourceSlugBacklogRequest,
  type WorkspaceResourceSlugClaimRequest,
  type WorkspaceResourceSlugClaimResult,
  type WorkspaceResourceVersionList,
  type WorkspaceResourceVersionListRequest,
  type WorkspaceResourceWatchDisableRequest,
  type WorkspaceResourceWatchEnableRequest,
  type WorkspaceUploadDraftCreateRequest,
  type WorkspaceUploadDraftCreateResult,
  type WorkspaceUploadDraftDeleteRequest,
  type WorkspaceUploadDraftDeleteResult,
} from "./workspace-resources-protocol";
import {
  claimWorkspaceResourceObjectRemoval,
  claimWorkspaceResourceSlug,
  createWorkspaceUploadDraft,
  deleteWorkspaceUploadDraft,
  artifactUploadSends,
  createWorkspaceArtifactUpload,
  deleteWorkspaceArtifactUpload,
  keepWorkspaceArtifactUpload,
  disableWorkspaceResourceWatch,
  enableWorkspaceResourceWatch,
  listWorkspaceReapableResourceObjects,
  listWorkspaceResourcesAwaitingSlug,
  listWorkspaceResourceVersions,
  publishWorkspaceResourceHydration,
  reapWorkspaceExpiredDraftResources,
  recordWorkspaceResourceObjectCleanupFailure,
  refreshWorkspaceResourceHydration,
  renameWorkspaceResource,
  resolveWorkspaceConnectorResource,
  retireWorkspaceResourceObjectStaging,
  upsertWorkspaceDiscoveredResources,
  workspaceResourceDescriptors,
  workspaceResourceExists,
} from "./workspace-resources-storage";
import {
  executeWorkspaceRuntimeSql,
  WorkspaceRuntimeSqlRequestSchema,
  type WorkspaceRuntimeSqlRequest,
  type WorkspaceRuntimeSqlResult,
} from "./workspace-runtime-sql";
import {
  WorkspaceSlackIngressClaimRequestSchema,
  WorkspaceSlackIngressCompleteRequestSchema,
  WorkspaceSlackIngressEnqueueRequestSchema,
  WorkspaceSlackIngressFailRequestSchema,
  WorkspaceSlackIngressRecoverableRequestSchema,
  WorkspaceSlackIngressSweepRequestSchema,
  WorkspaceSlackPendingPromptClearRequestSchema,
  WorkspaceSlackPendingPromptRequestSchema,
  WorkspaceSlackThreadClaimRequestSchema,
  WorkspaceSlackThreadReleaseRequestSchema,
  WorkspaceSlackThreadRoutableRequestSchema,
  type WorkspaceSlackIngressClaimRequest,
  type WorkspaceSlackIngressClaimResult,
  type WorkspaceSlackIngressCompleteRequest,
  type WorkspaceSlackIngressEnqueueRequest,
  type WorkspaceSlackIngressEnqueueResult,
  type WorkspaceSlackIngressFailRequest,
  type WorkspaceSlackIngressFailResult,
  type WorkspaceSlackIngressRecoverableRequest,
  type WorkspaceSlackIngressRecoverableResult,
  type WorkspaceSlackIngressSettleResult,
  type WorkspaceSlackIngressSweepRequest,
  type WorkspaceSlackIngressSweepResult,
  type WorkspaceSlackPendingPromptClearRequest,
  type WorkspaceSlackPendingPromptRequest,
  type WorkspaceSlackPendingPromptResult,
  type WorkspaceSlackThreadClaimRequest,
  type WorkspaceSlackThreadClaimResult,
  type WorkspaceSlackThreadReleaseRequest,
  type WorkspaceSlackThreadRoutableRequest,
  type WorkspaceSlackThreadRoutableResult,
  WorkspaceSlackContextRequestSchema,
  WorkspaceSlackContextStoreRequestSchema,
  type WorkspaceSlackContextRequest,
  type WorkspaceSlackContextResult,
  type WorkspaceSlackContextStoreRequest,
} from "./workspace-slack-protocol";
import {
  claimWorkspaceSlackIngressJob,
  claimWorkspaceSlackThread,
  clearWorkspaceSlackPendingPrompt,
  completeWorkspaceSlackIngressJob,
  enqueueSlackSourceJoins,
  enqueueWorkspaceSlackIngressJob,
  failWorkspaceSlackIngressJob,
  recoverableWorkspaceSlackIngressJobs,
  releaseWorkspaceSlackThreadClaim,
  sweepWorkspaceSlackIngress,
  workspaceSlackPendingPrompt,
  workspaceSlackThreadRoutable,
  storeWorkspaceSlackContext,
  workspaceSlackContext,
} from "./workspace-slack-storage";
import {
  ExternalBindingActivateResultSchema,
  ExternalConversationKeySchema,
  ExternalBindingLatestOutboundRequestSchema,
  ExternalBindingLatestOutboundResultSchema,
  ExternalBindingMoveRequestSchema,
  ExternalBindingMoveResultSchema,
  ExternalBindingOutboundRequestSchema,
  ExternalBindingOutboundResultSchema,
  ExternalBindingReactivateRequestSchema,
  ExternalBindingReadRequestSchema,
  ExternalBindingReadResultSchema,
  ExternalBindingReleaseResultSchema,
  ExternalBindingResolutionSchema,
  ExternalBindingResolveRequestSchema,
  ExternalBindingSettleRequestSchema,
  ExternalBindingSuspendRequestSchema,
  ExternalBindingSuspendResultSchema,
  type ExternalBindingResolution,
} from "./workspace-external-binding-protocol";
import { ExternalConversationBindingStorage } from "./workspace-external-binding-storage";
import {
  WorkspaceTerminalNetworkSettingsRequestSchema,
  WorkspaceTerminalPolicyClaimRequestSchema,
  WorkspaceTerminalPolicyCommitRequestSchema,
  WorkspaceTerminalPolicyFailRequestSchema,
  WorkspaceTerminalPolicyPreviewRequestSchema,
  type WorkspaceTerminalNetworkMode,
  type WorkspaceTerminalNetworkSettings,
  type WorkspaceTerminalNetworkSettingsRequest,
  type WorkspaceTerminalPolicyClaimRequest,
  type WorkspaceTerminalPolicyClaimResult,
  type WorkspaceTerminalPolicyCommitRequest,
  type WorkspaceTerminalPolicyFailRequest,
  type WorkspaceTerminalPolicySettlementResult,
  type WorkspaceTerminalPolicyPreviewRequest,
} from "./workspace-terminal-network-protocol";
import {
  claimWorkspaceTerminalPolicyApplication,
  commitWorkspaceTerminalPolicyApplication,
  failWorkspaceTerminalPolicyApplication,
  recordWorkspaceTerminalPolicyPreview,
  workspaceTerminalNetworkMode,
  workspaceTerminalNetworkSettings,
} from "./workspace-terminal-network-storage";
import {
  WorkspaceTranscriptionAdmitRequestSchema,
  WorkspaceTranscriptionRenewRequestSchema,
  WorkspaceTranscriptionSessionRequestSchema,
  type WorkspaceTranscriptionAdmitRequest,
  type WorkspaceTranscriptionAdmitResult,
  type WorkspaceTranscriptionRenewRequest,
  type WorkspaceTranscriptionRenewResult,
  type WorkspaceTranscriptionSessionRequest,
} from "./workspace-transcription-protocol";
import {
  admitWorkspaceTranscriptionSession,
  releaseWorkspaceTranscriptionSession,
  renewWorkspaceTranscriptionSession,
} from "./workspace-transcription-storage";
import { attachSidekickConversation, canvasesTitled, canvasTitle, conversationNamedById, matchConversationReference, parseConversationId, scopeConversations, type ScopedConversation } from "./workspace-sidekick-conversation-storage";
import { REPLY_BATCH_ALARM_KIND, sendReplyBatch } from "./conversation-reply-batch";

import { activityCounts, activityPage, hasActivityFor, markAllActivitySeen } from "./workspace-activity";
import { CANVAS_ARCHIVE_CONVERSATION_ALARM, CANVAS_ARCHIVE_ARTIFACT_ALARM, CANVAS_DISCARD_ERASE_ALARM, CANVAS_NAMING_ALARM_KIND } from "./canvas-schema";
import { canvasReaderAllows, sidekickAttachedToCanvas, sidekickReaderAllows, writerSidekickAdmits } from "./canvas-sidekick-admission";
import { canvasAppearanceReporter, canvasesAttachedTo, canvasesWrittenBy, canvasSidebarRows, HostedCanvas, type CanvasRow, type HostedCanvasHost } from "./hosted-canvas";

import {
  HostedSidekick,
  HOSTED_SIDEKICK_ALARM_KINDS,
  hostedSidekickAlarmTarget,
  skillSource,
  skillSummary,
  type HostedSidekickRow,
  type HostedSidekickHost,
  type SidekickSourceRelationships,
} from "./hosted-sidekick";
import {
  SidekickBatchDetailRequestSchema,
  SidekickBatchSkillReadRequestSchema,
  type SidekickBatchDetailRequest,
  type SidekickBatchSkillReadRequest,
  SidekickRunProvisionQueueMessageSchema,
  SidekickReviewQueueMessageSchema,
} from "./automation-do-protocol";
import {
  ConversationToolAttachRequestSchema,
  ConversationToolResolveRequestSchema,
  ConversationToolScopeRequestSchema,
  type ConversationToolAttachResult,
  type ConversationToolEntry,
  type ConversationToolRefusal,
  type ConversationToolRefusalCode,
  type ConversationToolResolveResult,
  type ConversationToolScopeResult,
} from "./workspace-conversation-tool-protocol";
import { ArtifactDataWriteFactsRequestSchema, artifactDataWriteFacts, type ArtifactDataWriteFacts } from "./workspace-artifact-data-write";

import { SidekickDelegationStorage } from "./sidekick-delegation-storage";

import { canvasNoticeChoicesFor, canvasNoticeOverride } from "./canvas-notices";
import { CONNECTOR_CONNECTION_DEPENDENTS_THROUGH_V121, WORKSPACE_DO_SCHEMA_MIGRATIONS } from "./workspace-do-schema-migrations";
export { WORKSPACE_DO_SCHEMA_MIGRATIONS } from "./workspace-do-schema-migrations";

const WORKSPACE_TYPED_RPC_ONLY_TABLES = [
  "sidekick_delegations", "sidekick_delegation_receipts", "sidekick_delegation_preparations", "sidekick_claim_access",
  // Who lets events in is decided by HostedSidekick alone; no raw statement reads or writes it.
  "sidekick_sources", "sidekick_source_requests", "sidekick_source_request_operations",
  "scope_grant_directory",
  "connector_installations", "connector_installation_steps",
  ...AUTHORIZATION_STORAGE_TABLES,
  'search_authorization_push', 'search_authorization_keys', 'search_authorization_dependencies',
  "resource_search_versions",
  "onboarding_journeys",
  "workstream_notification_intents",
  "workspace_socket_unheard", // The first-frame watch's ledger.
  "conversation_view_headers", "conversation_view_turns",
  // Recorded by `memoryDigest`, marked by triggers and retractions, and read by
  // the alarm lane and the memory-digest-sync RPCs.
  "memory_digest_holders", "memory_digest_holder_facts", "memory_digest_sync", "memory_digest_sync_state",
  "memory_revision",
  // Converted to typed methods, so a generic statement naming one is a
  // mistake rather than a legacy caller. Refusing it here is what makes the
  // routing entries in `WORKSPACE_LOCAL_TABLES` more than a courtesy: the
  // statement reaches this object and is told why, instead of executing
  // against storage nobody meant to reach generically.
  "automation_directory",
  "sidekick_conversation_attachments",
  // A hosted Sidekick's own rows: `HostedSidekick` is their only writer.
  "sidekick_revisions", "sidekick_schedules", "sidekick_runs",
  "sidekick_children", "sidekick_child_projections", "sidekick_child_receipts", "sidekick_reviews",
  "sidekick_audience", "sidekick_viewer_reads",
  // A hosted Canvas's own rows: `HostedCanvas` is their only writer.
  // `canvas_artifacts` is deliberately absent: the expired-drafts due time
  // reads it through this object's local executor, the same predicate the
  // reap applies, as the Slack due times above are read.
  "canvas_directory", "canvas_participants", "canvas_access_requests",
  "canvas_artifact_users", "canvas_artifact_access_state", "canvas_artifact_access_bootstrap",
  // Each person's Activity: written beside a notification intent, read by the socket.
  "workspace_activity_items", "workspace_activity_seen",
  "realtime_transcription_sessions",
  "realtime_transcription_ticket_receipts",
  "workspace_impersonation_relationships",
  // Claims live on `claimWebhookReceipt`; no generic statement names this
  // table any more.
  // `connector_oauth_attempts` is deliberately absent: the attempt-bind
  // statement batched with a connection mutation in
  // `persistConnectionMutation` still arrives generically, and refusing the
  // table here would break that atomic pair.
  "webhook_receipts",
  // The memory domain is typed methods now: the scopes and tables of
  // `rally_tables`, and the facts, receipts and sweep receipts of agent memory.
  "memory_scopes",
  "memory_facts",
  "memory_facts_fts",
  "memory_fact_receipts",
  "memory_sweep_receipts",
  "memory_tables",
  "memory_table_columns",
  "memory_table_rows",
  "memory_table_rows_fts",
  "memory_table_cells",
  "memory_table_mutations",
  // The Slack agent context table is a typed method now; migration 141
  // dropped the session and feedback tables beside it.
  // `slack_link_challenges`, `slack_agent_thread_claims`,
  // `slack_agent_pending_prompts`, and `slack_ingress_jobs` are deliberately
  // absent: the schedule's alarm-target derivation reads their due times
  // generically through this object's local executor, alongside the other
  // alarm sources.
  "slack_agent_contexts",
  // Bindings are typed methods from their first version.
  "external_conversation_bindings",
] as const;

function typedRpcOnlyWorkspaceTable(sql: string): string | null {
  return WORKSPACE_TYPED_RPC_ONLY_TABLES.find((table) => (
    new RegExp(`\\b${table}\\b`, "iu").test(sql)
  )) ?? null;
}

/**
 * Which sidebar list a write invalidates, by the table it writes.
 *
 * Every mutation of these tables — a desktop REST write, a Workflow, and the
 * scheduler advancing `next_run_at` after a run — reaches this object through
 * `executeRuntimeSql`, so one check here covers writers that have no request
 * to hang an invalidation off. The template tables are in the list because the
 * sidebar row's name, description and update badge are read from them.
 */
const SIDEBAR_LIST_SOURCE_TABLES = new Map<string, SidebarList>([
  ["automation_subscriptions", "automations"],
  ["automation_templates", "automations"],
  ["automation_template_versions", "automations"],
]);

type SidebarList = "automations";

function workspaceMutationTarget(sql: string): string | null {
  return /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["`[]?([\w]+)["`\]]?/iu
    .exec(sql)?.[1]?.toLowerCase() ?? null;
}

const MemberWorkRequestSchema = z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema });
const MemberHandOffRequestSchema = z.strictObject({ workspaceId: WorkspaceIdSchema, fromUserId: UserIdSchema, toUserId: UserIdSchema })
  .refine((input) => input.fromUserId !== input.toUserId, { path: ["toUserId"], message: "must be someone else" });

const SocketIdentitySchema = z.object({
  workspaceId: WorkspaceIdSchema,
  userId: UserIdSchema,
  sessionId: z.string().min(1).max(200),
  ticketId: z.string().uuid(),
  ticketExpiresAt: z.coerce.number().int().positive(),
  /**
   * The Rally staff member behind a support session (`docs/impersonation.md`),
   * from the signed ticket. Such a socket never shows the person as present
   * and never records them opening a Channel.
   */
  impersonatorUserId: UserIdSchema.optional(),
  /**
   * The client contract the socket's ticket request declared
   * (`CLIENT_CONTRACT_VERSION`), from the signed ticket. Absent for a client
   * that declares none and for a socket attached before this field existed;
   * both are read as older than every gated payload, so they are sent only
   * what every served build parses (`SOURCE_ACTIVITY_CLIENT_CONTRACT`).
   */
  clientContract: z.coerce.number().int().nonnegative().optional(),
});

type SocketIdentity = z.infer<typeof SocketIdentitySchema>;
interface WorkspaceSocketAttachment extends SocketIdentity {
  /**
   * The relationship this socket was admitted under.
   *
   * Pinned at accept time because nothing re-asks on the way out: an open
   * socket is closed by the access-revocation queue rather than by a publisher
   * querying D1 again (`docs/access-revocation.md`). It decides one thing here
   * — whether this socket is told about Spaces at all — and a guest is not,
   * because a guest holds explicit Channel and Breakout grants and no
   * Organization-wide discovery, so every Organization-wide Space would
   * otherwise arrive in their sidebar.
   *
   * Optional so a socket attached before this field existed keeps working
   * across a deploy; absent is read as `member`, which is what every such
   * socket was.
   */
  accessClass?: "member" | "guest";
  connectionId: string;
  connectedAt: string;
  subscribed: boolean;
  firstFrameReported: boolean;
  lastWaterline: number;
  presenceRevision: number;
  applicationState: "foreground" | "background";
  foregroundWorkstreamId: string | null;
  /**
   * A Channel this window foregrounded before the directory listed it for the
   * viewer. Presence promotes it when a directory change makes it visible,
   * since the renderer does not resend for a route it has not left.
   */
  pendingForegroundWorkstreamId?: string | null;
  /** The ticket of the last shared-Canvas frame this socket was sent (`relayToPerson`). */
  sharedCanvasesTicket?: number | undefined;
}

interface WorkspaceConnectorEventRow extends Record<string, SqlStorageValue> {
  event_id: string;
  payload_hash: string;
  connection_id: string;
  connection_scope: "personal" | "workspace";
  connection_owner_user_id: string | null;
  connector_type: string;
  provider: string;
  provider_event_id: string;
  event_type: string;
  resource_type: string | null;
  provider_resource_id: string | null;
  item_type: string | null;
  item_id: string | null;
  actor_json: string;
  subject_json: string;
  occurred_at: number;
  received_at: number;
  title: string;
  summary: string;
  text_snippet: string;
  payload_ref: string | null;
  visibility_json: string;
  target_user_ids_json: string;
  entity_keys_json: string;
  dedupe_key: string;
  raw_content_hash: string | null;
  metadata_json: string;
  external_people_json: string;
  processing_status: "pending" | "processing" | "processed" | "failed";
  processing_attempt: number;
  workflow_instance_id: string | null;
  processing_orchestrator: "queue" | "workflow" | null;
  claimed_at: number | null;
}

const CONNECTOR_EVENT_INGRESS_RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** The identity of a repeat ingest dropped, kept so it can be restored. */
interface DroppedConnectorEventIdentity {
  eventId: string;
  payloadHash: string;
  providerEventId: string;
  dedupeKey: string;
  occurredAt: number;
  receivedAt: number;
  payloadRef: string | null;
}

// Queue consumers have a 15-minute platform wall-time limit. This expiry is
// only for Queue claims. A retiring Workflow can retry multiple 15-minute
// processing attempts, so its claim remains exclusive until it settles.
const CONNECTOR_EVENT_PROCESSING_LEASE_MS = 15 * 60_000;
// Ninety days, set by the owner on 2026-09-26. Processed event bodies are the
// largest rows in the object: the busiest Organization adds about 0.26 GB a
// week, so the earlier 396 days held about 14.7 GB against the 10 GB object
// ceiling, and 90 days holds about 3.3 GB. Every reader of a processed event
// (a run's trigger context, a watched resource's event) reaches back well
// inside that. Only
// processed rows age out: their two unique keys are the replay fence, so a
// provider redelivering an event older than this would be processed again.
const CONNECTOR_EVENT_BODY_RETENTION_MS = 90 * 24 * 60 * 60_000;
/**
 * Processed event bodies deleted per alarm pass. The number the ingest path
 * used before the reap moved here; the alarm re-arms at once while any are
 * due, so a backlog drains a page at a time.
 */
const CONNECTOR_EVENT_REAP_PAGE = 50;
/** How often a workspace rechecks a region that is closed for maintenance. */
const MAINTENANCE_RECHECK_MS = 5 * 60_000;
/**
 * How long an accepted socket may go unheard, whether or not its client has
 * since given up on it, before the instance is treated as no longer receiving
 * socket events, and reset.
 *
 * Set 2026-09-24 by the team (two minutes), not derived here; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: time from accepting a workspace socket to its first frame.
 * Without it: an object that stops delivering socket events stays stuck, and
 *   every desktop without a warm cache sits at "Opening channels…", until the
 *   next deploy (docs/realtime-sockets.md, "An instance that stops hearing its
 *   sockets").
 * Direction: upper bound.
 * Trips: when the object has also heard from no other socket since (see
 *   `socket-first-frame-watch.ts`), the socket counts as missed. Once
 *   `WORKSPACE_SOCKET_MISSED_SOCKETS_BEFORE_RESET` sockets are missed at once,
 *   the next alarm logs `workspace_socket_first_frame_missed` at error level
 *   and aborts the instance, which drops every socket; the platform starts a
 *   fresh one and clients reconnect on their own. Fewer are held and logged as
 *   `workspace_socket_first_frame_held` at warn level.
 * Derive from: the desktop sends `subscribe` the moment a socket opens, so a
 *   healthy object hears it within the round trip. Independent of the
 *   desktop's 65 s pong timeout, since the watch counts a socket from its
 *   ledger row rather than from the open socket.
 */
export const WORKSPACE_SOCKET_FIRST_FRAME_DEADLINE_MS = 2 * 60_000;
/**
 * How many sockets must be missed at once before WorkspaceDO resets itself,
 * counted as clients: open missed sockets once per session, gone ones each
 * (`missedClientCount`).
 *
 * Set 2026-09-30 by the team (two), not derived here; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: resets caused by one client that never spoke on its sockets.
 * Without it: a lone member whose client goes away between the upgrade and
 *   `subscribe` resets an object that was never stuck, and pages
 *   #firehose-alert (docs/realtime-sockets.md, "What a false positive looks
 *   like").
 * Direction: lower bound on missed sockets; the value that restores the
 *   earlier behavior is 1.
 * Trips: below it, each missed socket is logged once per instance as
 *   `workspace_socket_first_frame_held` at warn level and kept in the ledger,
 *   so a later silent socket counts with it.
 * Derive from: the 2026-09-24 wedge, where the client opened a new socket
 *   every 65 to 120 s and none was heard. Two costs one more retry, about one
 *   to two minutes, before a real wedge recovers.
 */
export const WORKSPACE_SOCKET_MISSED_SOCKETS_BEFORE_RESET = 2;
/** The one-shot entry a migrating object uses to reconcile itself once. */
const SCHEDULE_BOOTSTRAP_ALARM_KIND = "schedule_bootstrap";
/**
 * The one-shot entry migration 156 writes: ask every conversation this
 * object's projections say holds a Terminal sandbox to arm its own lifecycle
 * entry (`AgentLoopDO.armTerminalAlarms`).
 */
const TERMINAL_LIFECYCLE_HANDOFF_ALARM_KIND = "terminal_lifecycle_handoff";
/**
 * `_internal_durable_alarms` kinds whose work is retired, answered with
 * nothing to do: suggested work's scheduler (`product`), migration 103's
 * Personal Channel seating (`personal_channel_backfill`), and a Thread's or
 * Channel's participant handoff (plan step C-2).
 */
const RETIRED_ALARM_KINDS: ReadonlySet<string> = new Set([
  "product", "personal_channel_backfill", PARTICIPANT_PROJECTION_ALARM, PARTICIPANT_MIGRATION_ALARM,
]);

/**
 * Every stored kind `runScheduledAlarm` handles, which its phase lines name;
 * any other logs as `unknown`.
 */
const WORKSPACE_DISPATCHED_ALARM_KINDS: ReadonlySet<string> = new Set([
  CANVAS_ARTIFACT_ACCESS_ALARM, ...HOSTED_SIDEKICK_ALARM_KINDS, ...RETIRED_ALARM_KINDS, ...WORKSPACE_SCHEDULE_ALARM_KINDS,
  SCOPE_INVITATION_INDEX_ALARM, SCOPE_INVITATION_DELIVERY_ALARM, SCHEDULE_BOOTSTRAP_ALARM_KIND, TERMINAL_LIFECYCLE_HANDOFF_ALARM_KIND, CANVAS_NAMING_ALARM_KIND, CANVAS_ARCHIVE_CONVERSATION_ALARM, CANVAS_ARCHIVE_ARTIFACT_ALARM,
  CANVAS_DISCARD_ERASE_ALARM, REPLY_BATCH_ALARM_KIND, CANVAS_SHARE_FEDERATION_ALARM,
]);

function isWorkspaceScheduleAlarmKind(kind: string): kind is WorkspaceScheduleTargetKind {
  return (WORKSPACE_SCHEDULE_ALARM_KINDS as readonly string[]).includes(kind);
}

/**
 * The tables that reference `connector_connections` now: v121's, less the
 * Slack agent sessions and feedback migration 141 dropped. A later rebuild of
 * the parent holds these; `connector-connection-dependents.test.ts` checks the
 * list against the schema.
 */
export const CONNECTOR_CONNECTION_DEPENDENTS = CONNECTOR_CONNECTION_DEPENDENTS_THROUGH_V121
  .filter((table) => table !== "slack_agent_feedback" && table !== "slack_agent_sessions");

function conversationToolEntry(conversation: {
  conversationId: string; parentId: string; substreamId: string; kind: ConversationToolEntry["kind"];
  title: string; isOwn: boolean; isParent: boolean;
}): ConversationToolEntry {
  return {
    conversationId: conversation.conversationId,
    parentId: conversation.parentId,
    substreamId: asSubstreamId(conversation.substreamId),
    kind: conversation.kind,
    title: conversation.title,
    isOwn: conversation.isOwn,
    isParent: conversation.isParent,
  };
}

/*
 * The inputs of WorkspaceDO's own RPCs that the routes and services call
 * with typed arguments. Parsed at the boundary like every other RPC
 * (`parseRpcInput`), so a skewed caller is refused by the field it got
 * wrong rather than failing somewhere below.
 */
const SetSidebarPinRequestSchema = z.strictObject({
  workspaceId: WorkspaceIdSchema, userId: UserIdSchema, accessClass: z.enum(["member", "guest"]),
  kind: SidebarPinOrderRequestSchema.shape.kind, itemId: IdSchema, pinned: z.boolean(),
});
const ReorderSidebarPinsRequestSchema = SidebarPinOrderRequestSchema.extend({
  workspaceId: WorkspaceIdSchema, userId: UserIdSchema,
});
const CanvasContextRequestSchema = z.strictObject({ workspaceId: WorkspaceIdSchema, canvasId: IdSchema });
const SidekickCanvasContextRequestSchema = z.strictObject({
  workspaceId: WorkspaceIdSchema, sidekickId: IdSchema,
  /** The wizard's person. A run names itself instead, and the object reads whose reach applies from its row. */
  userId: UserIdSchema.nullable(),
  runId: IdSchema.optional(),
});
const CanvasForSidekickRunRequestSchema = z.strictObject({
  workspaceId: WorkspaceIdSchema, sidekickId: IdSchema, runId: IdSchema, canvasId: IdSchema.nullable(),
  /** The person the loop acts as, read only when `runId` has no run row (`sidekickReach`). */
  userId: UserIdSchema.nullable().optional(),
});

/** Send a sidebar list push; a socket closing as it is sent is not a failure, since a reconnect receives the whole list. */
function sendSidebarListFrame(socket: WebSocket, frame: string): void {
  try {
    socket.send(frame);
  } catch {
    // Closed or closing: its subscribe payload carries the list on reconnect.
  }
}

function conversationToolRefusal(
  code: ConversationToolRefusalCode,
  available: readonly string[],
  resourceId: string | null = null,
): ConversationToolRefusal {
  return { ok: false, code, available: [...available], resourceId };
}

function externalEventContext(
  metadata: Record<string, unknown>,
  textSnippet: string | null,
): Record<string, string | number | boolean | readonly string[]> {
  const context: Record<string, string | number | boolean | readonly string[]> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value === "string" || typeof value === "boolean") context[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) context[key] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      context[key] = value;
    }
  }
  if (textSnippet !== null) context.messageText = textSnippet;
  return context;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** The viewer a workspace socket lists for: its person and their relationship. */
function viewerOf(attachment: WorkspaceSocketAttachment): Viewer {
  return { userId: attachment.userId, accessClass: attachment.accessClass ?? "member" };
}

/**
 * Whether this socket's build parses the Activity kinds a Sidekick source
 * request writes. One row of a kind a build does not know fails its parse of
 * the whole subscribe answer, so an older build is sent its Activity without
 * them (`SOURCE_ACTIVITY_CLIENT_CONTRACT`).
 */
function readsSourceActivity(attachment: WorkspaceSocketAttachment): boolean {
  return (attachment.clientContract ?? 0) >= SOURCE_ACTIVITY_CLIENT_CONTRACT;
}

/** Whether this socket's build parses a Canvas notice's Activity kind (`CANVAS_NOTICE_ACTIVITY_CLIENT_CONTRACT`). */
function readsCanvasNoticeActivity(attachment: WorkspaceSocketAttachment): boolean {
  return (attachment.clientContract ?? 0) >= CANVAS_NOTICE_ACTIVITY_CLIENT_CONTRACT;
}

function readAttachment(socket: WebSocket): WorkspaceSocketAttachment | null {
  try {
    const parsed = SocketIdentitySchema.extend({
      connectionId: z.string().uuid(),
      connectedAt: z.string().datetime({ offset: true }),
      subscribed: z.boolean(),
      // Older attached sockets have no diagnostic marker. Their first frame
      // after a deployment may emit this phase once.
      firstFrameReported: z.boolean().default(false),
      lastWaterline: z.number().int().nonnegative(),
      // Sockets accepted by the previous deployment carry none of these fields. They
      // resume safely as backgrounded and write the explicit shape on their
      // first presence event instead of being disconnected during rollout.
      presenceRevision: z.number().int().nonnegative().default(0),
      applicationState: z.enum(["foreground", "background"]).default("background"),
      foregroundWorkstreamId: WorkstreamIdSchema.nullable().default(null),
      pendingForegroundWorkstreamId: WorkstreamIdSchema.nullable().default(null),
      // Defaulted for the same reason, and to the reading that changes nothing
      // for a socket that predates it: `member` is what every attachment
      // written before Spaces existed meant.
      accessClass: z.enum(["member", "guest"]).default("member"),
      // The ticket of the last shared-Canvas frame this socket was sent
      // (`relayToPerson`). Kept on the socket so it outlives hibernation.
      sharedCanvasesTicket: z.number().int().nonnegative().optional(),
    }).safeParse(socket.deserializeAttachment());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The person a shared-Canvas build or relay is for (`relayTicket`, `relayToPerson`, `guestSharedCanvases`). */
const SharedCanvasesPersonSchema = z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema });

/**
 * Whether a socket gets a person's shared-Canvas frame: theirs, subscribed,
 * and never a support session's, whose grant covers only this Organization.
 */
function relayAdmits(attachment: WorkspaceSocketAttachment | null, userId: string): attachment is WorkspaceSocketAttachment {
  return attachment?.subscribed === true && attachment.userId === userId && !attachment.impersonatorUserId;
}

function contributesPresence(
  attachment: WorkspaceSocketAttachment | null,
): attachment is WorkspaceSocketAttachment & {
  subscribed: true;
  applicationState: "foreground";
  foregroundWorkstreamId: string;
} {
  return attachment?.subscribed === true
    && attachment.applicationState === "foreground"
    && attachment.foregroundWorkstreamId !== null
    // Staff on a support session are not the person being present.
    && !attachment.impersonatorUserId;
}

/**
 * Stop sending to a socket, then close it.
 *
 * The attachment is marked unsubscribed first because that is the filter both
 * publish loops apply. Closing alone would leave the guarantee to the runtime —
 * `send` on a closed socket throws, and both loops catch that throw — so a
 * disconnected listener would be spared the next payload by accident rather
 * than on purpose. On an access path that is the wrong place for the rule to
 * live.
 */
function disconnect(socket: WebSocket, code: number, reason: string): void {
  const attachment = readAttachment(socket);
  if (attachment) {
    try {
      socket.serializeAttachment({ ...attachment, subscribed: false } satisfies WorkspaceSocketAttachment);
    } catch {
      // An unreadable attachment already fails both publish filters.
    }
  }
  try {
    socket.close(code, reason);
  } catch {
    // Already closing or closed; the runtime owns the rest of the teardown.
  }
}

type WorkspaceSocketOperation =
  | "attachment"
  | "decode"
  | "validate"
  | "subscribe"
  | "presence";

interface WorkspaceSocketCloseInput {
  code: number;
  reason: string;
  cause: string;
  operation: WorkspaceSocketOperation;
  frameBytes?: number;
  validationIssues?: ReadonlyArray<{ path: string; code: string }>;
}

function closeWorkspaceSocket(
  env: Env,
  socket: WebSocket,
  attachment: WorkspaceSocketAttachment | null,
  input: WorkspaceSocketCloseInput,
): void {
  logWarn(env, "workspace_socket_closed", {
    code: input.cause,
    close_code: input.code,
    close_reason: input.reason,
    operation: input.operation,
    ...(input.frameBytes === undefined ? {} : { frame_bytes: input.frameBytes }),
    ...(input.validationIssues ? { validation_issues: input.validationIssues.slice(0, 25) } : {}),
    ...(attachment
      ? {
        workspace_id: attachment.workspaceId,
        user_id: attachment.userId,
        session_id: attachment.sessionId,
        connection_id: attachment.connectionId,
      }
      : {}),
  });
  disconnect(socket, input.code, input.reason);
}

function iso(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

/**
 * A stored connector event as `connectorEvent` answers it. Exported so a
 * migration test can read a row an upgrade rewrote back through the same
 * mapper, on an object that is not a WorkspaceDO.
 */
export function connectorEventFromRow(
  sql: SqlStorage,
  row: WorkspaceConnectorEventRow,
  workspaceId: string,
  region: Env["AVALON_REGION"],
): WorkspaceConnectorEvent {
  return WorkspaceConnectorEventSchema.parse({
    connectorType: row.connector_type,
    activity: {
      id: row.event_id,
      workspaceId,
      region,
      connectionId: row.connection_id,
      connectionScope: row.connection_scope,
      connectionOwnerUserId: row.connection_owner_user_id,
      provider: row.provider,
      providerEventId: row.provider_event_id,
      eventType: row.event_type,
      resourceType: row.resource_type,
      providerResourceId: row.provider_resource_id,
      ...(row.item_type !== null && row.item_id !== null ? { item: { type: row.item_type, id: row.item_id } } : {}),
      actor: JSON.parse(row.actor_json) as unknown,
      subject: JSON.parse(row.subject_json) as unknown,
      occurredAt: iso(row.occurred_at),
      receivedAt: iso(row.received_at),
      title: row.title,
      summary: row.summary,
      textSnippet: row.text_snippet,
      payloadRef: row.payload_ref,
      visibility: JSON.parse(row.visibility_json) as unknown,
      targetUserIds: JSON.parse(row.target_user_ids_json) as unknown,
      entityKeys: JSON.parse(row.entity_keys_json) as unknown,
      dedupeKey: row.dedupe_key,
      rawContentHash: row.raw_content_hash,
      metadata: JSON.parse(row.metadata_json) as unknown,
      externalPeople: readConnectorEventPeople(sql, row.event_id),
    },
  });
}

/**
 * One breakout, in the same shape a Channel takes on a Space dashboard.
 *
 * The derivations are `directoryWorkstream`'s, against the breakout tables:
 * the unread waterline falls back to the conversation's own
 * `unread_tracking_start_ordinal` when this person has no viewer row, and a
 * mention counts only above that waterline. The unread derivation itself is
 * the shared `unreadState`, which a Channel container's read state uses too.
 * The rest is written out rather than shared with that function because the
 * two read different tables and the columns a Channel row has that a breakout
 * does not — a pin, a visit, an email address, a facepile, a wake-up — are
 * exactly the fields a breakout answers with their empty value. What *is*
 * shared is the decision that matters: which of these rows appears at all,
 * which the page query makes with one predicate rendered against both tables.
 *
 * `id` is the substream id, because that is this conversation's identity. The
 * parent's id, the substream id again and the parent's title travel in
 * `breakoutOf`, which is what the row's link and its second line are built
 * from.
 */

// Binding 1 is always the viewer user ID; the access join reuses it as ?1.
/**
 * Two `workstreamId` → user-id maps as one, mutating neither.
 *
 * A Channel and one of its breakouts can both move for the same person inside
 * one Queue batch, and what that person is owed is one nudge rather than two.
 */
/**
 * The sync topics a committed write still owes after its commit, recorded as a
 * row in the same transaction (`workspace_directory_followups`) so it survives
 * a crash. A row a Thread or Channel batch recorded before they were retired
 * also carries that batch's directory work; only its topics are read now, and
 * the rest describes rows nothing shows (plan step C-2).
 */
/**
 * Topics retired with Threads, Channels, meeting notes, Activity and the
 * Sidekick running count (plan step C-2) that a stored sync event or follow-up
 * written before then may still name. They are dropped on read: no client
 * reads them, and refusing the row would fail a resume or a follow-up for a
 * change that is already applied. Any other unknown topic still fails.
 */
const RETIRED_SYNC_TOPICS = new Set([
  "digest_schedule", "sidekick_activity", "notes", "projects", "activity", "work_opportunities", "workstream_directory",
]);
const StoredSyncTopicsSchema = z.array(z.string())
  .transform((topics) => topics.filter((topic) => !RETIRED_SYNC_TOPICS.has(topic)))
  .pipe(z.array(WorkspaceSyncTopicSchema));
/** The retired topics a stored row names, for the log line its drop writes. */
function retiredSyncTopics(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((topic): topic is string => typeof topic === "string" && RETIRED_SYNC_TOPICS.has(topic)) : [];
}
/** Workspace socket commands retired with Threads, Channels and the Sidekick running count (plan step C-2). */
const RETIRED_WORKSPACE_SOCKET_COMMANDS = new Set(["list_workstreams", "channel_rails", "space_channels", "sidekick_activity"]);

const SyncFollowUpSchema = z.object({
  workspaceId: z.string().min(1),
  syncTopics: StoredSyncTopicsSchema,
});
type SyncFollowUp = z.infer<typeof SyncFollowUpSchema>;

/** The audience half of `publishSync`'s detail; `memberUserIds` is read elsewhere. */
const SyncAudienceSchema = z.object({
  audienceUserIds: z.array(UserIdSchema).optional(),
  connectionId: z.string().min(1).optional(),
});

/**
 * One regional synchronization and command/control object per workspace.
 *
 * The Electron app keeps one hibernating socket here for workspace-wide query
 * invalidations, directory pages, and user writes. Message commands name their
 * target branch. WorkspaceDO SQL is authoritative for cross-workstream serving
 * state; regional D1 retains only identity, membership, routing,
 * migration/control, and operational audit/telemetry.
 */
/**
 * What the command socket's authorization query answers with. The analytics
 * column is absent on the development path, which selects only the role —
 * optional rather than nullable so that shape stays legal.
 */
interface WorkspaceAuthRoleRow {
  role: AuthContext["role"];
  /**
   * Which relationship this person holds, read here because the socket has to
   * remember it: a guest is excluded from Spaces by the PRD's non-goal 3, and
   * the snapshot publisher deliberately asks nobody anything on the way out
   * (`docs/access-revocation.md`). The answer therefore has to be taken on the
   * way in and carried on the attachment.
   *
   * Absent on the development path, which selects only the role.
   */
  access_class?: "member" | "guest" | null;
  analytics_workspace_id?: string | null;
}

/**
 * The migration runner's component key for this class.
 *
 * One constant because two call sites need the identical value: the runner
 * keys the object's schema ledger by it, and the migration report keys the
 * tracker's component rollup by it. Two literals that drift put an object
 * under a component its own ledger does not use, which shows up as a silent
 * miscount rather than an error.
 */
const MIGRATION_COMPONENT = "workspace_do";

/** What a parent id this object hosts no Canvas or Sidekick for answers. */
const NO_HOSTED_PARENT_AUTHORITY: ConversationParentAuthorityResult = Object.freeze({
  exists: false, authorityGeneration: 0, archived: false,
});

export class WorkspaceDO extends ScheduledDurableObject<Env> {
  private readonly state: DurableObjectState;
  private readonly initialized: Promise<void>;
  /** This object's own `WORKSPACE_DOS` name; see {@link selfObjectName}. */
  private readonly searchPublications = new Map<string, Promise<void>>();
  private readonly resourceSearchPace: ResourceSearchPace = { nextBatchAt: 0 };
  private readonly channelMessageSearchPace: ResourceSearchPace = { nextBatchAt: 0 };
  private objectName: string | null = null;
  /**
   * When this instance last ran any socket callback: one of the signals the
   * first-frame watch reads as "still hearing sockets". In memory only, so a
   * hibernation wake forgets it; `socket-first-frame-watch.ts` names the two
   * signals that survive one.
   */
  private lastSocketEventAt: number | null = null;
  /** When the newest meter `publishUsage` sent was read. */
  private lastUsageReadAtMs: number | null = null;
  /**
   * `WORKSPACE_SOCKET_FIRST_FRAME_DEADLINE_MS`, held per instance so a runtime
   * test can shorten it and drive the real accept and alarm paths.
   */
  private socketFirstFrameDeadlineMs = WORKSPACE_SOCKET_FIRST_FRAME_DEADLINE_MS;
  /** `WORKSPACE_SOCKET_MISSED_SOCKETS_BEFORE_RESET`, per instance for the same reason. */
  private missedSocketsBeforeReset = WORKSPACE_SOCKET_MISSED_SOCKETS_BEFORE_RESET;
  /**
   * Ledger rows this instance judged missed and held below the reset
   * threshold: logged once, and left out of the alarm's candidates. In memory,
   * so a hibernation wake judges them again, once.
   */
  private heldUnheardSockets = new Set<string>();
  /**
   * Whether this object has the first-frame ledger (migration 71). An object
   * held at schema 57 for meeting-notes retirement does not, and the watch
   * stays off there until the operator finalizes it.
   */
  private unheardLedger = false;
  /** Whether this object has the pinned-artifact update ledger (migration 111). */
  private versionLedger = false;
  /**
   * Channels a directory batch drained from the rail ledger for its own
   * follow-up pass to send (`applyDirectoryBatch`). In memory: a pass that
   * never gets there leaves them for the next pass, and a reconnect reads the
   * waterline regardless.
   */
  private readonly railRowsHeld = new Set<string>();
  /** Content-free phase timings for the alarm invocation currently running. */
  private workspaceAlarmInstrumentation: WorkspaceAlarmInstrumentation | null = null;

  constructor(
    state: DurableObjectState,
    env: Env,
  ) {
    super(state, env);
    assertDurableObjectJurisdiction(state.id, env.AVALON_REGION, env.APP_ENV);
    // Every write, from any entry point, is followed by one drain of the
    // resource version ledger its triggers may have filled, as a microtask:
    // once the synchronous code that wrote, and any transaction around it, has
    // finished. A closure rather than a method, because methods sit behind the
    // retirement gate and a write made by a permitted retirement call must not
    // be refused on its way out; the drain itself is refused once the
    // workspace is retired, which is right.
    let versionDrainScheduled = false;
    this.state = observeSqlWrites(state, () => {
      if (!this.versionLedger || versionDrainScheduled) return;
      versionDrainScheduled = true;
      queueMicrotask(() => {
        try {
          // A new version of any resource, from whichever producer wrote it:
          // every open preview of it moves to the new head.
          const changes = this.state.storage.transactionSync(() => {
            const sql = this.state.storage.sql;
            const drained = drainResourceVersionChanges(sql);
            if (advanceCanvasArtifactRecency(sql, drained)) this.noteCanvasDirectoryMoved();
            return drained;
          });
          if (changes.length > 0) {
            this.publishCanvasList();
            this.publishResourceVersions(readResourceHeads(this.state.storage.sql,
              changes.map((change) => change.resourceId)));
          }
        } catch (error) {
          // Nothing here may throw: this runs outside every entry point.
          if (!isRetirementRefusal(error)) {
            logWarn(this.env, "resource_version_drain_failed", {
              code: diagnosticErrorCode(error, "resource_version_drain_failed"),
            });
          }
        } finally {
          versionDrainScheduled = false;
        }
      });
    });
    // Everything downstream is handed this environment or one derived from it,
    // so a helper that addresses "the WorkspaceDO for this workspace" reaches
    // the object it is already running in rather than the namespace. See
    // `lib/durable-object-self.ts`.
    //
    // The parameter is rebound as well as the field, so the rest of this
    // constructor cannot hand the unregistered environment to something
    // long-lived.
    this.env = env = withDurableObjectSelf(env, {
      namespace: env.WORKSPACE_DOS,
      name: () => this.selfObjectName(),
      id: state.id,
      instance: this,
    });
    this.initialized = this.initializeDurableObject(async () => {
      await this.applyMigrations(() => applyMeetingRetirementMigrations({
        storage: state.storage,
        migrations: WORKSPACE_DO_SCHEMA_MIGRATIONS,
        component: MIGRATION_COMPONENT,
        workerVersionId: env.APP_VERSION ?? "unknown",
      }));
      // Held at 57 is terminal now: the operator RPCs that cleared the hold
      // are gone, so an object here misses every later migration. Say so on
      // every wake rather than fail quietly.
      if (state.storage.sql.exec<{ version: number }>(
        "SELECT COALESCE(MAX(version), 0) AS version FROM _sql_schema_migrations",
      ).one().version === 57) {
        logError(env, "workspace_meeting_retirement_held", { workspace_id: this.workspaceId() });
      }
      this.detectUnheardLedger();
      await this.armNextAlarm();
    });
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  protected override migrationPlan(): DurableObjectMigrationPlan {
    return {
      component: MIGRATION_COMPONENT,
      className: "WorkspaceDO",
      migrations: WORKSPACE_DO_SCHEMA_MIGRATIONS,
    };
  }

  protected override migrationsReady(): Promise<void> {
    return this.initialized;
  }

  /** Generic platform writer. Producers supply the authority basis. */
  async upsertImpersonationRelationships(input: unknown): Promise<{ active: number }> {
    await this.initialized;
    const request = UpsertImpersonationRelationshipsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = new WorkspaceImpersonationStorage(this.state.storage).upsert({
      ...request,
      now: new Date().toISOString(),
    });
    // Who an operator may act as is their reach too: a surface that lists the
    // people they may act as rereads on it. Each operator is told about themselves.
    return result;
  }

  /** Exact directed authorization read for an impersonation-aware surface. */
  async authorizeImpersonation(input: unknown) {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema,
      impersonatorUserId: UserIdSchema,
      representedUserId: UserIdSchema,
    }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return {
      relationship: new WorkspaceImpersonationStorage(this.state.storage).authorize(
        request.workspaceId,
        request.impersonatorUserId,
        request.representedUserId,
      ),
    };
  }

  /** Active targets only. Membership is deliberately rechecked by the regional service. */
  async listImpersonationRelationships(input: unknown) {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema,
      impersonatorUserId: UserIdSchema,
    }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return {
      relationships: new WorkspaceImpersonationStorage(this.state.storage)
        .list(request.workspaceId, request.impersonatorUserId),
    };
  }

  /** Revocation by exact pair or producer-owned authority basis. */
  async revokeImpersonationRelationships(input: unknown): Promise<{ revoked: number }> {
    await this.initialized;
    const request = RevokeImpersonationRelationshipsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const { revoked } = new WorkspaceImpersonationStorage(this.state.storage).revoke({
      workspaceId: request.workspaceId,
      ...(request.authorityBasis ? { authorityBasis: request.authorityBasis } : {}),
      ...(request.impersonatorUserId ? { impersonatorUserId: request.impersonatorUserId } : {}),
      ...(request.representedUserId ? { representedUserId: request.representedUserId } : {}),
      now: new Date().toISOString(),
    });
    return { revoked };
  }

  /** Internal host RPCs: callers resolve execution/resource authority before changing membership. */
  async ensureAgentTeam(input: { workspaceId: string; originAgentId: AgentId }): Promise<{ teamId: string }> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, originAgentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return { teamId: new AgentTeamStorage(this.state.storage).ensureTeam(request.originAgentId) };
  }

  async joinAgentTeam(input: { workspaceId: string; teamId: string; agentId: AgentId }): Promise<{ joined: true }> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, teamId: AgentIdSchema, agentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    new AgentTeamStorage(this.state.storage).addMember(request.teamId, request.agentId);
    return { joined: true };
  }

  async registerAgentDelegation(input: { workspaceId: string; teamId: string; ownerAgentId: AgentId; agentId: AgentId }): Promise<AgentTeamResult<{ registered: true }>> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, teamId: AgentIdSchema, ownerAgentId: AgentIdSchema, agentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return agentTeamResult(() => {
      new AgentTeamStorage(this.state.storage).recordDelegation(request.teamId, request.ownerAgentId, request.agentId);
      return { registered: true as const };
    });
  }

  async listAgentTeammates(input: { workspaceId: string; teamId: string; requesterAgentId: AgentId }): Promise<AgentTeamResult<{ agentIds: AgentId[] }>> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, teamId: AgentIdSchema, requesterAgentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return agentTeamResult(() => ({ agentIds: new AgentTeamStorage(this.state.storage).members(request.teamId, request.requesterAgentId) }));
  }

  async resolveAgentMessage(input: {
    workspaceId: string; messageId: string; senderAgentId: AgentId;
    recipientAgentId?: AgentId; replyToMessageId?: string; preferredTeamId?: string;
  }): Promise<AgentTeamResult<AgentMessageRoute>> {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema, messageId: IdSchema, senderAgentId: AgentIdSchema,
      recipientAgentId: AgentIdSchema.optional(), replyToMessageId: IdSchema.optional(),
      preferredTeamId: AgentIdSchema.optional(),
    }).refine((value) => (value.recipientAgentId === undefined) !== (value.replyToMessageId === undefined),
      "Specify a recipient or a received message, never both.").parse(input);
    this.assertWorkspace(request.workspaceId);
    return agentTeamResult(() => {
      const teams = new AgentTeamStorage(this.state.storage);
      const route = request.replyToMessageId !== undefined
        ? teams.replyRoute(request.replyToMessageId, request.senderAgentId)
        : {
            teamId: teams.sharedTeam(request.senderAgentId, AgentIdSchema.parse(request.recipientAgentId), request.preferredTeamId),
            senderAgentId: request.senderAgentId,
            recipientAgentId: AgentIdSchema.parse(request.recipientAgentId),
          };
      return teams.recordMessage({ messageId: request.messageId, ...route });
    });
  }

  async agentOwner(input: { workspaceId: string; agentId: AgentId }): Promise<AgentTeamResult<{ agentId: AgentId | null }>> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, agentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return agentTeamResult(() => ({ agentId: new AgentTeamStorage(this.state.storage).owner(request.agentId) }));
  }

  async ownedAgentDescendants(input: { workspaceId: string; agentId: AgentId }): Promise<{ agentIds: AgentId[] }> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, agentId: AgentIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return { agentIds: new AgentTeamStorage(this.state.storage).ownedDescendants(request.agentId) };
  }

  // ---------------------------------------------------------------------------
  // Hosted conversation parents.
  //
  // Every Channel's and Space's parent authority lives in this object, keyed by
  // parent id; `hosted-parent.ts` holds the logic and
  // `docs/hosted-conversation-parents.md` owns the design. The methods below
  // keep the names and shapes the parent objects answered to, so a caller
  // changes which stub it holds and nothing else.
  //
  // A write applies its directory step in its own transaction, rather than
  // over a Queue and back; only work that leaves this object waits in the
  // parent outbox, which the alarm drains.
  // ---------------------------------------------------------------------------

  /**
   * Follow-ups recorded by hosted Canvas and Sidekick writes, run after their
   * commit. Each carries the row's JSON: a follow-up rolled back with an outer
   * transaction leaves an id a later row may reuse, and only the row it names
   * is run.
   */
  private readonly pendingSyncFollowUps: { id: number; json: string }[] = [];

  private static readonly LOCAL_PARENT_EFFECT_KINDS = new Set(["directory_common", "directory_user", "scope_grant_directory"]);

  // The conversation-parent contract.

  /**
   * Which kind of hosted parent an id names, with its authority, and, when a
   * viewer is named, that viewer's decision too: opening a conversation is
   * then one call to this object rather than a resolve and a check in turn.
   * `null` kind is an id this object hosts no Canvas or Sidekick for. A
   * Thread's or Channel's id is one of those: both are retired (plan step C-2).
   */
  async resolveHostedParent(input: {
    workspaceId: string;
    parentId: string;
    viewer?: Omit<ConversationParentAuthorizeViewerRequest, "workspaceId" | "parentId">;
  }): Promise<{
    kind: "automation" | "canvas" | null;
    authority: ConversationParentAuthorityResult;
    viewer?: ConversationParentAuthorizeViewerResult;
  }> {
    const request = z.object({ workspaceId: WorkspaceIdSchema, parentId: IdSchema }).parse(input);
    const hosted = await this.hostedConversationParent(request.parentId, request.workspaceId);
    if (!hosted) return { kind: null, authority: NO_HOSTED_PARENT_AUTHORITY };
    const authority = hosted.authority({ workspaceId: request.workspaceId, parentId: request.parentId });
    if (!input.viewer || !authority.exists) return { kind: authority.exists ? hosted.parentKind : null, authority };
    const viewer = await hosted.authorizeViewer({ ...input.viewer, workspaceId: request.workspaceId, parentId: request.parentId });
    return { kind: hosted.parentKind, authority, viewer };
  }

  async authority(input: ConversationParentAuthorityRequest): Promise<ConversationParentAuthorityResult> {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    return hosted ? hosted.authority(input) : NO_HOSTED_PARENT_AUTHORITY;
  }

  async authorizeViewer(input: ConversationParentAuthorizeViewerRequest): Promise<ConversationParentAuthorizeViewerResult> {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    return hosted ? hosted.authorizeViewer(input) : { authorized: false, archived: false };
  }

  async reserveChild(input: ConversationParentReserveChildRequest): Promise<ConversationParentReserveChildResult> {
    return (await this.requireHostedConversationParent(input.parentId, input.workspaceId)).reserveChild(input);
  }

  async reserveAgentChild(input: Parameters<HostedConversation["reserveAgentChild"]>[0]): Promise<ConversationParentReserveChildResult> {
    return (await this.requireHostedConversationParent(input.parentId, input.workspaceId)).reserveAgentChild(input);
  }

  async listChildren(input: ConversationParentListChildrenRequest): Promise<ConversationParentListChildrenResult> {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    return hosted ? hosted.listChildren(input) : { children: [] };
  }

  async childTerminalDeadlines(input: ConversationParentTerminalDeadlinesRequest): Promise<ConversationParentTerminalDeadlinesResult> {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    return hosted ? hosted.childTerminalDeadlines(input) : { items: [] };
  }

  /** A Canvas or Sidekick this object hosts, or a named refusal for any other id. */
  private async requireHostedConversationParent(parentId: string, workspaceId: string): Promise<HostedSidekick | HostedCanvas> {
    const hosted = await this.hostedConversationParent(parentId, workspaceId);
    if (!hosted) throw new ApiError(404, "conversation_parent_not_found", "This conversation's parent does not exist");
    return hosted;
  }

  /**
   * The children a hosted parent knows that the retirement walk has not yet
   * closed. A child receipted by `recordRetiredChild` is left out, so a pass
   * cut off partway through a large parent resumes at the next child rather
   * than waking every closed one again.
   */
  async childrenForRetirement(input: { workspaceId: string; parentId: string }) {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    if (!hosted) return { status: "missing" as const };
    const listing = hosted.childrenForRetirement();
    return listing.status === "ok"
      ? { ...listing, children: this.unretiredChildren(input.parentId, listing.children) }
      : listing;
  }

  private unretiredChildren<T extends { substreamId: string }>(parentId: string, children: T[]): T[] {
    const retired = new Set(this.state.storage.sql.exec<{ substream_id: string }>(
      "SELECT substream_id FROM workspace_retirement_children WHERE parent_id = ?",
      parentId,
    ).toArray().map((row) => row.substream_id));
    return retired.size === 0 ? children : children.filter((child) => !retired.has(child.substreamId));
  }

  /**
   * The parent step of a conversation's effects, delivered by the activity
   * Queue consumer. The directory step lands in the same transaction. The
   * people the effects name are learned before it, so the transaction does
   * not have to stop for D1.
   */
  async receiveChildEffects(input: ReceiveChildEffectsRequest) {
    // Parsed before anything is written: the first envelope decides which
    // parent is served and, on a new object, the object's own identity.
    const request = parseRpcInput(ReceiveChildEffectsRequestSchema, input, "receive_child_effects");
    const envelope = request.envelopes[0]!;
    if (envelope.parentKind === "automation") {
      return this.sidekickCall(envelope.parentId, envelope.workspaceId,
        (sidekick) => sidekick.receiveChildEffects(request));
    }
    if (envelope.parentKind === "canvas") {
      const canvas = await this.hostedCanvas(envelope.parentId, envelope.workspaceId);
      // A Canvas's row is written before its Chat exists, so a Chat with no
      // row is one `discardIfBlank` deleted. What it sent before the delete is
      // acknowledged unapplied, not redelivered into the dead-letter queue.
      if (!this.isCanvasParent(envelope.parentId)) {
        logWarn(this.env, "canvas_effect_for_deleted_canvas", { canvas_id: envelope.parentId, envelopes: request.envelopes.length });
        return { accepted: request.envelopes.map(({ messageId, payloadHash }) => ({ messageId, payloadHash })), notificationIntentIds: [] };
      }
      return this.canvasWrite(() => canvas.receiveChildEffects(request));
    }
    // A Thread's or Space's effect: the envelope admits the retired kinds so
    // the refusal is named here and the message dead-letters loudly, rather
    // than being dropped at the Queue boundary. Nothing hosts those parents.
    // The message is the code with the kind: an RPC hop keeps only the message.
    throw new ApiError(409, "conversation_parent_kind_retired", `conversation_parent_kind_retired:${envelope.parentKind}`,
      undefined, `conversation_parent_kind_retired:${envelope.parentKind}`);
  }

  async listAuthorizationChildren(input: ConversationParentAuthorityRequest): Promise<{ substreamIds: string[] }> {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    return hosted
      ? hosted.authorizationDiscoveryChildren({ workspaceId: asWorkspaceId(input.workspaceId), parentId: input.parentId })
      : { substreamIds: [] };
  }

  /** A Sidekick's authorization facts, which are shaped unlike a Channel's. */
  async sidekickReadAuthorizationFacts(input: Parameters<HostedSidekick["readAuthorizationFacts"]>[0]) {
    const sidekick = await this.sidekickParent(input.parentId, input.workspaceId);
    if (!sidekick) return { exists: false as const, validatedAt: Date.now() };
    return sidekick.readAuthorizationFacts(input);
  }

  /**
   * A hosted conversation's authorization facts, a Sidekick's or a Canvas's,
   * each tagged by kind, in one call; `exists: false` when the id is neither.
   */
  async hostedConversationAuthorizationFacts(input: Parameters<HostedSidekick["readAuthorizationFacts"]>[0]) {
    const hosted = await this.hostedConversationParent(input.parentId, input.workspaceId);
    if (hosted instanceof HostedCanvas) return { kind: "canvas" as const, ...await hosted.readAuthorizationFacts(input) };
    if (hosted instanceof HostedSidekick) return { kind: "automation" as const, ...hosted.readAuthorizationFacts(input) };
    return { kind: null, exists: false as const, validatedAt: Date.now() };
  }

  /** The hosted conversation an id names, a Sidekick or a Canvas; `null` for anything else. */
  private async hostedConversationParent(parentId: string, workspaceId?: string): Promise<HostedSidekick | HostedCanvas | null> {
    return await this.sidekickParent(parentId, workspaceId) ?? await this.canvasParent(parentId, workspaceId);
  }

  // ---------------------------------------------------------------------------
  // Hosted Sidekicks. `HostedSidekick` is the Sidekick's parent; these lend it
  // this object's storage and the Organization facts it reads. See
  // docs/hosted-conversation-parents.md and docs/automation-lifecycle.md.
  // ---------------------------------------------------------------------------

  /** Set by a hosted Sidekick write that moved a directory row; the sidebar list is published after it. */
  private sidekickDirectoryMoved = false;
  /** Readers whose read of a Sidekick's shared conversation moved; see `publishSidekickList`. */
  private readonly sidekickReadersMoved = new Set<string>();

  private queueSidekickSourcesForUsers(userIds: readonly string[]): boolean {
    if (userIds.length === 0) return false;
    const targets = this.state.storage.sql.exec<{ automation_id: string }>(
      `SELECT DISTINCT directory.automation_id FROM automation_directory directory
         JOIN sidekick_sources source ON source.sidekick_id=directory.automation_id
        WHERE directory.lifecycle='active' AND directory.evaluator_projection_json<>'[]'
          AND source.user_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(userIds),
    ).toArray();
    const host = this.hostedSidekickHost();
    for (const target of targets) new HostedSidekick(host, target.automation_id).scheduleSourceReconciliation();
    return targets.length > 0;
  }

  // ---------------------------------------------------------------------------
  // Hosted Canvases. `HostedCanvas` is a Canvas's parent; these lend it this
  // object's storage and relationships. See docs/canvases.md.
  // ---------------------------------------------------------------------------

  /**
   * What decided who may open each writer Sidekick's Canvases when this
   * instance last saw its directory row (`noteWriterReaders`). In memory: a
   * fresh instance marks the list once on a Sidekick's first touch, which
   * costs one extra push and never a missed one. Written inside the touching
   * transaction, so a Sidekick call or alarm that throws forgets its entry:
   * the write may have rolled back, and a remembered value it never committed
   * would hide the same change when it does.
   */
  private readonly writerSidekickReaders = new Map<string, string>();
  /**
   * Per person, the last relay ticket issued (`relayTicket`). In memory and
   * floored at the clock, so a ticket issued after an eviction is still newer
   * than any before it; what each socket was last sent is on the socket.
   */
  private readonly relayTicketsIssued = new Map<string, number>();
  /** What each attached Sidekick's Canvases showed of it when this instance last saw its row; see `noteAttachedSidekickFace`. In memory, as above. */
  private readonly attachedSidekickFaces = new Map<string, string>();
  /** Set by a hosted Canvas write that moved a directory row; the Canvas list is published after it. */
  private canvasDirectoryMoved = false;
  /** Readers whose read of a Canvas's Chat moved; see `publishCanvasList`. */
  private readonly canvasReadersMoved = new Set<string>();

  /** Whether an id names a Canvas: its directory row. Asked before the Channel fallback. */
  private isCanvasParent(parentId: string): boolean {
    return this.state.storage.sql.exec(
      `SELECT 1 FROM canvas_directory WHERE canvas_id = ? LIMIT 1`, parentId,
    ).toArray().length > 0;
  }

  private hostedCanvasHost(): HostedCanvasHost {
    return {
      env: this.env,
      storage: this.state.storage,
      alarms: this.scheduledAlarms,
      readRelationship: (workspaceId, userId) => this.readRelationship(workspaceId, userId),
      noteRelationship: (relationship) => this.noteRelationship(relationship),
      noteCanvasReadChanged: (userId) => {
        this.state.storage.sql.exec(
          `UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'canvases'`,
        );
        this.canvasReadersMoved.add(userId);
      },
      noteCanvasDirectoryChanged: () => this.noteCanvasDirectoryMoved(),
      noteAttachedCanvasChanged: (canvasId) => this.noteAttachedCanvasMoved(canvasId),
      archiveMadeSidekicks: (canvasId, now) => {
        const host = this.hostedSidekickHost();
        for (const sidekickId of this.madeSidekickIds(canvasId)) {
          if (new HostedSidekick(host, sidekickId).archiveWithCanvas(now)) this.madeSidekicksArchived.push(sidekickId);
        }
      },
      noteActivityChanged: (userId) => this.noteActivityMoved(userId),
      noteActivityReadMoved: (userId, parentId) => this.noteActivityReadMoved(userId, parentId),
    };
  }

  /** A Canvas some Sidekick is attached to changed what that Sidekick's card says of it: the Sidekick list moves. One indexed probe. */
  private noteAttachedCanvasMoved(canvasId: string): void {
    const sql = this.state.storage.sql;
    if (sql.exec(`SELECT 1 FROM sidekick_conversation_attachments WHERE parent_kind = 'canvas' AND parent_id = ? LIMIT 1`, canvasId)
      .toArray().length === 0) return;
    sql.exec(`UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'automations'`);
    this.sidekickDirectoryMoved = true;
  }

  /** Sidekicks a Canvas archive archived in its transaction, owed `afterSidekickRegistrations` once it commits. */
  private madeSidekicksArchived: string[] = [];

  /** The Sidekicks a Canvas's Chat made that are not archived (the `made_here` attachments). */
  private madeSidekickIds(canvasId: string): string[] {
    return this.state.storage.sql.exec<{ automation_id: string }>(
      `SELECT attachment.automation_id FROM sidekick_conversation_attachments attachment
         JOIN automation_directory directory ON directory.automation_id = attachment.automation_id
        WHERE attachment.parent_kind = 'canvas' AND attachment.parent_id = ? AND attachment.substream_id = '0'
          AND attachment.made_here = 1 AND directory.lifecycle <> 'deleted'
        ORDER BY attachment.automation_id`,
      canvasId,
    ).toArray().map((row) => row.automation_id);
  }

  /**
   * Every viewer's Canvas list moved: a row, its participants, or who is in
   * one. The waterline advances, since a client applies only a newer one.
   */
  private noteCanvasDirectoryMoved(): void {
    this.state.storage.sql.exec(
      `UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'canvases'`,
    );
    this.canvasDirectoryMoved = true;
  }

  /** The hosted parent for a Canvas id; `null` for an id that names no Canvas. */
  private async canvasParent(parentId: string, workspaceId?: string): Promise<HostedCanvas | null> {
    await this.initialized;
    if (!this.isCanvasParent(parentId)) return null;
    if (workspaceId !== undefined) await this.ensureParentWorkspace(workspaceId);
    return new HostedCanvas(this.hostedCanvasHost(), parentId);
  }

  /** A Canvas for a method that may also create it. */
  private async hostedCanvas(canvasId: string, workspaceId: string): Promise<HostedCanvas> {
    await this.initialized;
    await this.ensureParentWorkspace(workspaceId);
    return new HostedCanvas(this.hostedCanvasHost(), canvasId);
  }

  /** Run a hosted Canvas write, then publish what it moved and arm what it scheduled. */
  private async canvasWrite<T>(run: () => Promise<T> | T): Promise<T> {
    try {
      return await run();
    } finally {
      // A no-op unless the write archived a Sidekick the Canvas made.
      this.publishSidekickList();
      this.publishCanvasList();
      this.publishActivityList();
      await this.afterHostedWrite();
    }
  }

  /** Create a Canvas's directory row; see `HostedCanvas.create`. */
  async canvasCreate(input: Parameters<HostedCanvas["create"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.create(input));
  }

  /** A Canvas as one reader sees it; see `HostedCanvas.detail`. */
  async canvasDetail(input: Parameters<HostedCanvas["detail"]>[0]) {
    return (await this.hostedCanvas(input.canvasId, input.workspaceId)).detail(input);
  }

  /** Archive for everyone and close the conversations it no longer admits. */
  async canvasArchive(input: Parameters<HostedCanvas["archive"]>[0]): Promise<void> {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    await this.canvasWrite(async () => {
      this.madeSidekicksArchived = [];
      canvas.archive(input);
      this.broadcastPresence();
      // A Sidekick attached to it names it on its dashboard card.
      this.noteAttachedCanvasMoved(input.canvasId);
      // What `HostedSidekick.remove` owes after its own archive commits: the
      // Sidekicks this archive took with it stop matching connector events.
      const archived = this.madeSidekicksArchived;
      this.madeSidekicksArchived = [];
      for (const sidekickId of archived) await this.afterSidekickRegistrations(sidekickId, null, []);
    });
  }

  /** See `HostedCanvas.discardIfBlank`; a blank Canvas has no Sidekick, so none of `canvasArchive`'s follow-up is owed. */
  async canvasDiscardIfBlank(input: Parameters<HostedCanvas["discardIfBlank"]>[0]): Promise<{ discarded: boolean }> {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => {
      const result = canvas.discardIfBlank(input);
      if (result.discarded && input.commit) this.broadcastPresence();
      return result;
    });
  }

  /** Record the artifact a publish attached to a Canvas; `noted: false` for an id that is no Canvas or a second artifact it refused. See `HostedCanvas.noteArtifact`. */
  async canvasNoteArtifact(input: Parameters<HostedCanvas["noteArtifact"]>[0]) {
    const canvas = await this.canvasParent(input.canvasId, input.workspaceId);
    if (!canvas) return { noted: false };
    return this.canvasWrite(() => canvas.noteArtifact(input));
  }

  /**
   * Which Canvas a Sidekick run publishes into: the one named, or else the
   * Canvas the Sidekick was made in (its `made_here` attachment). Either must
   * be attached to this Sidekick, which is the one publish grant. A run never
   * makes a Canvas: with none named and none it was made in, it is refused
   * `canvas_required`.
   */
  async canvasForSidekickRun(rawInput: { workspaceId: string; sidekickId: string; runId: string; canvasId: string | null; userId?: string | null }):
    Promise<{ canvasId: string }> {
    await this.initialized;
    const input = parseRpcInput(CanvasForSidekickRunRequestSchema, rawInput, "canvas_for_sidekick_run");
    this.assertWorkspace(input.workspaceId);
    const sql = this.state.storage.sql;
    const canvasId = input.canvasId ?? sql.exec<{ parent_id: string }>(
      `SELECT parent_id FROM sidekick_conversation_attachments
        WHERE automation_id = ? AND parent_kind = 'canvas' AND substream_id = '0' AND made_here = 1
        ORDER BY attached_at LIMIT 1`, input.sidekickId,
    ).toArray()[0]?.parent_id ?? null;
    if (canvasId === null) throw new ApiError(409, "canvas_required", "This Sidekick was not made in a Canvas, so a run must name one");
    const row = sql.exec<CanvasRow>(
      `SELECT * FROM canvas_directory WHERE canvas_id = ? AND workspace_id = ?`, canvasId, input.workspaceId,
    ).toArray()[0];
    if (!row || !sidekickAttachedToCanvas(sql, input.sidekickId, canvasId)) {
      throw new ApiError(404, "canvas_not_attached_to_sidekick", "This Sidekick is not attached to that Canvas");
    }
    if (row.archived_at !== null) throw new ApiError(409, "canvas_archived", "This Canvas was archived");
    // The attachment is the Sidekick's own reach and is all a run a
    // schedule or an event started needs. A run a person asked for, and a
    // loop with no run row, are held to what their person can open
    // (`sidekickReach`).
    const reach = this.sidekickReach(input.sidekickId, input.runId, input.userId ?? null);
    if (!reach.itself) {
      const relationship = reach.userId === null ? null : await this.readRelationship(input.workspaceId, reach.userId);
      const actorRole = relationship?.status === "active" && relationship.accessClass === "member" ? relationship.role ?? "member" : null;
      if (reach.userId === null || relationship?.status !== "active" || !canvasReaderAllows(row, { userId: reach.userId, actorRole }, sql)) {
        throw new ApiError(403, "canvas_access_denied", "The person this run acts as cannot open that Canvas");
      }
    }
    return { canvasId };
  }

  /**
   * The Canvas list one person sees, as their sidebar socket would send it,
   * for a client that holds no socket (`GET /canvases`, the MCP server).
   */
  async canvasListFor(input: { workspaceId: string; userId: string; accessClass: "member" | "guest"; titleQuery?: string }) {
    await this.initialized;
    this.assertWorkspace(input.workspaceId);
    return canvasSidebarRows(this.state.storage.sql, { userId: input.userId, member: input.accessClass === "member" },
      this.presentByCanvas(), SIDEBAR_LIST_LIMIT, canvasAppearanceReporter(this.env), input.titleQuery ?? null);
  }

  /**
   * The Canvases here shared with this person, for their lists in their other
   * Organizations (`docs/canvas-share-federation.md`): only for a guest of
   * this Organization, and only the Canvases they were explicitly added to.
   * Anyone else gets none, decided here every time a list is built.
   */
  async guestSharedCanvases(rawInput: { workspaceId: string; userId: string }) {
    await this.initialized;
    const input = parseRpcInput(SharedCanvasesPersonSchema, rawInput, "guest_shared_canvases");
    this.assertWorkspace(input.workspaceId);
    const relationship = await this.readRelationship(input.workspaceId, input.userId);
    if (relationship?.accessClass !== "guest" || relationship.status !== "active") return [];
    return guestSharedCanvases(this.state.storage.sql, input.userId, canvasAppearanceReporter(this.env));
  }

  /**
   * A ticket for a frame about to be built for one person here, taken before
   * the build reads anything. Tickets are strictly increasing per person, so
   * two builds are always ordered, even ones started in the same millisecond.
   * `null` when the person has no socket here to send it to: a socket that
   * subscribes later asks for its own build.
   */
  async relayTicket(rawInput: { workspaceId: string; userId: string }): Promise<number | null> {
    await this.initialized;
    const input = parseRpcInput(SharedCanvasesPersonSchema, rawInput, "relay_ticket");
    this.assertWorkspace(input.workspaceId);
    if (!this.state.getWebSockets().some((socket) => relayAdmits(readAttachment(socket), input.userId))) return null;
    const ticket = Math.max(Date.now(), (this.relayTicketsIssued.get(input.userId) ?? 0) + 1);
    this.relayTicketsIssued.set(input.userId, ticket);
    return ticket;
  }

  /**
   * Send a person's shared-Canvas frame, built by the Worker, to their
   * subscribed sockets here. A socket that was already sent a frame with a
   * newer or equal ticket (`relayTicket`) skips it, so a slow build cannot
   * land after a newer one; the mark is kept on the socket's attachment, so
   * it holds across hibernation. A support session's sockets never get it:
   * the frame spans Organizations its grant does not cover.
   */
  async relayToPerson(rawInput: { workspaceId: string; userId: string; ticket: number; frame: string }): Promise<void> {
    await this.initialized;
    const input = parseRpcInput(SharedCanvasesPersonSchema.extend({ ticket: z.number().int().nonnegative(), frame: z.string() }),
      rawInput, "relay_to_person");
    this.assertWorkspace(input.workspaceId);
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!relayAdmits(attachment, input.userId)) continue;
      if ((attachment.sharedCanvasesTicket ?? -1) >= input.ticket) continue;
      socket.serializeAttachment({ ...attachment, sharedCanvasesTicket: input.ticket });
      sendSidebarListFrame(socket, input.frame);
    }
  }

  /** The Canvases a Sidekick writes that this viewer may open; see `canvasesWrittenBy`. */
  async canvasesWrittenBySidekick(input: { workspaceId: string; sidekickId: string; actor: { userId: string; actorRole: "owner" | "admin" | "member" | null } }) {
    await this.initialized;
    this.assertWorkspace(input.workspaceId);
    return canvasesWrittenBy(this.state.storage.sql, input.sidekickId, input.actor, canvasAppearanceReporter(this.env));
  }

  /** A Sidekick's name as its directory row holds it, for a post written in its name. */
  async sidekickDisplayName(rawInput: { workspaceId: string; sidekickId: string }): Promise<string> {
    await this.initialized;
    const input = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, sidekickId: IdSchema }), rawInput, "sidekick_display_name");
    this.assertWorkspace(input.workspaceId);
    return this.state.storage.sql.exec<{ title: string }>(
      `SELECT title FROM automation_directory WHERE automation_id = ?`, input.sidekickId,
    ).toArray()[0]?.title || "New Sidekick";
  }

  /**
   * What Rally is told about the Canvas whose Chat it answers in: its title
   * and its artifacts at their current versions. A host read for a run the
   * conversation already admitted, so it names no viewer; `null` for an id
   * that is no Canvas.
   */
  async canvasContext(rawInput: { workspaceId: string; canvasId: string }) {
    const input = parseRpcInput(CanvasContextRequestSchema, rawInput, "canvas_context");
    const canvas = await this.canvasParent(input.canvasId, input.workspaceId);
    const row = canvas?.row();
    if (!canvas || !row || row.archived_at !== null || row.workspace_id !== input.workspaceId) return null;
    return { canvasId: row.canvas_id, title: row.title, writerSidekickId: row.writer_sidekick_id,
      artifacts: canvas.agentArtifacts(), sidekicks: canvas.sidekicks() };
  }

  /**
   * What a Sidekick's run is told about the Canvases it was attached to: each
   * one's title and artifacts, as `canvasContext` gives a Canvas's own Chat.
   * Every Canvas attached to it, Canvases its runs made before runs stopped
   * making them included, since a run names one of these to publish into;
   * and only those the acting person may open now.
   */
  async sidekickCanvasContext(rawInput: { workspaceId: string; sidekickId: string; userId: string | null; runId?: string }) {
    await this.initialized;
    const input = parseRpcInput(SidekickCanvasContextRequestSchema, rawInput, "sidekick_canvas_context");
    this.assertWorkspace(input.workspaceId);
    const sql = this.state.storage.sql;
    const attached = sql.exec<CanvasRow>(
      `SELECT canvas.* FROM sidekick_conversation_attachments attachment
         JOIN canvas_directory canvas ON canvas.canvas_id = attachment.parent_id
        WHERE attachment.automation_id = ?1 AND attachment.parent_kind = 'canvas' AND attachment.substream_id = '0'
          AND canvas.workspace_id = ?2 AND canvas.archived_at IS NULL
        ORDER BY attachment.attached_at, attachment.parent_id`,
      input.sidekickId, input.workspaceId,
    ).toArray();
    if (attached.length === 0) return [];
    const host = this.hostedCanvasHost();
    const context = (rows: readonly CanvasRow[]) => rows.map((row) => ({
      canvasId: row.canvas_id, title: row.title, artifacts: new HostedCanvas(host, row.canvas_id).agentArtifacts(),
    }));
    // A run a schedule or an event started is told every Canvas the Sidekick
    // is attached to: that is its own reach. A run a person asked for, the
    // wizard, and a loop with no run row are told those their person can open
    // (`sidekickReach`).
    const reach = this.sidekickReach(input.sidekickId, input.runId, input.userId);
    if (reach.itself) return context(attached);
    const person = reach.userId;
    if (person === null) return [];
    const relationship = await this.readRelationship(input.workspaceId, person);
    if (relationship?.status !== "active") return [];
    const actorRole = relationship.accessClass === "member" ? relationship.role ?? "member" : null;
    return context(attached.filter((row) => canvasReaderAllows(row, { userId: person, actorRole }, sql)));
  }

  /** Retitle a Canvas or choose its appearance; see `HostedCanvas.update`. */
  async canvasUpdate(input: Parameters<HostedCanvas["update"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.update(input));
  }

  /** Whether a member who cannot open a Canvas may ask to; see `HostedCanvas.access`. */
  async canvasAccess(input: Parameters<HostedCanvas["access"]>[0]) {
    return (await this.hostedCanvas(input.canvasId, input.workspaceId)).access(input);
  }

  /** The Canvases that send notices this person gets or, as a member, could join to get, with their choice for each. */
  async canvasNoticeChoices(input: unknown): Promise<CanvasNoticeChoices> {
    await this.initialized;
    const request = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema,
      member: z.boolean() }), input, "canvas_notice_choices");
    this.assertWorkspace(request.workspaceId);
    return { canvases: canvasNoticeChoicesFor(this.state.storage.sql, request.workspaceId, request.userId, request.member) };
  }

  /** Choose one's channels for a Canvas's notices; see `HostedCanvas.setNoticeChoice`. */
  async canvasSetNoticeChoice(input: Parameters<HostedCanvas["setNoticeChoice"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.setNoticeChoice(input));
  }

  /**
   * Turn on, or send, the notices of the Canvas a loop works on, for the
   * `rally:notifications` tools (docs/PRDs/2026-11-14_canvas-notices). The
   * Canvas is the loop's own for a Canvas's Chat or its background agents;
   * for a Sidekick's loops it is the one Canvas the Sidekick is attached to,
   * counted before any access filter, so two attachments are never read as
   * one. Reach follows `sidekickReach`: a run nobody asked for reaches its
   * Canvas by the attachment, anyone else only if their person can open it.
   * Answers a refusal with its code rather than throwing, which an RPC would
   * reduce to a bare error.
   */
  async canvasNotices(input: {
    workspaceId: string;
    loop: { parentKind: "canvas" | "automation"; parentId: string; reachRunId?: string; actingUserId: string | null };
    action: { kind: "register"; purpose: string; operationId: string } | { kind: "send"; title: string; body: string; sourceId: string };
  }): Promise<
    | { outcome: "registered"; canvasId: string; purpose: string; changed: boolean }
    | { outcome: "sent"; canvasId: string; recipients: number }
    | { outcome: "refused"; code: string; available?: { canvasId: string; title: string }[] }
  > {
    await this.initialized;
    this.assertWorkspace(input.workspaceId);
    const sql = this.state.storage.sql;
    // Whether a person may still open a Canvas: an active relationship and
    // the Canvas's own admission, as opening it checks.
    const opens = async (canvas: string, userId: string): Promise<boolean> => {
      const row = sql.exec<CanvasRow>(`SELECT * FROM canvas_directory WHERE canvas_id = ?`, canvas).toArray()[0];
      const relationship = await this.readRelationship(input.workspaceId, userId);
      const actorRole = relationship?.accessClass === "member" ? relationship.role ?? "member" : null;
      return row !== undefined && relationship?.status === "active" && canvasReaderAllows(row, { userId, actorRole }, sql);
    };
    let canvasId: string;
    let agent: { kind: "rally" | "sidekick"; id: string | null; name: string };
    if (input.loop.parentKind === "canvas") {
      canvasId = input.loop.parentId;
      // A Chat's background agent can outlive its person's access.
      if (input.loop.actingUserId !== null && !await opens(canvasId, input.loop.actingUserId)) {
        return { outcome: "refused", code: "canvas_access_denied" };
      }
      agent = { kind: "rally", id: null, name: "Rally" };
    } else {
      const sidekickId = input.loop.parentId;
      const attached = sql.exec<{ canvas_id: string; title: string }>(
        `SELECT canvas.canvas_id, canvas.title FROM sidekick_conversation_attachments attachment
           JOIN canvas_directory canvas ON canvas.canvas_id = attachment.parent_id
          WHERE attachment.automation_id = ?1 AND attachment.parent_kind = 'canvas' AND attachment.substream_id = '0'
            AND canvas.workspace_id = ?2 AND canvas.archived_at IS NULL
            AND (canvas.writer_sidekick_id IS NULL OR canvas.writer_sidekick_id <> ?1)
          ORDER BY attachment.attached_at, attachment.parent_id`,
        sidekickId, input.workspaceId,
      ).toArray();
      const reach = this.sidekickReach(sidekickId, input.loop.reachRunId, input.loop.actingUserId);
      const reaches = async (canvas: string) => reach.itself || (reach.userId !== null && await opens(canvas, reach.userId));
      if (attached.length === 0) return { outcome: "refused", code: "notifications_sidekick_has_no_canvas" };
      if (attached.length > 1) {
        return { outcome: "refused", code: "notifications_sidekick_has_several_canvases",
          available: attached.map((row) => ({ canvasId: row.canvas_id, title: row.title })) };
      }
      canvasId = attached[0]!.canvas_id;
      if (!await reaches(canvasId)) return { outcome: "refused", code: "canvas_access_denied" };
      const name = sql.exec<{ title: string }>(`SELECT title FROM automation_directory WHERE automation_id = ?`, sidekickId).toArray()[0]?.title;
      agent = { kind: "sidekick", id: sidekickId, name: name || "A Sidekick" };
    }
    try {
      const canvas = await this.hostedCanvas(canvasId, input.workspaceId);
      const action = input.action;
      if (action.kind === "register") {
        const registered = await this.canvasWrite(() => canvas.registerNotices({
          workspaceId: input.workspaceId, canvasId, purpose: action.purpose, agent, operationId: action.operationId,
        }));
        return { outcome: "registered", ...registered };
      }
      const sent = await this.canvasWrite(() => canvas.notify({
        workspaceId: input.workspaceId, canvasId, agent, title: action.title, body: action.body, sourceId: action.sourceId,
      }));
      return { outcome: "sent", ...sent };
    } catch (error) {
      if (error instanceof ApiError) return { outcome: "refused", code: error.code };
      throw error;
    }
  }

  /** Join a Canvas's participant list; see `HostedCanvas.join`. */
  async canvasJoin(input: Parameters<HostedCanvas["join"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.join(input));
  }

  /** Ask to open a Canvas; see `HostedCanvas.requestAccess`. */
  async canvasRequestAccess(input: Parameters<HostedCanvas["requestAccess"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.requestAccess(input));
  }

  /** Approve or deny a request to open a Canvas; see `HostedCanvas.decideAccess`. */
  async canvasDecideAccess(input: Parameters<HostedCanvas["decideAccess"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => canvas.decideAccess(input));
  }

  /** Change who can open a Canvas; see `HostedCanvas.setAudience`. */
  async canvasSetAudience(input: Parameters<HostedCanvas["setAudience"]>[0]) {
    const canvas = await this.hostedCanvas(input.canvasId, input.workspaceId);
    return this.canvasWrite(() => this.closingNarrowedConversations(input.workspaceId, [input.canvasId], async () => {
      const detail = await canvas.setAudience(input);
      // Someone the Canvas no longer admits stops being shown in it, and the
      // people still in it are told who is left, before the one Canvas list
      // the write sends.
      this.broadcastPresence();
      return detail;
    }));
  }

  /**
   * Change who can open a Canvas's artifacts as a person named only by id, for
   * an agent run acting as them; see `HostedCanvas.setArtifactAudience`. Their
   * role comes from their relationship, as `artifactDataWriteFacts` reads it.
   * Artifact access never changes who is in the Chat, so no socket closes.
   */
  async canvasSetArtifactAudience(input: {
    workspaceId: string; canvasId: string; userId: string;
    artifactVisibility: "editors" | "workspace" | "public"; personAsked: boolean;
  }) {
    const request = parseRpcInput(z.strictObject({
      workspaceId: WorkspaceIdSchema, canvasId: IdSchema, userId: UserIdSchema,
      artifactVisibility: z.enum(["editors", "workspace", "public"]), personAsked: z.boolean(),
    }), input, "canvas_set_artifact_audience");
    const canvas = await this.hostedCanvas(request.canvasId, request.workspaceId);
    const relationship = await this.readRelationship(request.workspaceId, request.userId);
    // A creator's id outlives their membership; only someone still in the
    // Organization may change who opens its artifacts.
    if (relationship?.status !== "active") return { outcome: "not_found" as const };
    // Anyone with the link is sharing, and sharing needs a real identity: an
    // unclaimed account signs in first (docs/unclaimed-accounts.md). A person
    // who asked is told so; a skill's default settles for the Organization, so
    // a publish does not end in a sign-in prompt nobody asked for.
    let signInForLink = false;
    if (request.artifactVisibility === "public") {
      const account = await this.env.DB.prepare("SELECT unclaimed_at FROM users WHERE id = ?")
        .bind(request.userId).first<{ unclaimed_at: string | null }>();
      if (account?.unclaimed_at) {
        if (request.personAsked) return { outcome: "sign_in_required" as const };
        signInForLink = true;
      }
    }
    const artifactVisibility = signInForLink ? "workspace" as const : request.artifactVisibility;
    const actorRole = relationship.accessClass === "member" ? relationship.role ?? "member" : null;
    return this.canvasWrite(async () => {
      try {
        const result = await canvas.setArtifactAudience({
          workspaceId: request.workspaceId, canvasId: request.canvasId, actor: { userId: request.userId, actorRole },
          artifactVisibility, personAsked: request.personAsked,
        });
        return { ...result, signInForLink };
      } catch (error) {
        // Returned, not thrown: an RPC reduces a thrown ApiError to a bare
        // Error, and the tool owes the model which refusal it was.
        if (error instanceof ApiError && error.status === 403) return { outcome: "not_manager" as const };
        if (error instanceof ApiError && error.status === 404) return { outcome: "not_found" as const };
        throw error;
      }
    });
  }

  /**
   * Run an audience change, then close the open conversation sockets of
   * everyone it took a parent's shared conversation away from.
   *
   * The conversation objects hold those sockets and authorized each one
   * when it connected, so nothing they can see tells them the audience
   * moved. Each person who could open a parent before the write and cannot
   * after it is told through the access-revocation Queue, the mechanism a
   * membership removal uses: a `substream` hop per Canvas conversation, or an
   * `automation` hop that names a Sidekick's conversations, each reaching the
   * conversation object's `revokeSocketAccess`, which closes that person's
   * sockets with `WORKSTREAM_SOCKET_ACCESS_REVOKED_CODE`.
   *
   * Who is asked is everyone this object knows as an active relationship:
   * a person's workspace socket and every Canvas admission read theirs, so
   * anyone holding a conversation socket is among them. The question is the
   * one the conversation's own admission asks (`conversationToolAdmission`),
   * of the shared conversation; a person kept only on a child reconnects to
   * it. A widening, or a change that took nobody away, publishes nothing.
   */
  private async closingNarrowedConversations<T>(workspaceId: string, parentIds: readonly string[], write: () => Promise<T>): Promise<T> {
    const before = await this.conversationReaders(workspaceId, parentIds);
    const result = await write();
    const after = await this.conversationReaders(workspaceId, parentIds);
    for (const parentId of parentIds) {
      const kept = after.get(parentId)!;
      const removed = [...before.get(parentId)!].filter((userId) => !kept.has(userId)).sort();
      if (removed.length === 0) continue;
      const canvas = this.state.storage.sql.exec(`SELECT 1 FROM canvas_directory WHERE canvas_id = ?`, parentId).toArray().length > 0;
      const targets = canvas
        ? new HostedCanvas(this.hostedCanvasHost(), parentId).childRegistry()
          .map((child) => ({ scope: "substream" as const, workstreamId: parentId, substreamId: child.substreamId }))
        : [{ scope: "automation" as const, automationId: parentId }];
      const published = await Promise.all(removed.flatMap((userId) => targets.map((target) => publishAccessRevocation(this.env, {
        reason: "workstream_participant_removed", workspaceId: asWorkspaceId(workspaceId), userId, sessionId: null, target,
      }))));
      logInfo(this.env, "conversation_audience_narrowed", {
        workspace_id: workspaceId, parent_id: parentId, parent_kind: canvas ? "canvas" : "automation",
        removed_user_ids: removed.join(","), revocations: published.length,
        unpublished: published.filter((sent) => !sent).length,
      });
    }
    return result;
  }

  /** Who of the people this object knows may open each parent's shared conversation now. */
  private async conversationReaders(workspaceId: string, parentIds: readonly string[]): Promise<Map<string, Set<string>>> {
    const known = this.state.storage.sql.exec<{ user_id: string; relationship_json: string }>(
      `SELECT user_id, relationship_json FROM workspace_member_status WHERE active = 1 AND relationship_json IS NOT NULL`,
    ).toArray().map((row) => ({ userId: row.user_id, relationship: WorkspaceRelationshipSchema.parse(JSON.parse(row.relationship_json)) }));
    const readers = new Map<string, Set<string>>();
    for (const parentId of parentIds) {
      const admitted = new Set<string>();
      for (const { userId, relationship } of known) {
        const admission = await this.conversationToolAdmission(workspaceId, { parentId, substreamId: "0" }, userId, relationship);
        if (admission.authorized && !admission.archived) admitted.add(userId);
      }
      readers.set(parentId, admitted);
    }
    return readers;
  }

  /**
   * Send the Canvas list what moved since it was last sent: every socket for
   * a change to a Canvas's row or who is in one, or only the sockets of the
   * people whose read of a Chat moved. Read per socket, because the list is
   * scoped to what its viewer may open.
   */
  private publishCanvasList(): void {
    const everyone = this.canvasDirectoryMoved;
    const readers = new Set(this.canvasReadersMoved);
    this.canvasDirectoryMoved = false;
    this.canvasReadersMoved.clear();
    if (!everyone && readers.size === 0) return;
    const occurredAt = new Date().toISOString();
    const waterline = this.canvasListWaterline();
    const present = this.presentByCanvas();
    const activity = new Map<string, { backgroundAgents: number; sidekicks: number }>();
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment?.subscribed || (!everyone && !readers.has(attachment.userId))) continue;
      const frame = this.sidebarListFrame("workspace_canvas_list", attachment.userId, () => WorkspaceCanvasListEventSchema.parse({
        type: "workspace_canvas_list", occurredAt, waterline, items: this.canvasList(attachment, present, activity),
      }));
      if (frame !== null) sendSidebarListFrame(socket, frame);
    }
  }

  /**
   * One socket's sidebar list push, read and checked, or null after logging
   * why it could not be built: a list that fails its read or its own schema
   * is a defect to see, named by the failing field, not a push to drop
   * silently. The socket keeps its last list; its next push or reconnect
   * brings the current one.
   */
  private sidebarListFrame(event: string, userId: string, build: () => unknown): string | null {
    try {
      return JSON.stringify(build());
    } catch (error) {
      logWarn(this.env, `${event}_unpublished`, {
        workspace_id: this.workspaceId(), user_id: userId, code: diagnosticErrorCode(error, `${event}_unbuilt`),
      });
      return null;
    }
  }

  private canvasListWaterline(): number {
    return this.state.storage.sql.exec<{ waterline: number }>(
      `SELECT waterline FROM workspace_sidebar_list_state WHERE list = 'canvases'`,
    ).toArray()[0]?.waterline ?? 0;
  }

  /** One socket's Canvas list; see `canvasSidebarRows`. */
  private canvasList(attachment: WorkspaceSocketAttachment, present = this.presentByCanvas(),
    activity = new Map<string, { backgroundAgents: number; sidekicks: number }>()) {
    return canvasSidebarRows(this.state.storage.sql,
      { userId: attachment.userId, member: viewerOf(attachment).accessClass === "member" }, present, SIDEBAR_LIST_LIMIT,
      canvasAppearanceReporter(this.env), null, activity);
  }

  // ---------------------------------------------------------------------------
  // Activity: each person's feed of mentions, adds and Sidekick run notices.
  // See docs/activity.md and workspace-activity.ts.
  // ---------------------------------------------------------------------------

  /** People whose Activity moved in the current write; see `publishActivityList`. */
  private readonly activityRecipientsMoved = new Set<string>();

  /** Inside the transaction that wrote an Activity row or moved what it derives from. */
  private noteActivityMoved(userId: string): void {
    this.state.storage.sql.exec(
      `UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'activity'`,
    );
    this.activityRecipientsMoved.add(userId);
  }

  /**
   * A read report for this person on this parent was accepted: their
   * Activity about it, when they have any, may have cleared, whether or not
   * the cursor itself moved (a non-mention row clears on a report accepted
   * after it was written).
   */
  private noteActivityReadMoved(userId: string, parentId: string): void {
    if (hasActivityFor(this.state.storage.sql, userId, parentId)) this.noteActivityMoved(userId);
  }

  /** Send each person whose Activity moved their list, on their sockets only: it is theirs alone. */
  private publishActivityList(): void {
    if (this.activityRecipientsMoved.size === 0) return;
    const recipients = new Set(this.activityRecipientsMoved);
    this.activityRecipientsMoved.clear();
    const occurredAt = new Date().toISOString();
    const waterline = this.activityListWaterline();
    const lists = new Map<string, string | null>();
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment?.subscribed || !recipients.has(attachment.userId)) continue;
      // One read per person, kind of access and what their build reads, however many sockets they hold.
      const key = `${attachment.userId}:${viewerOf(attachment).accessClass}:${readsSourceActivity(attachment)}:${readsCanvasNoticeActivity(attachment)}`;
      if (!lists.has(key)) {
        lists.set(key, this.sidebarListFrame("workspace_activity_list", attachment.userId, () => WorkspaceActivityListEventSchema.parse({
          type: "workspace_activity_list", occurredAt, waterline, ...this.activityList(attachment),
        })));
      }
      const frame = lists.get(key)!;
      if (frame !== null) sendSidebarListFrame(socket, frame);
    }
  }

  private activityListWaterline(): number {
    return this.state.storage.sql.exec<{ waterline: number }>(
      `SELECT waterline FROM workspace_sidebar_list_state WHERE list = 'activity'`,
    ).toArray()[0]?.waterline ?? 0;
  }

  /** One socket's Activity, naming only the titles of what its viewer may still open. */
  private activityList(attachment: WorkspaceSocketAttachment) {
    const member = viewerOf(attachment).accessClass === "member";
    return activityPage(this.state.storage.sql, { userId: attachment.userId, workspaceId: attachment.workspaceId, member },
      SIDEBAR_LIST_LIMIT, SIDEBAR_SIDEKICK_LISTED_SQL,
      (sidekickId) => writerSidekickAdmits(this.state.storage.sql, sidekickId,
        { userId: attachment.userId, actorRole: member ? "member" : null }),
      { sourceKinds: readsSourceActivity(attachment), canvasNoticeKind: readsCanvasNoticeActivity(attachment) });
  }

  /** Who is in each Canvas now: the people whose foreground socket has it open. */
  private presentByCanvas(): Map<string, string[]> {
    const present = new Map<string, Set<string>>();
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!contributesPresence(attachment) || !this.isCanvasParent(attachment.foregroundWorkstreamId)) continue;
      const users = present.get(attachment.foregroundWorkstreamId) ?? new Set<string>();
      users.add(attachment.userId);
      present.set(attachment.foregroundWorkstreamId, users);
    }
    return new Map([...present].map(([canvasId, users]) => [canvasId, [...users].sort()]));
  }

  /** The Canvas presence last published, so a presence change that moves no Canvas sends no list. */
  private lastCanvasPresence = "[]";

  /** A Canvas the viewer may open is visible to presence, as a listed Channel is; `null` for an id that is no Canvas. */
  private canvasVisible(viewer: Viewer, canvasId: string): boolean | null {
    const row = this.state.storage.sql.exec<CanvasRow>(`SELECT * FROM canvas_directory WHERE canvas_id = ?`, canvasId).toArray()[0];
    if (!row) return null;
    return canvasReaderAllows(row, { userId: viewer.userId, actorRole: viewer.accessClass === "member" ? "member" : null },
      this.state.storage.sql);
  }

  /**
   * Pin or unpin a Canvas or a Sidekick in the viewer's Pinned group of that
   * list, or put that group in an order. The item must be one the viewer may
   * open; the change goes out as that list's rows, to that viewer.
   */
  async setSidebarPin(rawInput: {
    workspaceId: string; userId: string; accessClass: "member" | "guest";
    kind: "canvas" | "sidekick"; itemId: string; pinned: boolean;
  }): Promise<{ ok: boolean }> {
    await this.initialized;
    const input = parseRpcInput(SetSidebarPinRequestSchema, rawInput, "set_sidebar_pin");
    this.assertWorkspace(input.workspaceId);
    const viewer: Viewer = { userId: input.userId, accessClass: input.accessClass };
    const visible = input.kind === "canvas"
      ? this.canvasVisible(viewer, input.itemId) === true
      : this.sidekickListed(input.workspaceId, input.userId, input.itemId);
    if (input.pinned && !visible) return { ok: false };
    const pins = new WorkspacePinStorage(this.state.storage);
    const now = Date.now();
    const changed = input.pinned ? pins.pin(input.userId, input.kind, input.itemId, now) : pins.unpin(input.userId, input.kind, input.itemId);
    if (changed) this.publishPinnedList(input.kind, input.userId);
    return { ok: true };
  }

  async reorderSidebarPins(rawInput: { workspaceId: string; userId: string; kind: "canvas" | "sidekick"; itemIds: string[] }): Promise<void> {
    await this.initialized;
    const input = parseRpcInput(ReorderSidebarPinsRequestSchema, rawInput, "reorder_sidebar_pins");
    this.assertWorkspace(input.workspaceId);
    new WorkspacePinStorage(this.state.storage).reorder(input.userId, input.kind, input.itemIds, Date.now());
    this.publishPinnedList(input.kind, input.userId);
  }

  /** A pin is one viewer's: only their list moves, at a new waterline. */
  private publishPinnedList(kind: "canvas" | "sidekick", userId: string): void {
    this.state.storage.sql.exec(`UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = ?`,
      kind === "canvas" ? "canvases" : "automations");
    if (kind === "canvas") {
      this.canvasReadersMoved.add(userId);
      this.publishCanvasList();
    } else {
      this.publishSidebarList("automations", new Set([userId]));
    }
  }

  /**
   * Whether an id names a Sidekick: its directory row. Asked before the
   * Channel fallback, which would otherwise read a Sidekick as a Channel.
   */
  private isSidekickParent(parentId: string): boolean {
    return this.state.storage.sql.exec(
      `SELECT 1 FROM automation_directory WHERE automation_id = ? LIMIT 1`, parentId,
    ).toArray().length > 0;
  }

  private hostedSidekickHost(): HostedSidekickHost {
    return {
      resolveConversationToolTarget: (input) => this.resolveConversationToolTarget(input),
      env: this.env,
      storage: this.state.storage,
      alarms: this.scheduledAlarms,
      writeRegistrations: (automationId, evaluators) => this.writeSidekickRegistrations(automationId, evaluators),
      reconcileRegistrations: (automationId, evaluators) => {
        const request = ExternalEventRegistrationProjectionV1Schema.parse({ schemaVersion: 1, workspaceId: this.workspaceId(),
          destination: { kind: "automation", automationId }, evaluators });
        this.replaceExternalEventRegistrationRows(request, `automation:${automationId}`, Date.now(), true);
      },
      afterRegistrations: (automationId, revision, evaluators) => this.afterSidekickRegistrations(automationId, revision, evaluators),
      noteDirectoryChanged: (automationId, deleted, now) => {
        this.state.storage.sql.exec(
          `UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'automations'`,
        );
        // A deleted Sidekick's runs take no more input, so the threads its
        // sends opened stop routing to them; the rows stay, suspended.
        if (deleted) this.externalBindings().suspendDeletedSidekick(automationId, new Date(now).toISOString());
        this.sidekickDirectoryMoved = true;
      },
      noteExecutionChanged: (sidekickId) => {
        if (this.state.storage.sql.exec(
          `SELECT 1 FROM sidekick_conversation_attachments
            WHERE automation_id = ? AND parent_kind = 'canvas' AND substream_id = '0' LIMIT 1`, sidekickId,
        ).toArray().length > 0) this.noteCanvasDirectoryMoved();
      },
      noteViewerReadChanged: (userId) => {
        // The waterline is the list's, so it moves; only this reader is sent it.
        this.state.storage.sql.exec(
          `UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'automations'`,
        );
        this.sidekickReadersMoved.add(userId);
      },
      readRelationship: (workspaceId, userId) => this.readRelationship(workspaceId, userId),
      noteMadeInCanvasChanged: () => this.noteCanvasDirectoryMoved(),
      noteAttachedSidekickFace: (sidekickId, face) => {
        if (this.attachedSidekickFaces.get(sidekickId) === face) return;
        this.attachedSidekickFaces.set(sidekickId, face);
        this.noteCanvasDirectoryMoved();
      },
      noteWriterReaders: (sidekickId, readers) => {
        if (this.writerSidekickReaders.get(sidekickId) === readers) return;
        this.writerSidekickReaders.set(sidekickId, readers);
        this.noteCanvasDirectoryMoved();
      },
      noteActivityChanged: (userId) => this.noteActivityMoved(userId),
      noteActivityReadMoved: (userId, parentId) => this.noteActivityReadMoved(userId, parentId),
      sendRunProvision: async (message) => {
        await this.env.ACTIVITY_QUEUE.send(SidekickRunProvisionQueueMessageSchema.parse({
          kind: "sidekick_run_provision", region: this.env.AVALON_REGION, ...message,
        }));
      },
      sendReview: async (message) => {
        await this.env.ACTIVITY_QUEUE.send(SidekickReviewQueueMessageSchema.parse({
          kind: "sidekick_review", region: this.env.AVALON_REGION, ...message,
        }));
      },
    };
  }

  /** The hosted parent for a Sidekick id; `null` for an id that names no Sidekick. */
  private async sidekickParent(parentId: string, workspaceId?: string): Promise<HostedSidekick | null> {
    await this.initialized;
    if (!this.isSidekickParent(parentId)) return null;
    if (workspaceId !== undefined) await this.ensureParentWorkspace(workspaceId);
    return new HostedSidekick(this.hostedSidekickHost(), parentId);
  }

  /** A Sidekick for a method that may also create it. */
  private async hostedSidekick(automationId: string, workspaceId: string): Promise<HostedSidekick> {
    await this.initialized;
    await this.ensureParentWorkspace(workspaceId);
    return new HostedSidekick(this.hostedSidekickHost(), automationId);
  }

  /**
   * Record a write's sync topics in the transaction that committed the write,
   * so a crash between the commit and the publish leaves it for the alarm
   * rather than losing it. The row is not due until one retry delay has
   * passed: the write that recorded it runs it straight after the commit, and
   * the alarm only takes what that run did not finish.
   */
  private recordSyncFollowUp(followUp: SyncFollowUp): { id: number; json: string } {
    const now = Date.now();
    const json = JSON.stringify(followUp);
    const { id } = this.state.storage.sql.exec<{ id: number }>(
      `INSERT INTO workspace_directory_followups (followup_json, attempts, not_before, created_at)
       VALUES (?, 0, ?, ?) RETURNING id`,
      json, now + scheduledAlarmRetryDelay(1), now,
    ).one();
    return { id, json };
  }

  /**
   * Publish the topics of recorded follow-ups and delete each one that went
   * out. One whose publish throws is put off on the alarm's retry schedule and
   * logged with its reason; one that does not parse is kept as `failed` and
   * never run. A follow-up named with its JSON runs only if its row still
   * holds that JSON.
   */
  private async runSyncFollowUps(entries: readonly (number | { id: number; json: string })[]): Promise<void> {
    for (const entry of entries) {
      const id = typeof entry === "number" ? entry : entry.id;
      const row = this.state.storage.sql.exec<{ followup_json: string; attempts: number }>(
        `SELECT followup_json, attempts FROM workspace_directory_followups WHERE id = ? AND state = 'pending'`, id,
      ).toArray()[0];
      if (!row || (typeof entry !== "number" && row.followup_json !== entry.json)) continue;
      const stored: unknown = JSON.parse(row.followup_json);
      const parsed = SyncFollowUpSchema.safeParse(stored);
      const retired = retiredSyncTopics((stored as { syncTopics?: unknown } | null)?.syncTopics);
      if (retired.length > 0) {
        logInfo(this.env, "workspace_sync_retired_topics_dropped", {
          workspace_id: this.workspaceId(), followup_id: id, source: "sync_followup", topics: retired,
        });
      }
      if (!parsed.success) {
        const code = zodDiagnosticCode(parsed.error, "directory_followup") ?? "directory_followup_invalid";
        this.state.storage.sql.exec(
          `UPDATE workspace_directory_followups SET state = 'failed', last_error_code = ? WHERE id = ?`, code, id,
        );
        logError(this.env, "directory_followup_unreadable", { workspace_id: this.workspaceId(), followup_id: id, code });
        continue;
      }
      try {
        if (parsed.data.syncTopics.length > 0) {
          await this.publishSync(parsed.data.syncTopics, parsed.data.workspaceId,
            this.placementAffinity() ?? await workspacePlacementAffinity(this.env, parsed.data.workspaceId));
        }
        this.state.storage.sql.exec(`DELETE FROM workspace_directory_followups WHERE id = ?`, id);
      } catch (error) {
        const attempts = row.attempts + 1;
        this.state.storage.sql.exec(
          `UPDATE workspace_directory_followups SET attempts = ?, not_before = ?, last_error_code = ? WHERE id = ?`,
          attempts, Date.now() + scheduledAlarmRetryDelay(attempts),
          diagnosticErrorCode(error, "directory_followup_failed"), id,
        );
        logWarn(this.env, "directory_followup_deferred", {
          workspace_id: parsed.data.workspaceId, followup_id: id,
          code: diagnosticErrorCode(error, "directory_followup_failed"),
        });
      }
    }
  }

  private dueSyncFollowUps(now: number): number[] {
    return this.state.storage.sql.exec<{ id: number }>(
      `SELECT id FROM workspace_directory_followups WHERE state = 'pending' AND not_before <= ? ORDER BY id LIMIT ?`,
      now, SCHEDULED_ALARM_DRAIN_LIMIT,
    ).toArray().map((row) => row.id);
  }

  private syncFollowUpTablePresent(): boolean {
    const present = this.state.storage.sql.exec(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workspace_directory_followups'",
    ).toArray().length > 0;
    // Named once per instance: an Organization held below migration 72 has no
    // follow-up lane, which is expected there and a defect anywhere else.
    if (!present && !this.followUpTableAbsenceLogged) {
      this.followUpTableAbsenceLogged = true;
      logInfo(this.env, "workspace_directory_followups_absent", { reason: "below_migration_72" });
    }
    return present;
  }

  private followUpTableAbsenceLogged = false;

  private nextSyncFollowUpDueAt(): number | null {
    return this.state.storage.sql.exec<{ due_at: number | null }>(
      `SELECT MIN(not_before) AS due_at FROM workspace_directory_followups WHERE state = 'pending'`,
    ).one().due_at;
  }

  /**
   * After a hosted Canvas or Sidekick write: publish the topics it recorded,
   * and arm what it scheduled.
   */
  private async afterHostedWrite(): Promise<void> {
    const followUps = this.pendingSyncFollowUps.splice(0);
    if (followUps.length > 0) await this.runSyncFollowUps(followUps);
    await this.armNextAlarm();
  }

  /**
   * An Organization object that has never been initialized learns its own id
   * from the first parent request. An id that disagrees is refused.
   */
  private async ensureParentWorkspace(workspaceId: string): Promise<void> {
    if (!this.workspaceId()) {
      this.ensureIdentity(workspaceId, await workspacePlacementAffinity(this.env, workspaceId));
    }
    this.assertWorkspace(workspaceId);
  }

  /** Run a hosted Sidekick call, then publish the sidebar lists it moved and arm what it scheduled. */
  private async sidekickCall<T>(automationId: string, workspaceId: string, run: (sidekick: HostedSidekick) => Promise<T> | T): Promise<T> {
    const sidekick = await this.hostedSidekick(automationId, workspaceId);
    try {
      return await run(sidekick);
    } catch (error) {
      // A throw may have rolled back a write that already told the host its
      // Canvas readers; forget them, so the same change committed later is
      // still pushed (once, at worst, too many).
      this.writerSidekickReaders.delete(automationId);
      this.attachedSidekickFaces.delete(automationId);
      throw error;
    } finally {
      this.publishSidekickList();
      // A no-op unless the call moved who may open the Canvases it writes (`noteWriterReaders`).
      this.publishCanvasList();
      this.publishActivityList();
      await this.afterHostedWrite();
    }
  }

  /**
   * Run a hosted Sidekick read. A read writes nothing, so it skips what a
   * write owes afterward: no sidebar publish and no alarm re-arm. A run asks
   * for its state before every provider write, so this is a hot path.
   */
  private async sidekickRead<T>(automationId: string, workspaceId: string, run: (sidekick: HostedSidekick) => T): Promise<T> {
    return run(await this.hostedSidekick(automationId, workspaceId));
  }

  /**
   * The Sidekicks a batch read covers, each with its accepted revision, in one
   * statement: the ids asked for, plus every active loadable one when
   * `allLoadable` is set. Order is the caller's, then the Organization's, with
   * no repeats; an id that names no Sidekick is skipped, and `onlyScope` keeps
   * one scope.
   */
  private selectSidekickRows(selection: {
    workspaceId: string;
    automationIds?: readonly string[] | undefined;
    allLoadable?: boolean | undefined;
    onlyScope?: string | undefined;
  }): (HostedSidekickRow & { accepted_definition_json: string | null })[] {
    return this.state.storage.sql.exec<HostedSidekickRow & { accepted_definition_json: string | null }>(
      `WITH requested(automation_id, tier, position) AS (
         SELECT value, 0, key FROM json_each(?1)
         UNION ALL
         SELECT automation_id, 1, ROW_NUMBER() OVER (ORDER BY automation_id)
           FROM automation_directory WHERE ?2 = 1 AND workspace_id = ?3 AND lifecycle = 'active' AND loadable = 1
       ), ranked AS (
         SELECT automation_id, ROW_NUMBER() OVER (ORDER BY tier, position) AS rank
           FROM (
             SELECT automation_id, tier, position,
                    ROW_NUMBER() OVER (PARTITION BY automation_id ORDER BY tier, position) AS occurrence
               FROM requested
           )
          WHERE occurrence = 1
       )
       SELECT directory.*, accepted.definition_json AS accepted_definition_json
         FROM ranked
         JOIN automation_directory directory
           ON directory.automation_id = ranked.automation_id
          AND directory.workspace_id = ?3 AND directory.region IS NOT NULL
         LEFT JOIN sidekick_revisions accepted
           ON accepted.sidekick_id = directory.automation_id
          AND accepted.definition_revision = directory.accepted_definition_revision
        WHERE ?4 IS NULL OR directory.scope = ?4
        ORDER BY ranked.rank`,
      JSON.stringify(selection.automationIds ?? []),
      selection.allLoadable ? 1 : 0,
      selection.workspaceId,
      selection.onlyScope ?? null,
    ).toArray();
  }

  /**
   * Replace a hosted Sidekick's connector registrations inside the caller's
   * transaction, and return the event sequence they take effect after. No
   * generation fence: the Sidekick's own transaction orders its writes.
   */
  private writeSidekickRegistrations(automationId: string, evaluators: readonly unknown[]): number {
    const workspaceId = this.workspaceId();
    if (!workspaceId) throw new Error("workspace_identity_unknown");
    const request = ExternalEventRegistrationProjectionV1Schema.parse({
      schemaVersion: 1, workspaceId, destination: { kind: "automation", automationId }, evaluators,
    });
    const destinationKey = `automation:${automationId}`;
    return this.replaceExternalEventRegistrationRows(request, destinationKey, Date.now()).effectiveAfterEventSequence;
  }

  /**
   * After a hosted Sidekick's registrations committed: its Slack sources'
   * joins, keyed on its revision. Its schedule entries were written in the
   * change's own transaction, and the caller re-arms the native alarm.
   */
  private async afterSidekickRegistrations(automationId: string, revision: number | null, evaluators: readonly unknown[]): Promise<void> {
    const workspaceId = this.workspaceId();
    if (!workspaceId) return;
    if (revision !== null && evaluators.length > 0) await this.joinSidekickSlackSources(workspaceId, automationId, revision, evaluators);
  }

  /** A Sidekick's Slack sources' joins, keyed on the revision whose registrations named them. */
  private async joinSidekickSlackSources(
    workspaceId: string, automationId: string, revision: number, evaluators: readonly unknown[],
  ): Promise<void> {
    const parsed = ExternalEventRegistrationProjectionV1Schema.parse({
      schemaVersion: 1, workspaceId, destination: { kind: "automation", automationId }, evaluators,
    });
    await this.joinSlackSourceConversations(workspaceId, automationId, revision, parsed.evaluators);
  }

  // The Sidekick methods. Each calls the `HostedSidekick` method of the same
  // name, with the same request.

  async sidekickCreate(input: Parameters<HostedSidekick["create"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.create(input));
  }

  async sidekickSaveDefinition(input: Parameters<HostedSidekick["saveDefinition"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.saveDefinition(input));
  }

  async sidekickSubmitDefinition(input: Parameters<HostedSidekick["submitDefinition"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.submitDefinition(input));
  }

  async sidekickApply(input: Parameters<HostedSidekick["apply"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.apply(input));
  }

  async sidekickReconcileLoadable(input: Parameters<HostedSidekick["reconcileLoadable"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.reconcileLoadable(input));
  }

  async sidekickReadDetail(input: Parameters<HostedSidekick["readDetail"]>[0]): Promise<AutomationDetail> {
    const detail = await this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readDetail(input));
    // "The Canvases it writes to": a query on the Canvas directory, in the same call.
    return { ...detail, canvases: canvasesWrittenBy(this.state.storage.sql, input.automationId,
      { userId: input.actor.userId, actorRole: input.actor.actorRole ?? null }, canvasAppearanceReporter(this.env)) };
  }

  async sidekickSetAppearance(input: Parameters<HostedSidekick["setAppearance"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.setAppearance(input));
  }

  async sidekickSetAudience(input: Parameters<HostedSidekick["setAudience"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => {
      // A Canvas the Sidekick writes admits the Sidekick's audience, so a
      // narrowing reaches those Chats too.
      const written = this.state.storage.sql.exec<{ canvas_id: string }>(
        `SELECT canvas_id FROM canvas_directory WHERE writer_sidekick_id = ? ORDER BY canvas_id`, input.automationId,
      ).toArray().map((row) => row.canvas_id);
      return this.closingNarrowedConversations(input.workspaceId, [input.automationId, ...written], () => sidekick.setAudience(input));
    });
  }

  async sidekickPause(input: Parameters<HostedSidekick["pause"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.pause(input));
  }

  async sidekickResume(input: Parameters<HostedSidekick["resume"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.resume(input));
  }

  async sidekickRemove(input: Parameters<HostedSidekick["remove"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.remove(input));
  }

  /** Host-scoped app invocation. Resolve the accepted binding before entering normal run admission. */
  async artifactInvokeSidekick(input: ArtifactSidekickInvocation) {
    try {
      await this.initialized;
      const request = parseRpcInput(ArtifactSidekickInvocationSchema, input, "artifact_invocation");
      this.assertWorkspace(request.workspaceId);
      const automationId = artifactSidekickBinding(this.state.storage.sql, request.artifactId, request.bindingName);
      if (!automationId) throw new ApiError(404, "sidekick_invocation_unbound", "No Sidekick is bound to this app and name");
      return await this.sidekickCall(automationId, request.workspaceId, (sidekick) => sidekick.invokeArtifact({ ...request, automationId }));
    } catch (error) {
      // Generated code receives this across RPC. Error.message is the stable
      // transport; custom ApiError fields do not survive every runtime hop.
      if (error instanceof ApiError) throw new Error(error.code, { cause: error });
      throw error;
    }
  }

  async sidekickRunNow(input: Parameters<HostedSidekick["runNow"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.runNow(input));
  }

  /** Rebuild a Sidekick's run rows in its shared conversation from its runs; see `HostedSidekick.replayRunRows`. */
  async sidekickReplayRunRows(input: Parameters<HostedSidekick["replayRunRows"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.replayRunRows(input));
  }

  /** Who answers a message in a Sidekick's shared conversation; see `HostedSidekick.admitConversationMessage`. */
  async sidekickAdmitConversationMessage(input: Parameters<HostedSidekick["admitConversationMessage"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.admitConversationMessage(input));
  }

  /** Whether a person manages a Sidekick; see `HostedSidekick.allowsManager`. */
  async sidekickAllowsManager(input: Parameters<HostedSidekick["allowsManager"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.allowsManager(input));
  }

  /** A call, not a read: picking the run's principal can enroll legacy delegates first. */
  async sidekickRunInputRefusal(input: Parameters<HostedSidekick["runInputRefusal"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.runInputRefusal(input));
  }

  async sidekickListRuns(input: Parameters<HostedSidekick["listRuns"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.listRuns(input));
  }

  async sidekickListRunsPage(input: Parameters<HostedSidekick["listRunsPage"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.listRunsPage(input));
  }

  async sidekickReadRunForReview(input: Parameters<HostedSidekick["readRunForReview"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readRunForReview(input));
  }

  async sidekickReviewRunsToRead(input: Parameters<HostedSidekick["reviewRunsToRead"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.reviewRunsToRead(input));
  }

  async sidekickClaimExecutionPrincipal(input: Parameters<HostedSidekick["claimExecutionPrincipal"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.claimExecutionPrincipal(input));
  }

  /** How many Canvases one person made here and Sidekicks they wrote, not archived: what `handOffMemberWork` would move. */
  async memberWork(rawInput: { workspaceId: string; userId: string }): Promise<{ canvases: number; sidekicks: number }> {
    await this.initialized;
    const input = parseRpcInput(MemberWorkRequestSchema, rawInput, "member_work");
    this.assertWorkspace(input.workspaceId);
    const sql = this.state.storage.sql;
    return {
      canvases: sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM canvas_directory
        WHERE workspace_id = ? AND created_by_user_id = ? AND archived_at IS NULL`, input.workspaceId, input.userId).one().n,
      sidekicks: sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM automation_directory
        WHERE workspace_id = ? AND author_user_id = ? AND lifecycle <> 'deleted'`, input.workspaceId, input.userId).one().n,
    };
  }

  /**
   * Hands one owner's work to another member before the first is removed
   * (`docs/unclaimed-accounts.md#moving-the-organization`). Each Canvas they made
   * that only named people open is shared with the successor; an
   * Organization-wide one needs nothing, since every member sees it. Each
   * Sidekick they wrote becomes the Organization's, which lets the successor,
   * an owner, take it over, and then runs as the successor.
   *
   * Every step is the object's own write with its own guards, made as the
   * departing owner while still a member, then as the successor. A step that
   * is refused is reported by its code and the rest go on: the successor is an
   * owner, so a Canvas left unshared still opens for them.
   */
  async handOffMemberWork(rawInput: { workspaceId: string; fromUserId: string; toUserId: string }): Promise<{
    canvases: number; sidekicks: number; refused: string[];
  }> {
    await this.initialized;
    const input = parseRpcInput(MemberHandOffRequestSchema, rawInput, "member_hand_off");
    this.assertWorkspace(input.workspaceId);
    const sql = this.state.storage.sql;
    const from = { userId: input.fromUserId, actorRole: "owner" as const };
    const sidekickActor = (userId: typeof input.toUserId) => ({ userId, actorRole: "owner" as const, participantOfOwningWorkstream: false });
    const refused: string[] = [];
    const attempt = async (step: string, write: () => Promise<unknown>) => {
      try { await write(); return true; } catch (error: unknown) {
        refused.push(`${step}:${diagnosticErrorCode(error, `${step}_failed`)}`);
        return false;
      }
    };
    let canvases = 0;
    const privateCanvases = sql.exec<{ canvas_id: string }>(
      `SELECT canvas_id FROM canvas_directory WHERE workspace_id = ? AND created_by_user_id = ?
          AND archived_at IS NULL AND visibility <> 'workspace' ORDER BY canvas_id`, input.workspaceId, input.fromUserId,
    ).toArray();
    for (const { canvas_id: canvasId } of privateCanvases) {
      const named = sql.exec<{ user_id: string }>(
        `SELECT user_id FROM canvas_participants WHERE canvas_id = ? AND user_id <> ? ORDER BY user_id`, canvasId, input.fromUserId,
      ).toArray().map((row) => row.user_id);
      if (await attempt("canvas_share", () => this.canvasSetAudience({ workspaceId: input.workspaceId, canvasId, actor: from,
        update: { visibility: "participants", userIds: [...new Set([...named, input.toUserId])] } }))) canvases += 1;
    }
    let sidekicks = 0;
    const written = sql.exec<{ automation_id: string; scope: string }>(
      `SELECT automation_id, scope FROM automation_directory WHERE workspace_id = ? AND author_user_id = ?
          AND lifecycle <> 'deleted' ORDER BY automation_id`, input.workspaceId, input.fromUserId,
    ).toArray();
    for (const { automation_id: automationId, scope } of written) {
      const shared = scope === "workspace" || await attempt("sidekick_share", () => this.sidekickSetAudience({
        workspaceId: input.workspaceId, automationId, actor: sidekickActor(input.fromUserId), update: { audience: "workspace", userIds: [] } }));
      if (shared && await attempt("sidekick_run_as", () => this.sidekickClaimExecutionPrincipal({
        workspaceId: input.workspaceId, automationId, actor: sidekickActor(input.toUserId) }))) sidekicks += 1;
    }
    return { canvases, sidekicks, refused };
  }

  async sidekickPrepareMyDelegation(input: Parameters<HostedSidekick["prepareMyDelegation"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.prepareMyDelegation(input));
  }

  async sidekickSetDelegation(input: Parameters<HostedSidekick["setDelegation"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.setDelegation(input));
  }

  async sidekickReadMyDelegationReceipt(input: Parameters<HostedSidekick["readMyDelegationReceipt"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readMyDelegationReceipt(input));
  }

  async sidekickReadDelegation(input: Parameters<HostedSidekick["readDelegation"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readDelegation(input));
  }

  async sidekickReadExecutionDelegation(input: Parameters<HostedSidekick["readExecutionDelegation"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readExecutionDelegation(input));
  }

  // Sources: whose events may start a Sidekick. docs/sidekick-sources.md.

  async sidekickReadSources(input: Parameters<HostedSidekick["readSources"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readSources(input));
  }

  async sidekickRequestSources(input: Parameters<HostedSidekick["requestSources"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.requestSources(input));
  }

  async sidekickDecideSourceRequest(input: Parameters<HostedSidekick["decideSourceRequest"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.decideSourceRequest(input));
  }

  async sidekickWithdrawSource(input: Parameters<HostedSidekick["withdrawSource"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.withdrawSource(input));
  }

  /**
   * A person's own most recent events of one type, from their own
   * connections of one connector: what a draft source filter is tried on
   * before anybody is asked. Only the person's own, so trying a filter reads
   * nothing they could not already.
   */
  async sidekickSourceSampleEvents(rawInput: { workspaceId: string; userId: string; connectorType: string; eventType: string; limit: number }) {
    await this.initialized;
    const input = parseRpcInput(z.strictObject({
      workspaceId: WorkspaceIdSchema, userId: UserIdSchema, connectorType: z.string().min(1), eventType: z.string().min(1),
      limit: z.number().int().positive(),
    }), rawInput, "sidekick_source_sample_events");
    if (!this.workspaceId()) return { events: [] };
    this.assertWorkspace(input.workspaceId);
    // Newest first by the object's own sequence. The filter on the person's
    // connections comes first in the plan: a person holds one or two.
    const events = this.state.storage.sql.exec<{ title: string; summary: string; text_snippet: string | null; occurred_at: number }>(
      `SELECT event.title, event.summary, event.text_snippet, event.occurred_at
         FROM workspace_connector_events event
        WHERE event.connection_id IN (
                SELECT id FROM connector_connections
                 WHERE workspace_id = ?1 AND owner_user_id = ?2 AND scope = 'personal' AND connector_type = ?3)
          AND event.event_type = ?4
        ORDER BY event.event_sequence DESC LIMIT ?5`,
      input.workspaceId, input.userId, input.connectorType, input.eventType, input.limit,
    ).toArray();
    return { events: events.map((event) => ({ title: event.title, summary: event.summary,
      textSnippet: event.text_snippet ?? "", occurredAt: event.occurred_at })) };
  }

  /**
   * Requests by id, as one person may see each: what a request's card reads,
   * wherever it is drawn. One a person may not see, or that is gone, is left
   * out rather than named.
   */
  async sidekickReadSourceRequests(rawInput: { workspaceId: string; actor: { userId: string }; requestIds: string[] }) {
    await this.initialized;
    const input = parseRpcInput(z.strictObject({
      workspaceId: WorkspaceIdSchema, actor: z.strictObject({ userId: UserIdSchema }), requestIds: z.array(IdSchema),
    }), rawInput, "sidekick_read_source_requests");
    if (!this.workspaceId()) return { requests: [] };
    this.assertWorkspace(input.workspaceId);
    const located = input.requestIds.length === 0 ? [] : this.state.storage.sql.exec<{ request_id: string; sidekick_id: string; user_id: string }>(
      `SELECT request_id, sidekick_id, user_id FROM sidekick_source_requests WHERE request_id IN (SELECT value FROM json_each(?))
        ORDER BY created_at, request_id`, JSON.stringify(input.requestIds),
    ).toArray();
    if (located.length === 0) return { requests: [] };
    // One read of names for the whole card, not one per row of it.
    const people = await (await this.hostedSidekick(located[0]!.sidekick_id, input.workspaceId))
      .sourcePeople(located.map((row) => row.user_id));
    const views = await Promise.all(located.map(async (row) => {
      const sidekick = await this.hostedSidekick(row.sidekick_id, input.workspaceId);
      return sidekick.readSourceRequest({ workspaceId: input.workspaceId, automationId: row.sidekick_id,
        actor: { userId: input.actor.userId, participantOfOwningWorkstream: false }, requestId: row.request_id }, people);
    }));
    return { requests: views.filter((view) => view !== null) };
  }

  /** Own consent records remain readable without membership or Sidekick viewer access. */
  async sidekickReadMyDelegations(rawInput: { workspaceId: string; userId: string }) {
    await this.initialized;
    const input = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema }), rawInput, "sidekick_read_my_delegations");
    const userId = asUserId(input.userId);
    if (!this.workspaceId()) return { userId, delegations: [] };
    this.assertWorkspace(input.workspaceId);
    const grants = new SidekickDelegationStorage(this.state.storage).forUser(userId);
    return {
      userId,
      delegations: await Promise.all(grants.map(async (grant) => {
        const sidekick = await this.hostedSidekick(grant.sidekickId, input.workspaceId);
        return {
          sidekickId: grant.sidekickId, label: grant.label, allowed: grant.allowed,
          eligible: await sidekick.delegationEligible(grant),
        };
      })),
    };
  }

  async sidekickAdmitExternalEvent(input: Parameters<HostedSidekick["admitExternalEvent"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.admitExternalEvent(input));
  }

  async sidekickReadSkillSource(input: Parameters<HostedSidekick["readSkillSource"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readSkillSource(input));
  }

  async sidekickReadSkillSummary(input: Parameters<HostedSidekick["readSkillSummary"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readSkillSummary(input));
  }

  async sidekickReadRunDefinition(input: Parameters<HostedSidekick["readRunDefinition"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readRunDefinition(input));
  }

  async sidekickReadRunState(input: Parameters<HostedSidekick["readRunState"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.readRunState(input));
  }

  async sidekickNotePermissionReportUnavailable(input: Parameters<HostedSidekick["notePermissionReportUnavailable"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.notePermissionReportUnavailable(input));
  }

  async sidekickContinueRun(input: Parameters<HostedSidekick["continueRun"]>[0]) {
    // A refusal for want of the run's own requester is that run's trouble.
    // It is not the Sidekick's: `no_eligible_delegate` on the Sidekick is what
    // keeps one stopped (`admitOccurrence`), and one run must not set it.
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.continueRun(input));
  }

  /** For the provisioning consumer: what to start, or `null` once the run is no longer pending. */
  async sidekickRunProvisioning(input: Parameters<HostedSidekick["runProvisioning"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.runProvisioning(input));
  }

  /** For the provisioning consumer: the run's loop started. */
  async sidekickRunProvisioned(input: Parameters<HostedSidekick["runProvisioned"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.runProvisioned(input));
  }

  /** For the review consumer: the notice to admit into the wizard's conversation, or `null`. */
  async sidekickReviewDelivery(input: Parameters<HostedSidekick["reviewDelivery"]>[0]) {
    return this.sidekickRead(input.automationId, input.workspaceId, (sidekick) => sidekick.reviewDelivery(input));
  }

  /** For the review consumer: the notice reached the wizard. */
  async sidekickReviewDelivered(input: Parameters<HostedSidekick["reviewDelivered"]>[0]) {
    return this.sidekickCall(input.automationId, input.workspaceId, (sidekick) => sidekick.reviewDelivered(input));
  }

  // Batch reads. Every Sidekick in an Organization is here, so a caller that
  // needs several asks once: one call, answered from local rows, instead of
  // one call per Sidekick queued behind each other on this object.

  /** Rail metadata for each selected Sidekick the audience may see, optionally only Organization ones. */
  async sidekickReadSkillSummaries(input: SidekickBatchSkillReadRequest): Promise<SidekickAttachment[]> {
    await this.initialized;
    const { automationIds, allLoadable, onlyScope, ...request } = SidekickBatchSkillReadRequestSchema.parse(input);
    await this.ensureParentWorkspace(request.workspaceId);
    return this.selectSidekickRows({ workspaceId: request.workspaceId, automationIds, allLoadable, onlyScope })
      .flatMap((row) => skillSummary(row, request) ?? []);
  }

  /** What each selected Sidekick lends a run as a skill; one entry per Sidekick that lends one. */
  async sidekickReadSkillSources(input: SidekickBatchSkillReadRequest): Promise<SidekickSkillSource[]> {
    await this.initialized;
    const { automationIds, allLoadable, onlyScope, ...request } = SidekickBatchSkillReadRequestSchema.parse(input);
    await this.ensureParentWorkspace(request.workspaceId);
    return this.selectSidekickRows({ workspaceId: request.workspaceId, automationIds, allLoadable, onlyScope })
      .flatMap((row) => skillSource(row, request) ?? []);
  }

  /** The detail of each selected Sidekick, for an actor who may read every one of them. */
  async sidekickReadDetails(input: SidekickBatchDetailRequest): Promise<AutomationDetail[]> {
    await this.initialized;
    const { automationIds, ...request } = SidekickBatchDetailRequestSchema.parse(input);
    const ids = [...new Set(automationIds ?? [])];
    await this.ensureParentWorkspace(request.workspaceId);
    const host = this.hostedSidekickHost();
    const details: AutomationDetail[] = [];
    // Each detail is an access decision for this actor, so each is its own read.
    for (const automationId of ids) {
      details.push(await new HostedSidekick(host, automationId).readDetail({ ...request, automationId }));
    }
    return details;
  }

  // Shares. A Canvas is the one parent left that shares by address.

  async createScopeInvitations(input: Parameters<HostedCanvas["createInvitations"]>[0]) {
    const canvas = await this.requireCanvasParent(input.parentId, input.workspaceId);
    return this.canvasWrite(() => canvas.createInvitations(input));
  }

  /**
   * A sign-in's claim of the shares addressed to it. A lookup row can still
   * name a retired Thread or Channel; that claims nothing rather than failing
   * the sign-in.
   */
  async claimScopeInvitations(input: Parameters<HostedCanvas["claimInvitations"]>[0]) {
    const canvas = await this.canvasParent(input.parentId, input.workspaceId);
    return canvas ? this.canvasWrite(() => canvas.claimInvitations(input)) : [];
  }

  async revokeScopeInvitation(input: Parameters<HostedCanvas["revokeInvitation"]>[0]) {
    const canvas = await this.requireCanvasParent(input.parentId, input.workspaceId);
    return this.canvasWrite(() => canvas.revokeInvitation(input));
  }

  private async requireCanvasParent(parentId: string, workspaceId: string): Promise<HostedCanvas> {
    const canvas = await this.canvasParent(parentId, workspaceId);
    if (!canvas) throw new ApiError(404, "conversation_parent_not_found", "This conversation's parent does not exist");
    return canvas;
  }

  override async fetch(request: Request): Promise<Response> {
    await this.initialized;
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && (path === "/socket" || path === "/")) {
      return this.acceptSocket(request);
    }
    if (request.method === "GET" && path === "/health") {
      return json({
        ok: true,
        role: "workspace-control",
        workspaceId: this.workspaceId(),
        placementAffinity: this.placementAffinity(),
        syncWaterline: this.latestSyncWaterline(),
        databaseBytes: this.state.storage.sql.databaseSize,
      });
    }
    return json({ error: "not_found" }, 404);
  }

  /** Callers must pass only IDs admitted by the authorization primitive; this snapshot query applies no visibility predicates. */
  async resourceSearchRecords(input: unknown): Promise<Array<Record<string, SqlStorageValue>>> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, resourceIds: z.array(IdSchema) }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return this.state.storage.sql.exec<Record<string, SqlStorageValue>>(`SELECT r.*, v.revision AS search_revision,
      c.connector_type, CASE WHEN EXISTS (SELECT 1 FROM resource_watches rw
        WHERE rw.resource_id = r.id AND rw.workspace_id = r.workspace_id AND rw.enabled = 1)
        THEN 1 ELSE 0 END AS watch_enabled
      FROM resources r JOIN resource_search_versions v ON v.resource_id = r.id
      LEFT JOIN connector_connections c ON c.id = r.connection_id
      WHERE r.workspace_id = ? AND r.id IN (SELECT value FROM json_each(?))`,
    request.workspaceId, JSON.stringify(request.resourceIds)).toArray();
  }

  async resourceSearchRevision(input: unknown): Promise<number | null> {
    await this.initialized;
    const request = ResourceSearchRevisionRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return resourceSearchRevision(this.state.storage.sql, request.resourceId);
  }

  /**
   * `bodies: 'deferred'` returns each live document's body as a ref for the
   * caller to read (`resolveResourceSearchBodies`), which is what the current
   * Queue consumer asks for. Without it the body is read here, as before:
   * only a consumer still on the previous build during a deploy calls that way.
   */
  async prepareResourceSearch(input: unknown, bodies?: unknown) {
    return this.prepareResourceSearchSource(input, undefined, bodies);
  }

  /** Fail/retry on an old instance instead of silently reading every category. */
  async prepareResourceSearchDocument(input: unknown, documentId: unknown, bodies?: unknown) {
    return this.prepareResourceSearchSource(input, z.string().min(1).parse(documentId), bodies);
  }

  private async prepareResourceSearchSource(input: unknown, documentId: string | undefined, bodies: unknown) {
    await this.initialized;
    const request = ResourceSearchProjectionSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    if (request.region !== this.env.AVALON_REGION) throw new Error("search_projection_region_mismatch");
    const batch = await prepareResourceSearch(this.state.storage.sql, request.workspaceId, request.resourceId, documentId);
    return bodies === 'deferred' ? batch : resolveResourceSearchBodies(this.env.PAYLOADS, batch);
  }

  /** Trusted Worker compatibility port for WorkspaceDO-owned relational state. */
  async executeRuntimeSql(input: WorkspaceRuntimeSqlRequest): Promise<DurableObjectRpcResult> {
    await this.initialized;
    try {
      const request = WorkspaceRuntimeSqlRequestSchema.parse(input);
      this.assertWorkspace(request.workspaceId);
      const results = this.runWorkspaceSql(request);
      if (request.statements.some((statement) => workspaceMutationTarget(statement.sql) === "connector_connections")
        && this.state.storage.sql.exec("SELECT 1 FROM _internal_durable_alarms WHERE kind='sidekick_delegation_sources' LIMIT 1").toArray().length > 0) {
        await this.armNextAlarm();
      }
      const kinds = new Set<WorkspaceScheduleTargetKind>();
      for (const statement of request.statements) {
        const target = workspaceMutationTarget(statement.sql);
        for (const kind of target === null ? [] : WORKSPACE_ALARM_SOURCE_KINDS.get(target) ?? []) {
          kinds.add(kind);
        }
      }
      if (kinds.size > 0) {
        this.state.waitUntil(this.refreshScheduleKinds(request.workspaceId, [...kinds]).catch((error: unknown) => {
          // Swallowed silently, a failed refresh here leaves a schedule dark
          // until something else reconciles. The alarm's own end-of-drain
          // refresh is the backstop; this line is how anyone finds out the
          // backstop was needed.
          logWarn(this.env, "workspace_schedule_auto_refresh_failed", {
            workspace_id: request.workspaceId,
            code: error instanceof Error ? error.message : "unknown_error",
          });
        }));
      }
      return responseToRpcResult(json({ results }));
    } catch (error) {
      return responseToRpcResult(json({
        error: error instanceof Error ? error.message : "workspace_runtime_sql_failed",
      }, 409));
    }
  }

  override async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string): Promise<void> {
    // A retired Channel control socket still hibernating here carries an
    // attachment the workspace reader refuses, and is closed below.
    // Record callback ingress before initialization can stall; parse the
    // attachment only once because this callback also handles presence frames.
    this.lastSocketEventAt = Date.now();
    const attachment = readAttachment(socket);
    if (attachment && !attachment.subscribed && !attachment.firstFrameReported) {
      socket.serializeAttachment({ ...attachment, firstFrameReported: true } satisfies WorkspaceSocketAttachment);
      // Safe before `initialized`: the constructor's migrations run under
      // `blockConcurrencyWhile`, which no socket callback can overtake.
      if (this.unheardLedger) {
        this.state.storage.sql.exec(`DELETE FROM workspace_socket_unheard WHERE connection_id = ?`, attachment.connectionId);
      }
      this.logWorkspaceSocketHandshake(attachment, "frame_received");
    }
    await this.initialized;
    if (!attachment) {
      this.closeSocket(socket, null, {
        code: 1011,
        reason: "Missing workspace connection identity",
        cause: "missing_connection_identity",
        operation: "attachment",
      });
      return;
    }
    const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
    const frameBytes = typeof message === "string"
      ? new TextEncoder().encode(message).byteLength
      : message.byteLength;
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      this.closeSocket(socket, attachment, {
        code: WORKSPACE_SOCKET_INVALID_MESSAGE_CODE,
        reason: "Workspace commands must be JSON",
        cause: "invalid_json",
        operation: "decode",
        frameBytes,
        validationIssues: [{ path: "(root)", code: "invalid_json" }],
      });
      return;
    }
    if (isUnknownSocketEvent(decoded, WorkspaceSocketClientEventTypeSchema)) {
      // Ignored, not refused: a refusal is a permanent close. A retired
      // command is named so a pre-pivot desktop still sending one is visible.
      const type = (decoded as { type: string }).type;
      if (RETIRED_WORKSPACE_SOCKET_COMMANDS.has(type)) {
        logInfo(this.env, "workspace_socket_retired_command_ignored", {
          workspace_id: attachment?.workspaceId ?? null, connection_id: attachment?.connectionId ?? null, command: type,
        });
      }
      return;
    }
    const parsed = safeParseSocketEvent(WorkspaceSocketClientEventSchema, decoded);
    if (!parsed.success) {
      this.closeSocket(socket, attachment, {
        code: WORKSPACE_SOCKET_INVALID_MESSAGE_CODE,
        reason: "Invalid workspace socket event",
        cause: "invalid_event",
        operation: "validate",
        frameBytes,
        validationIssues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join(".") || "(root)",
          code: issue.code,
        })),
      });
      return;
    }
    if (parsed.data.type === "subscribe") {
      this.logWorkspaceSocketHandshake(attachment, "subscribe_received", parsed.data.diagnosticAttemptId);
      const auth = await this.sessionAuth(attachment);
      if (!auth) {
        this.closeSocket(socket, attachment, {
          code: WORKSPACE_SOCKET_SESSION_INACTIVE_CODE,
          reason: "Session no longer active",
          cause: "session_inactive",
          operation: "subscribe",
        });
        return;
      }
      this.logWorkspaceSocketHandshake(attachment, "subscribe_authorized", parsed.data.diagnosticAttemptId);
      await this.subscribe(socket, attachment, parsed.data.afterWaterline, parsed.data.diagnosticAttemptId);
      return;
    }
    if (parsed.data.type === "conversation_view") {
      const request = parsed.data;
      const auth = await this.sessionAuth(attachment);
      if (!auth || !readAttachment(socket)?.subscribed) return;
      const admission = await this.conversationToolAdmission(attachment.workspaceId, request, attachment.userId);
      // Check the current relationship, including private-child and guest grants.
      // Directory visibility alone never admits a breakout.
      const { requestId, parentId, substreamId } = request;
      const answer = admission.authorized
        ? new WorkspaceConversationView(this.state.storage).opening({ requestId, parentId, substreamId })
        : { type: "workspace_conversation_view", requestId, parentId, substreamId, view: null };
      socket.send(JSON.stringify(answer));
      return;
    }
    if (parsed.data.type === "set_presence") {
      const auth = await this.sessionAuth(attachment);
      if (!auth) {
        this.closeSocket(socket, attachment, {
          code: WORKSPACE_SOCKET_SESSION_INACTIVE_CODE,
          reason: "Session no longer active",
          cause: "session_inactive",
          operation: "presence",
        });
        return;
      }
      // D1 authentication yields the input gate. A newer focus transition can
      // therefore finish while this one is waiting; re-read the attachment and
      // fence the older command before it can restore stale presence.
      const currentAttachment = readAttachment(socket);
      if (!currentAttachment || parsed.data.revision <= currentAttachment.presenceRevision) return;
      if (!currentAttachment.subscribed) {
        this.closeSocket(socket, currentAttachment, {
          code: WORKSPACE_SOCKET_INVALID_MESSAGE_CODE,
          reason: "Invalid workspace presence",
          cause: "presence_before_subscribe",
          operation: "presence",
        });
        return;
      }
      // A Canvas the viewer cannot see is recorded as no Canvas at all. The
      // renderer can route to one the list has not shown it yet (a Canvas
      // still being created, a link from elsewhere), and closing here would
      // end the whole Organization socket for good: 4400 is permanent to the
      // client. It is kept as pending so the change that lists it promotes it.
      const requestedWorkstreamId = parsed.data.foregroundWorkstreamId;
      const foregroundWorkstreamId = requestedWorkstreamId !== null
        && this.canvasVisible(viewerOf(currentAttachment), requestedWorkstreamId) === true
        ? requestedWorkstreamId
        : null;
      if (requestedWorkstreamId !== null && foregroundWorkstreamId === null) {
        logInfo(this.env, "workspace_presence_unlisted", {
          workspace_id: currentAttachment.workspaceId,
          user_id: currentAttachment.userId,
          connection_id: currentAttachment.connectionId,
        });
      }
      const presenceChanged = currentAttachment.applicationState !== parsed.data.applicationState
        || currentAttachment.foregroundWorkstreamId !== foregroundWorkstreamId;
      socket.serializeAttachment({
        ...currentAttachment,
        presenceRevision: parsed.data.revision,
        applicationState: parsed.data.applicationState,
        foregroundWorkstreamId,
        pendingForegroundWorkstreamId: parsed.data.applicationState === "foreground"
          && foregroundWorkstreamId === null ? requestedWorkstreamId : null,
      } satisfies WorkspaceSocketAttachment);
      if (presenceChanged) this.broadcastPresence();
      return;
    }
    if (parsed.data.type === "activity_mark_all_seen") {
      // A subscribed socket already proved who it is, and the write moves only
      // that person's own row; the answer is their list, on every socket.
      if (!readAttachment(socket)?.subscribed) return;
      this.state.storage.transactionSync(() => {
        markAllActivitySeen(this.state.storage.sql, attachment.userId, Date.now());
        this.noteActivityMoved(attachment.userId);
      });
      this.publishActivityList();
      return;
    }
  }

  /** A Sidekick directory row whose stored appearance no longer parses is listed without one. */
  private invalidAppearanceReporter(workspaceId: string): InvalidAppearanceReport {
    return (automationId, code) => logWarn(this.env, "automation_directory_appearance_invalid", {
      workspace_id: workspaceId,
      automation_id: automationId,
      code,
    });
  }

  override webSocketClose(socket: WebSocket): void {
    this.lastSocketEventAt = Date.now();
    if (contributesPresence(readAttachment(socket))) this.broadcastPresence(socket);
  }

  override webSocketError(socket: WebSocket): void {
    this.lastSocketEventAt = Date.now();
    // The client reconnects with a new one-time ticket when it still has work;
    // everyone else must stop seeing the failed connection immediately.
    if (contributesPresence(readAttachment(socket))) this.broadcastPresence(socket);
  }

  private closeSocket(
    socket: WebSocket,
    attachment: WorkspaceSocketAttachment | null,
    input: WorkspaceSocketCloseInput,
  ): void {
    const wasPresent = contributesPresence(attachment);
    if (wasPresent) {
      try {
        socket.serializeAttachment({
          ...attachment,
          applicationState: "background",
          foregroundWorkstreamId: null,
        } satisfies WorkspaceSocketAttachment);
      } catch {
        // Closing and the exclusion fence below still remove this socket from
        // the canonical set when its attachment cannot be rewritten.
      }
    }
    closeWorkspaceSocket(this.env, socket, attachment, input);
    // Exclusion is the cleanup fence even if attachment serialization failed
    // while disconnecting. A broken socket cannot block or rejoin this rebuild.
    if (wasPresent) this.broadcastPresence(socket);
  }

  /**
   * Send each connection only the presence for the Canvas it currently
   * foregrounds. This both avoids leaking a private Canvas's identity and
   * keeps the frame equal to the one face pile the renderer can paint.
   */
  private broadcastPresence(excluding?: WebSocket): void {
    const sockets: Array<{ socket: WebSocket; attachment: WorkspaceSocketAttachment; inMain: boolean }> = [];
    for (const socket of this.state.getWebSockets()) {
      if (socket === excluding) continue;
      let attachment = readAttachment(socket);
      if (!attachment?.subscribed) continue;
      const pending = attachment.pendingForegroundWorkstreamId ?? null;
      if (pending !== null && attachment.applicationState === "foreground"
        && attachment.foregroundWorkstreamId === null
        && this.canvasVisible(viewerOf(attachment), pending) === true) {
        const promoted: WorkspaceSocketAttachment = {
          ...attachment,
          foregroundWorkstreamId: pending,
          pendingForegroundWorkstreamId: null,
        };
        try {
          socket.serializeAttachment(promoted);
          attachment = promoted;
        } catch {
          // Stays as no Canvas; the next focus change sends presence again.
        }
      }
      if (contributesPresence(attachment)
        && this.canvasVisible(viewerOf(attachment), attachment.foregroundWorkstreamId) !== true) {
        try {
          socket.serializeAttachment({
            ...attachment,
            applicationState: "background",
            foregroundWorkstreamId: null,
            pendingForegroundWorkstreamId: null,
          } satisfies WorkspaceSocketAttachment);
        } catch {
          // Fail closed: an attachment that cannot record lost visibility must
          // reconnect before it can contribute or receive presence again.
          disconnect(socket, WORKSPACE_SOCKET_INVALID_MESSAGE_CODE, "Invalid workspace presence");
        }
        continue;
      }
      sockets.push({
        socket,
        attachment,
        inMain: contributesPresence(attachment),
      });
    }
    const presentUsers = new Map<string, Set<string>>();
    for (const { attachment, inMain } of sockets) {
      if (!inMain || attachment.foregroundWorkstreamId === null) continue;
      const users = presentUsers.get(attachment.foregroundWorkstreamId) ?? new Set<string>();
      users.add(attachment.userId);
      presentUsers.set(attachment.foregroundWorkstreamId, users);
    }
    const occurredAt = new Date().toISOString();
    for (const { socket, attachment, inMain } of sockets) {
      if (!inMain || !contributesPresence(attachment)) continue;
      const workstreamId = attachment.foregroundWorkstreamId;
      const userIds = [...(presentUsers.get(workstreamId) ?? [])]
        .filter((userId) => userId !== attachment.userId);
      try {
        socket.send(JSON.stringify(WorkspacePresenceEventSchema.parse({
          type: "workspace_presence",
          occurredAt,
          workstreamId,
          userIds,
        })));
      } catch {
        // Presence is reconstructed from healthy attachments on the next
        // foreground change. One stale socket must not block the others.
      }
    }
    // Who is in each Canvas rides the Canvas list's rows; send it when that moved.
    const canvasPresence = JSON.stringify([...this.presentByCanvas()]);
    if (canvasPresence !== this.lastCanvasPresence) {
      this.lastCanvasPresence = canvasPresence;
      this.noteCanvasDirectoryMoved();
      this.publishCanvasList();
    }
  }

  /**
   * Workspace-local product scheduler.
   *
   * SQLite decides what is due and fences each claim. The alarm only starts a
   * deterministic Workflow instance; inference and ranking never run in the
   * object's single-threaded request path. A dormant member deliberately leaves
   * a due request parked without another alarm. Their next authenticated read
   * schedules the object again, avoiding an idle per-workspace polling loop.
   */
  /**
   * Hold every due target while this region is closed for maintenance.
   *
   * The frozen D1 snapshot is the authority for this object's tables during an
   * import, and the importer re-verifies every page it sends. Claiming a
   * window, advancing a schedule, or reaping a completed one here would mutate
   * exactly those rows between a page and its retry. Nothing is dropped: every
   * entry keeps its due time and this rechecks on a fixed cadence rather than
   * waiting for the next future target, so a workspace whose whole schedule is
   * already overdue still resumes the moment the region reopens.
   */
  protected override async scheduledAlarmDeferral(now: number): Promise<number | null> {
    // First, because a deferral returns before `runDueAlarmWork`: a region
    // closed for maintenance must not also hold a stuck object open.
    this.resetIfSocketsMissedFirstFrame(now);
    const deferral = await this.instrumentWorkspaceAlarmPhase("authority_check", undefined, async () => {
      const authority = await readWorkstreamAuthorityControl(this.env);
      if (authority.phase === "durable_object_open" || authority.phase === "legacy_open") {
        return null;
      }
      return now + MAINTENANCE_RECHECK_MS;
    });
    // A deferred invocation returns from the base before the ordinary final
    // re-arm hook. Close its summary here; the base's direct `setAlarm` is a
    // platform storage span and not scheduled application work.
    if (deferral !== null) this.finishWorkspaceAlarmInstrumentation();
    return deferral;
  }

  protected override armAlarmBeforeDueWork(now: number): Promise<unknown> {
    // This is the first awaited phase after the base has verified migrations,
    // so a fresh recorder here also discards any incomplete recorder left by a
    // continuation the runtime ended before the previous alarm could finish.
    this.workspaceAlarmInstrumentation = new WorkspaceAlarmInstrumentation(this.env);
    return this.instrumentWorkspaceAlarmPhase("recovery_rearm", undefined, async () =>
      super.armAlarmBeforeDueWork(now));
  }

  protected override async armAlarmAfterDueWork(): Promise<unknown> {
    try {
      return await this.instrumentWorkspaceAlarmPhase("final_rearm", undefined, async () =>
        super.armAlarmAfterDueWork());
    } finally {
      this.finishWorkspaceAlarmInstrumentation();
    }
  }

  /**
   * Everything this object wakes for that is not a stored entry.
   *
   * Activity retention and project-default publication are derived from their
   * authoritative rows, and the first-frame watch from the socket attachments.
   * Product work, schedules, watches, maintenance passes, and Terminal
   * deadlines are stored entries with their own retry gates.
   */
  protected override nextDerivedAlarmCandidates(): readonly number[] {
    const lanes = this.derivedAlarmLanes();
    return [
      ...Object.values(lanes).map((dueAt) => dueAt()),
      nextFirstFrameDeadline(this.unheardSockets(), this.socketFirstFrameDeadlineMs, this.heldUnheardSockets),
    ].filter((dueAt): dueAt is number => dueAt !== null);
  }

  /**
   * When each derived lane of this object's alarm next has work, read on call.
   *
   * The one list both sides of the alarm read: `nextDerivedAlarmCandidates`
   * arms from every lane, and `runDueAlarmWork` runs a lane only when its
   * answer is at or before the wake's `now`. Read lazily, just before the lane
   * would run, so rows an earlier lane of the same wake wrote are seen. The
   * first-frame watch is not a lane: `scheduledAlarmDeferral` runs it before these.
   */
  private derivedAlarmLanes() {
    const sql = this.state.storage.sql;
    return {
      // An Organization below migration 72 (held by the meeting-notes cleanup)
      // has no follow-up table, so it has no due time.
      directory_followup: () => this.syncFollowUpTablePresent() ? this.nextSyncFollowUpDueAt() : null,
      authorization_delivery: () =>
        sql.exec<{ due: number | null }>("SELECT MIN(not_before) AS due FROM authorization_delivery").one().due,
      resource_search: () => nextResourceSearchDueAt(sql, this.env, this.resourceSearchPace),
      memory_digest_sync: () => nextMemoryDigestSyncAt(sql),
      connector_event_reap: () => {
        const oldest = sql.exec<{ received_at: number | null }>(
          "SELECT MIN(received_at) AS received_at FROM workspace_connector_events WHERE processing_status = 'processed'",
        ).one().received_at;
        return oldest === null ? null : Number(oldest) + CONNECTOR_EVENT_BODY_RETENTION_MS;
      },
    } satisfies Record<string, () => number | null>;
  }

  /**
   * What the first-frame watch reads about each socket whose attachment still
   * parses; a broken one has nothing to watch.
   */
  private watchedSockets(): Array<WorkspaceSocketAttachment & { lastAutoResponseAt: number | null }> {
    return this.state.getWebSockets().flatMap((socket) => {
      const attachment = readAttachment(socket);
      return attachment
        ? [{ ...attachment, lastAutoResponseAt: this.state.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? null }]
        : [];
    });
  }

  private detectUnheardLedger(): void {
    this.unheardLedger = this.state.storage.sql.exec(
      `SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workspace_socket_unheard'`,
    ).toArray().length > 0;
    this.versionLedger = resourceVersionLedgerReady(this.state.storage.sql);
  }

  /** Every socket accepted and not yet heard from, open or already gone. */
  private unheardSockets(): UnheardSocket[] {
    if (!this.unheardLedger) return [];
    return this.state.storage.sql.exec<{ connection_id: string; accepted_at: number }>(
      `SELECT connection_id, accepted_at FROM workspace_socket_unheard`,
    ).toArray().map((row) => ({ connectionId: row.connection_id, acceptedAt: row.accepted_at }));
  }

  /**
   * Reset this instance when it has stopped receiving socket events: enough
   * sockets have gone unheard past the first-frame deadline, and no socket at
   * all has been heard from since each was accepted. A socket may already be
   * gone; docs/realtime-sockets.md, "An instance that stops hearing its
   * sockets". Below `missedSocketsBeforeReset`, the missed ones are held.
   *
   * Runs from the alarm, the one path such an object still runs. The abort
   * drops every socket (`1006`) and clients reconnect; no close is sent first,
   * because the output gate breaks before a close frame could leave.
   */
  private resetIfSocketsMissedFirstFrame(now: number): void {
    const open = this.watchedSockets();
    const { missed, settled } = judgeUnheardSockets(
      this.unheardSockets(),
      open,
      now,
      this.socketFirstFrameDeadlineMs,
      this.lastSocketEventAt,
      now - this.instanceAgeMs(),
    );
    for (const socket of settled) {
      this.state.storage.sql.exec(`DELETE FROM workspace_socket_unheard WHERE connection_id = ?`, socket.connectionId);
    }
    const missedIds = new Set(missed.map((socket) => socket.connectionId));
    for (const id of this.heldUnheardSockets) {
      if (!missedIds.has(id)) this.heldUnheardSockets.delete(id);
    }
    if (missed.length === 0) return;
    const openIds = new Set(open.map((socket) => socket.connectionId));
    const missedClients = missedClientCount(missed, open);
    const fields = {
      workspace_id: this.workspaceId(),
      missed_sockets: missed.length,
      missed_closed_sockets: missed.filter((socket) => !openIds.has(socket.connectionId)).length,
      missed_clients: missedClients,
      open_sockets: open.length,
      oldest_silent_ms: now - Math.min(...missed.map((socket) => socket.acceptedAt)),
      last_socket_event_ms: this.lastSocketEventAt === null ? null : now - this.lastSocketEventAt,
      instance_age_ms: this.instanceAgeMs(),
    };
    if (missedClients < this.missedSocketsBeforeReset) {
      // One silent client is usually one that went away mid-handshake.
      // Its rows stay, so a second silent client counts with it.
      const newlyHeld = missed.filter((socket) => !this.heldUnheardSockets.has(socket.connectionId));
      for (const socket of newlyHeld) this.heldUnheardSockets.add(socket.connectionId);
      if (newlyHeld.length > 0) {
        logWarn(this.env, "workspace_socket_first_frame_held", {
          ...fields,
          reset_at_missed_sockets: this.missedSocketsBeforeReset,
        });
      }
      return;
    }
    logError(this.env, "workspace_socket_first_frame_missed", fields);
    // Rows are left in place: the fresh instance settles them as older than itself.
    this.state.abort("workspace_socket_first_frame_missed");
  }

  /**
   * Everything this object's alarm does that no stored entry owns.
   *
   * Each derived lane runs only when its own due time, read from
   * `derivedAlarmLanes` just before it would run, is at or before `now`: the
   * object wakes for one lane, and the others' reads stay a single indexed
   * `MIN` rather than their full pass. Expired activity events and processed
   * connector bodies are lanes like any other — their due time is the oldest
   * row plus retention. The schedule reconcile has no due time and runs on
   * every wake, for the reason at the call.
   */
  protected override async runDueAlarmWork(now: number): Promise<void> {
    const workspaceId = this.workspaceId();
    // A phase that throws is logged and the rest still run; the first throw is
    // rethrown at the end, so the alarm fails and retries as it did before
    // rather than re-arming at once for rows the failed phase left due.
    const failures: unknown[] = [];
    const isolated = async (phase: WorkspaceScheduledAlarmPhase, run: () => Promise<void>) => {
      try {
        await this.instrumentWorkspaceAlarmPhase(phase, undefined, run);
      } catch (error) {
        failures.push(error);
        logWarn(this.env, "workspace_alarm_phase_failed", {
          workspace_id: workspaceId, phase, code: diagnosticErrorCode(error, `${phase}_failed`),
        });
      }
    };
    const lanes = this.derivedAlarmLanes();
    const due = (lane: keyof typeof lanes) => {
      const dueAt = lanes[lane]();
      return dueAt !== null && dueAt <= now;
    };
    if (workspaceId) {
      if (due("directory_followup")) {
        await isolated("directory_followup", () => this.runSyncFollowUps(this.dueSyncFollowUps(now)));
      }
      // The old search-authorization store is no longer pushed: search filters on
      // row audience (phase 3 of docs/PRDs/2026-09-26_search-audience-filtering).
      // Its triggers still record targets, one row each, which a rollback flushes.
      if (due("authorization_delivery")) {
        try { await flushAuthorizationDeliveries(this.state.storage.sql, this.env.ACTIVITY_QUEUE, now); }
        catch { logWarn(this.env, 'authorization_backfill_dispatch_deferred', { region: this.env.AVALON_REGION }); }
      }
      if (due("resource_search")) {
        try { await publishResourceSearch(this.state.storage.sql, this.env, workspaceId, this.resourceSearchPace); }
        catch { logWarn(this.env, "resource_search_dispatch_deferred", { workspace_id: workspaceId }); }
      }
      // Conversations whose memory digest copies may show a withdrawn fact; see memory-digest-sync.ts.
      if (due("memory_digest_sync")) await this.instrumentWorkspaceAlarmPhase("memory_digest_sync", undefined, async () => {
        try {
          await publishMemoryDigestSync({
            sql: this.state.storage.sql,
            queue: this.env.ACTIVITY_QUEUE,
            workspaceId,
            region: this.env.AVALON_REGION,
            now,
            retryAt: (attempt) => now + scheduledAlarmRetryDelay(attempt),
          });
        } catch (error) {
          logWarn(this.env, "memory_digest_sync_publication_failed", {
            workspace_id: workspaceId,
            reason: diagnosticErrorCode(error, "memory_digest_sync_publication_failed"),
          });
        }
      });
    }
    if (due("connector_event_reap")) {
      await isolated("connector_event_reap", async () => {
        this.reapExpiredConnectorEvents(now);
      });
    }
    // Re-derive the whole index before this alarm ends, exactly as the object
    // that used to own it did. A target that just fired has advanced its own
    // canonical row — `runSchedule` writes the next `next_run_at`,
    // `runResourceWatch` the next `next_poll_at`, a bounded maintenance pass
    // can leave rows behind — and it writes them through the local executor,
    // which does not pass the auto-refresh in `executeRuntimeSql`. Without
    // this, the drain settles the one-shot entry it just ran and nothing arms
    // the occurrence that replaced it: a recurring automation fires once and
    // then never again until an unrelated mutation happens to reconcile. It
    // is the one phase with no due time: what it repairs is a stored entry the
    // drain just settled, which no table here dates.
    if (workspaceId) {
      await isolated("schedule_reconcile", async () => {
        await this.refreshSchedule(workspaceId);
      });
    }
    if (failures.length > 0) throw failures[0];
  }

  protected override async runScheduledAlarm(alarm: ScheduledAlarm): Promise<ScheduledAlarmOutcome> {
    return this.instrumentWorkspaceAlarmPhase(
      "stored_target",
      observableWorkspaceScheduledAlarmKind(alarm.kind, WORKSPACE_DISPATCHED_ALARM_KINDS),
      async () => {
        const workspaceId = this.workspaceId();
        if (!workspaceId) return;
        const sidekickTarget = hostedSidekickAlarmTarget(alarm);
        if (sidekickTarget) {
          const sidekick = await this.sidekickParent(sidekickTarget.sidekickId);
          // A Sidekick deleted from the directory has nothing left to run.
          if (!sidekick) return;
          try {
            return await sidekick.runAlarm(alarm, sidekickTarget.key);
          } catch (error) {
            // As `sidekickCall`: a rolled-back write must not leave its readers remembered.
            this.writerSidekickReaders.delete(sidekickTarget.sidekickId);
            throw error;
          } finally {
            this.publishSidekickList();
            this.publishCanvasList();
            this.publishActivityList();
          }
        }
        // Suggested work's scheduler, the Personal Channel backfill and the
        // Thread and Channel parents' own alarms are gone (plan step C-2); an
        // entry an object armed before that deploy has nothing left to do.
        if (RETIRED_ALARM_KINDS.has(alarm.kind)) return;
        if (alarm.kind === CANVAS_ARTIFACT_ACCESS_ALARM) {
          await this.bootstrapArtifactAccessMembers(workspaceId);
          await this.env.ACCESS_REVOCATION_QUEUE.send(ArtifactAccessMessageSchema.parse({
            kind: 'canvas_artifact_access_changed', region:this.env.AVALON_REGION, workspaceId, canvasId: alarm.key,
          }));
          return;
        }
        // Invalidate only: the person's other Organizations rebuild their
        // lists, asking this one again (`guestSharedCanvases`).
        if (alarm.kind === CANVAS_SHARE_FEDERATION_ALARM) {
          await this.env.ACTIVITY_QUEUE.send({
            kind: "shared_canvases_refresh", region: this.env.AVALON_REGION, workspaceId: asWorkspaceId(workspaceId),
            userId: asUserId(alarm.key), scope: "others",
          } satisfies SharedCanvasesRefreshMessage);
          return;
        }
        // Archive deliveries commit with the tombstone and retry independently.
        if (alarm.kind === CANVAS_ARCHIVE_CONVERSATION_ALARM) {
          const delivery = parseRpcInput(z.strictObject({ canvasId: IdSchema, substreamId: SubstreamIdSchema,
            users: z.array(UserIdSchema) }), JSON.parse(alarm.payload ?? "null"), "canvas_archive_conversation");
          const child = await durableObjectStubForWorkspace(this.env, this.env.SUBSTREAM_AGENTS,
            asWorkspaceId(workspaceId), conversationObjectName(this.env.AVALON_REGION, asWorkspaceId(workspaceId), delivery.canvasId, delivery.substreamId));
          await child.archiveFromParent({ workspaceId, canvasId: delivery.canvasId });
          const sent = await Promise.all(delivery.users.map((userId) => publishAccessRevocation(this.env, {
            reason: "workstream_participant_removed", workspaceId: asWorkspaceId(workspaceId), userId, sessionId: null,
            target: { scope: "substream", workstreamId: delivery.canvasId, substreamId: delivery.substreamId },
          })));
          if (sent.some((accepted) => !accepted)) throw new Error("canvas_archive_revocation_deferred");
          return;
        }
        if (alarm.kind === CANVAS_DISCARD_ERASE_ALARM) {
          const chat = await durableObjectStubForWorkspace(this.env, this.env.SUBSTREAM_AGENTS, asWorkspaceId(workspaceId),
            conversationObjectName(this.env.AVALON_REGION, asWorkspaceId(workspaceId), alarm.key));
          try {
            await chat.eraseBlankConversation({ workspaceId, parentId: alarm.key });
          } catch (error) {
            // The Chat resets itself only after the wipe, and the reset can
            // reach this call before its answer does: that is the erase landing.
            if (!(error instanceof Error && error.message.includes("conversation_erased"))) throw error;
          }
          return;
        }
        if (alarm.kind === CANVAS_ARCHIVE_ARTIFACT_ALARM) {
          const delivery = parseRpcInput(z.strictObject({ canvasId: IdSchema }), JSON.parse(alarm.payload ?? "null"), "canvas_archive_artifact");
          const host = durableObjectStubForArtifact(this.env, this.env.ARTIFACT_HOSTS,
            artifactHostDOName(this.env.AVALON_REGION, asArtifactId(alarm.key)), this.placementAffinity() ?? undefined);
          await host.archiveCanvas({ workspaceId, canvasId: delivery.canvasId });
          return;
        }
        // A Canvas made with no title, titled from its opening message.
        if (alarm.kind === CANVAS_NAMING_ALARM_KIND) {
          await this.canvasWrite(async () => (await this.canvasParent(alarm.key))?.nameFromOpening());
          return;
        }
        // A Canvas's or Sidekick's batch of replies, told to everyone else in it.
        if (alarm.kind === REPLY_BATCH_ALARM_KIND) {
          try {
            await sendReplyBatch({ env: this.env, storage: this.state.storage, noteActivityChanged: (userId) => this.noteActivityMoved(userId) }, alarm);
          } finally {
            this.publishActivityList();
          }
          return;
        }
        if (alarm.kind === SCOPE_INVITATION_INDEX_ALARM) {
          await (await this.canvasParent(alarm.key))?.indexPendingInvitations();
          return;
        }
        if (alarm.kind === SCOPE_INVITATION_DELIVERY_ALARM) {
          const [parentId, invitationId] = alarm.key.split(":");
          if (!parentId || !invitationId) throw new Error("parent_invitation_delivery_key_invalid");
          await (await this.canvasParent(parentId))?.deliverInvitation(invitationId);
          return;
        }
        if (alarm.kind === SCHEDULE_BOOTSTRAP_ALARM_KIND) {
          // One-shot, written by the migration that created this index: it exists
          // so an object that has never been asked to reconcile does it once,
          // unprompted. Settling deletes it.
          await this.refreshSchedule(workspaceId);
          return;
        }
        if (alarm.kind === TERMINAL_LIFECYCLE_HANDOFF_ALARM_KIND) {
          await this.handTerminalLifecycleToConversations(workspaceId);
          return;
        }
        if (!isWorkspaceScheduleAlarmKind(alarm.kind)) {
          throw new Error(`workspace_object_unknown_alarm_kind:${alarm.kind}`);
        }
        return runWorkspaceScheduleTarget(
          this.scheduleContext(workspaceId),
          { kind: alarm.kind, id: alarm.key, dueAt: new Date(alarm.dueAt).toISOString() },
          new Date(),
        );
      },
    );
  }

  /**
   * Time one bounded, content-free phase of this WorkspaceDO alarm.
   *
   * Cloudflare adds the invocation and Durable Object ids itself. Keeping
   * identity out of these fields means a phase row can explain a hot object
   * without copying a workspace id, target key, due time, payload, or error
   * message into Workers Logs or the Global trace export.
   */
  private instrumentWorkspaceAlarmPhase<T>(
    phase: WorkspaceScheduledAlarmPhase,
    alarmKind: ObservableWorkspaceScheduledAlarmKind | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    // Defensive for direct private-method tests and future internal callers;
    // the normal alarm sequence initializes this in armAlarmBeforeDueWork.
    this.workspaceAlarmInstrumentation ??= new WorkspaceAlarmInstrumentation(this.env);
    return this.workspaceAlarmInstrumentation.phase(phase, alarmKind, run);
  }

  private finishWorkspaceAlarmInstrumentation(): void {
    this.workspaceAlarmInstrumentation?.finish();
    this.workspaceAlarmInstrumentation = null;
  }

  protected override onScheduledAlarmFailure(
    alarm: ScheduledAlarm,
    error: unknown,
    attempt: number,
  ): void {
    const workspaceId = this.workspaceId();
    reportScheduledAlarmAttempt(this.env, (promise) => this.state.waitUntil(promise), {
      event: "workspace_scheduled_alarm_failed",
      summary: "A workspace alarm target keeps throwing; `code` is the handler's error, and `alarm_kind` and `alarm_key` name the target.",
      attempt,
      fields: {
        workspace_id: workspaceId,
        alarm_kind: alarm.kind,
        alarm_key: alarm.key,
      },
      error,
    });
    if (!workspaceId || !isWorkspaceScheduleAlarmKind(alarm.kind)) return;
    // The audit row is a regional D1 write and this hook cannot await; the
    // retry gate is already persisted, so losing the record to an eviction
    // costs the operator one line and the product nothing.
    this.state.waitUntil(recordWorkspaceScheduleFailure(
      this.scheduleContext(workspaceId),
      { kind: alarm.kind, id: alarm.key, dueAt: new Date(alarm.dueAt).toISOString() },
      error,
    ).catch(() => undefined));
  }

  protected override onScheduledAlarmStalled(alarm: ScheduledAlarm, attempt: number): void {
    reportScheduledAlarmAttempt(this.env, (promise) => this.state.waitUntil(promise), {
      event: "workspace_scheduled_alarm_stalled",
      summary: "A workspace alarm target keeps coming back due at the same instant after running: the reap or reconcile named by `alarm_kind` and `alarm_key` is not removing what its due-time query counts. Find the row it counts and why the pass does not move it.",
      attempt,
      fields: {
        workspace_id: this.workspaceId(),
        alarm_kind: alarm.kind,
        alarm_key: alarm.key,
        due_at: new Date(alarm.dueAt).toISOString(),
      },
    });
  }

  protected override onIdleAlarmHeld(attempt: number, heldUntil: number): void {
    reportScheduledAlarmAttempt(this.env, (promise) => this.state.waitUntil(promise), {
      event: "workspace_alarm_idle_held",
      summary: "A workspace alarm keeps asking to run again at once while its passes change nothing: one of its derived lanes reports work at now that the pass then declines. Find which.",
      attempt,
      fields: {
        workspace_id: this.workspaceId(),
        held_until: new Date(heldUntil).toISOString(),
      },
    });
  }

  /**
   * Reconcile every workspace-wide target into the alarm index.
   *
   * Called after any mutation that can move a due time — a schedule edited, a
   * watch enabled, an outbox row written through the runtime SQL port — and
   * once by the `schedule_bootstrap` entry the alarm migration writes.
   * Reconciling rather than appending is what lets a cancelled schedule take
   * its alarm with it.
   */
  async refreshSchedule(workspaceId: string): Promise<{ alarmAt: string | null }> {
    return this.refreshScheduleKinds(workspaceId, WORKSPACE_SCHEDULE_ALARM_KINDS);
  }

  /** Re-derive affected kinds without deleting another source's alarms or retry gates. */
  private async refreshScheduleKinds(
    workspaceId: string,
    kinds: readonly WorkspaceScheduleTargetKind[],
  ): Promise<{ alarmAt: string | null }> {
    await this.initialized;
    const parsed = WorkspaceIdSchema.parse(workspaceId);
    // No identity means no workspace rows: every write to this object asserts
    // its identity first, so there is nothing here that could be due.
    if (this.workspaceId() === null) return { alarmAt: null };
    this.assertWorkspace(parsed);
    const targets = await workspaceScheduleTargets(this.scheduleContext(parsed), kinds);
    const grouped = new Map<WorkspaceScheduleTargetKind, { key: string; dueAt: number }[]>(
      kinds.map((kind) => [kind, []]),
    );
    for (const target of targets) {
      grouped.get(target.kind)?.push({ key: target.id, dueAt: Date.parse(target.dueAt) });
    }
    this.state.storage.transactionSync(() => {
      for (const [kind, entries] of grouped) this.scheduledAlarms.reconcile(kind, entries);
    });
    const alarmAt = await this.armNextAlarm();
    return { alarmAt: alarmAt === null ? null : new Date(alarmAt).toISOString() };
  }

  /**
   * Ask each conversation whose projection names a Terminal deadline to arm
   * its own lifecycle entry, once (migration 156). It reaches the ones nothing
   * else wakes: archived conversations, which are not observed, and any not
   * woken since its status check moved into it on 2026-09-28. Each ask is one
   * RPC that reads only that conversation's row, so the list is not paged. A
   * refusal is logged, and the pass throws once the list is done so the entry
   * retries it. Rollout scaffolding; see
   * `AgentLoopDO.armTerminalAlarms` for when to remove it.
   */
  private async handTerminalLifecycleToConversations(workspaceId: string): Promise<void> {
    const conversations = this.state.storage.sql.exec<{ parent_id: string; substream_id: string }>(
      `SELECT sidekick_id AS parent_id, substream_id FROM sidekick_child_projections
        WHERE json_extract(effect_json, '$.kind') = 'directory_common'
          AND json_extract(effect_json, '$.nextTerminalActionAt') IS NOT NULL
        ORDER BY sidekick_id, substream_id`,
    ).toArray();
    let failed = 0;
    for (const conversation of conversations) {
      try {
        const stub = await durableObjectStubForWorkspace(this.env, this.env.SUBSTREAM_AGENTS, asWorkspaceId(workspaceId),
          conversationObjectName(this.env.AVALON_REGION, asWorkspaceId(workspaceId), conversation.parent_id,
            conversation.substream_id === "0" ? "0" : asSubstreamId(conversation.substream_id)));
        await stub.armTerminalAlarms({ workspaceId, parentId: conversation.parent_id });
      } catch (error) {
        failed += 1;
        logWarn(this.env, "terminal_lifecycle_handoff_failed", {
          workspace_id: workspaceId,
          workstream_id: conversation.parent_id,
          substream_id: conversation.substream_id,
          code: diagnosticErrorCode(error, "terminal_lifecycle_handoff_failed"),
        });
      }
    }
    logInfo(this.env, "terminal_lifecycle_handoff_finished", {
      workspace_id: workspaceId,
      conversations: conversations.length,
      failed,
    });
    // Every ask is idempotent, so a partial handoff is retried whole on the
    // entry's backoff: an archived conversation has nothing else to wake it.
    if (failed > 0) throw new Error(`terminal_lifecycle_handoff_incomplete:${failed}`);
  }

  private scheduleContext(workspaceId: string): WorkspaceScheduleContext {
    return {
      env: this.env,
      workspaceEnv: this.localWorkspaceEnv(workspaceId),
      workspaceId,
      notificationIntents: this,
    };
  }

  /**
   * This workspace's database, addressed without leaving the object.
   *
   * The moved schedule code speaks `env.DB`, and routing that back through the
   * namespace would have the object call itself. The local executor runs the
   * same statements against its own storage instead.
   */
  private localWorkspaceEnv(workspaceId: string): Env {
    return withWorkspaceRuntimeDatabase(this.env, workspaceId, (statements) =>
      Promise.resolve(this.runWorkspaceSql(WorkspaceRuntimeSqlRequestSchema.parse({
        workspaceId,
        requestId: uuidV7(),
        statements,
      }))));
  }

  /**
   * Every write this object makes to its own product tables, from either
   * direction: the Worker's RPC port and the schedule work that runs inside the
   * alarm. Both go through here so neither can quietly stop pushing.
   *
   * That is not hypothetical. The schedule loop advancing an automation's
   * `next_run_at` after a run is the write with no request behind it, and it
   * reaches these tables through `localWorkspaceEnv` rather than the RPC —
   * exactly the writer a check on the RPC alone would miss.
   */
  private runWorkspaceSql(request: WorkspaceRuntimeSqlRequest): WorkspaceRuntimeSqlResult[] {
    const lists = new Set<SidebarList>();
    for (const statement of request.statements) {
      const typedOnlyTable = typedRpcOnlyWorkspaceTable(statement.sql);
      if (typedOnlyTable) {
        throw new Error(`workspace_runtime_table_requires_typed_rpc:${typedOnlyTable}`);
      }
      const target = workspaceMutationTarget(statement.sql);
      const list = target === null ? undefined : SIDEBAR_LIST_SOURCE_TABLES.get(target);
      if (list) lists.add(list);
    }
    // The counters advance inside the write's own transaction, so a version can
    // never describe rows that rolled back; the publish waits for the commit,
    // so a socket is never sent a list built from rows about to disappear.
    const results = executeWorkspaceRuntimeSql(this.state.storage, request, [...lists]);
    for (const list of lists) this.publishSidebarList(list);
    return results;
  }

  /** Per-person learning progress stays inside the workspace authority. */
  async onboardingJourney(input: { workspaceId: string; placementAffinity: WorkspacePlacementAffinity; userId: string; path: 'creator' | 'member'; update?: UpdateOnboardingJourney }): Promise<OnboardingJourney | OnboardingJourneyRefusal> {
    await this.initialized;
    this.ensureIdentity(input.workspaceId, input.placementAffinity);
    z.string().uuid().parse(input.userId);
    const path = z.enum(['creator', 'member']).parse(input.path);
    return this.state.storage.transactionSync(() => {
      const store = new OnboardingJourneyStore(this.state.storage.sql);
      return input.update ? store.update(input.userId, path, UpdateOnboardingJourneySchema.parse(input.update)) : store.get(input.userId, path);
    });
  }

  /**
   * Record and fan out a workspace-owned surface change. This RPC is called by
   * authenticated HTTP mutations and regional background consumers only; the
   * socket itself never lets a desktop manufacture an invalidation.
   *
   * An event is for the whole Organization unless it names an audience: the
   * people whose own settings moved (`audienceUserIds`), or the connection a
   * write changed (`connectionId`), whose audience is its owner when it is
   * personal and everyone when it is the Organization's. The connection's
   * scope is read here because the connection is this object's row, so
   * whoever publishes does not have to read it first. An audience-scoped
   * event goes only to its audience's sockets, now and on replay.
   */
  async publishSync(
    topics: WorkspaceSyncTopic[],
    workspaceId: string,
    placementAffinity: WorkspacePlacementAffinity,
    detail?: {
      /** Members whose search decisions the change created or removed; each gets its own projection push. */
      memberUserIds?: string[];
      /** The only people the change is news to. */
      audienceUserIds?: string[];
      /** The connection the change was to; its audience decides who is told. */
      connectionId?: string;
    },
  ): Promise<number> {
    await this.initialized;
    this.ensureIdentity(workspaceId, placementAffinity);
    const parsed = z.array(WorkspaceSyncTopicSchema).min(1).safeParse(topics);
    if (!parsed.success) throw new Error("invalid_workspace_sync_topics");
    const audience = this.syncAudience(detail);
    const requested = new Set(parsed.data);
    const ordered = WORKSPACE_SYNC_TOPICS.filter((topic) => requested.has(topic));
    const occurredAtMs = Date.now();
    const occurredAt = new Date(occurredAtMs).toISOString();
    const eventId = uuidV7(occurredAtMs);
    const waterline = this.state.storage.transactionSync(() => {
      if (requested.has('member_directory')) this.state.storage.sql.exec(`INSERT INTO search_authorization_push
        SELECT CASE WHEN resource_id IS NULL THEN 'parent' ELSE 'resource' END,
          COALESCE(resource_id, parent_id), 1, 0, ?, 'workspace_mutation'
        FROM search_authorization_keys WHERE resource_id IS NOT NULL OR parent_id IS NOT NULL
        GROUP BY 1, 2
        ON CONFLICT(kind, target_id) DO UPDATE SET revision = revision + 1,
          first_mutated_at = COALESCE(first_mutated_at, excluded.first_mutated_at)`, occurredAtMs);
      for (const userId of new Set(z.array(UserIdSchema).optional().parse(detail?.memberUserIds) ?? [])) {
        this.state.storage.sql.exec(`INSERT INTO search_authorization_push VALUES ('member', ?, 1, 0, ?, 'workspace_mutation')
          ON CONFLICT(kind, target_id) DO UPDATE SET revision = revision + 1,
            first_mutated_at = COALESCE(first_mutated_at, excluded.first_mutated_at)`, userId, occurredAtMs);
      }
      const row = this.state.storage.sql.exec<{ waterline: number }>(
        `INSERT INTO workspace_sync_events(event_id, topics_json, audience_json, occurred_at)
         VALUES (?, ?, ?, ?) RETURNING waterline`,
        eventId,
        JSON.stringify(ordered),
        audience === null ? null : JSON.stringify([...audience]),
        occurredAtMs,
      ).one();
      this.state.storage.sql.exec(
        `DELETE FROM workspace_sync_events WHERE waterline <= ?`,
        row.waterline - 1_024,
      );
      return row.waterline;
    });
    const event = WorkspaceSocketSyncEventSchema.parse({
      type: "workspace_sync",
      eventId,
      waterline,
      occurredAt,
      topics: ordered,
      reason: "change",
    });
    const payload = JSON.stringify(event);
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment?.subscribed) continue;
      if (audience !== null && !audience.has(attachment.userId)) continue;
      try {
        socket.send(payload);
        socket.serializeAttachment({ ...attachment, lastWaterline: waterline });
      } catch {
        // The hibernation runtime owns close cleanup. A reconnect receives a
        // full invalidation or replays the bounded SQL log.
      }
    }
    if (requested.has('member_directory')) await this.armNextAlarm();
    return waterline;
  }

  /** Who a sync event is for: `null` for the whole Organization. */
  private syncAudience(detail: { audienceUserIds?: string[]; connectionId?: string } | undefined): Set<string> | null {
    // Parsed here, not thrown raw: a `ZodError` reaches the RPC caller as a
    // bare `Error` with nothing in it (`docs/naming-a-schema-failure.md`).
    const parsed = SyncAudienceSchema.safeParse(detail ?? {});
    if (!parsed.success) {
      throw new Error(zodDiagnosticCode(parsed.error, "workspace_sync_audience") ?? "workspace_sync_audience_invalid");
    }
    const { audienceUserIds, connectionId } = parsed.data;
    if (connectionId !== undefined) {
      const connection = this.state.storage.sql.exec<{ scope: string; owner_user_id: string | null }>(
        `SELECT scope, owner_user_id FROM connector_connections WHERE id = ?`,
        connectionId,
      ).toArray()[0];
      // A connection this object does not hold is told to everyone, as every
      // connection change was before audiences existed: an invalidation names
      // topics, never the connection.
      return connection?.scope === "personal" && connection.owner_user_id !== null
        ? new Set([connection.owner_user_id]) : null;
    }
    return audienceUserIds === undefined ? null : new Set(audienceUserIds);
  }

  /**
   * Send the Organization's meter, as it reads after a plan change, to every
   * subscribed member socket. The meter is the same for every member, so the
   * caller reads it once and this object only fans it out. Not on the
   * waterline: a socket that was away rereads the meter when it subscribes
   * again.
   *
   * `readAt` is when the caller started reading the meter. Two quick changes
   * each publish, and the first can arrive last; a meter read before the last
   * one sent is dropped, so a late push cannot put back the earlier plan. The
   * mark lives in memory: after an eviction the next push is sent whatever
   * its time, which is right, because nothing older is still in flight for
   * long.
   */
  async publishUsage(
    usage: OrganizationUsage,
    readAt: string,
    workspaceId: string,
    placementAffinity: WorkspacePlacementAffinity,
  ): Promise<number> {
    await this.initialized;
    this.ensureIdentity(workspaceId, placementAffinity);
    const readAtMs = Date.parse(readAt);
    if (this.lastUsageReadAtMs !== null && readAtMs < this.lastUsageReadAtMs) return 0;
    this.lastUsageReadAtMs = readAtMs;
    // The meter is our own reader's, one hop away; the desktop parses it.
    const payload = JSON.stringify({ type: "workspace_usage", occurredAt: readAt, usage } satisfies WorkspaceUsageEvent);
    let sent = 0;
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      // A guest is not a member: `GET /workspace/usage` refuses them, so the
      // plan and overage are not theirs to be sent either.
      if (!attachment?.subscribed || viewerOf(attachment).accessClass === "guest") continue;
      if ((usage.plan === "max" || usage.plan === "ultra") && (attachment.clientContract ?? 0) < USAGE_PLANS_CLIENT_CONTRACT) continue;
      try {
        socket.send(payload);
        sent += 1;
      } catch {
        // Hibernation owns cleanup; a reconnect rereads the meter.
      }
    }
    return sent;
  }

  /**
   * Drop every socket this object holds for a person whose access ended, and
   * carry the same revocation to the work streams they could be reading.
   *
   * The only way a socket here is closed for lost access. Nothing in this
   * object can observe a revoked session or an ended membership — both are D1
   * facts owned by the Worker that wrote them — so it is told, once, by the
   * access-revocation consumer. See `docs/access-revocation.md`.
   *
   * The work streams come back as a list rather than being published from
   * here: this object holds sockets and a directory, and that is all it needs
   * to know. The consumer decides what to do with the list, so nothing about
   * the revocation transport reaches inside the object.
   */

  async revokeSocketAccess(revocation: SocketAccessRevocation): Promise<{
    /**
     * Parents whose conversations the consumer reaches with a `workstream`
     * hop. Empty: that hop served Threads, which are retired. Kept so a
     * consumer from before this change still reads a list.
     */
    workstreamIds: string[];
    /** Every Canvas, with the conversations each names; each gets a `substream` hop. */
    channels: { workstreamId: string; substreamIds: string[] }[];
    automationIds: string[];
    artifactIds: string[];
  }> {
    await this.initialized;
    const request = SocketAccessRevocationSchema.parse(revocation);
    let closed = 0;
    let presenceChanged = false;
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      // A revoked session closes only the windows that presented it; an ended
      // membership closes only sessions bound to that incarnation. The rule lives in
      // one place because the four socket roles disagree about their own
      // attachments — see `revocationClosesSession`.
      if (!attachment || !(await revocationClosesSession(this.env, request, attachment))) continue;
      const wasPresent = contributesPresence(attachment);
      presenceChanged ||= wasPresent;
      if (wasPresent) {
        try {
          socket.serializeAttachment({
            ...attachment,
            applicationState: "background",
            foregroundWorkstreamId: null,
          } satisfies WorkspaceSocketAttachment);
        } catch {
          // `disconnect` still unsubscribes or closes the socket; a failed
          // attachment rewrite must not interrupt access revocation.
        }
      }
      disconnect(socket, WORKSTREAM_SOCKET_ACCESS_REVOKED_CODE, "You can no longer access this workspace");
      closed += 1;
    }
    if (closed > 0) {
      if (presenceChanged) this.broadcastPresence();
      logWarn(this.env, "workspace_socket_access_revoked", {
        workspace_id: this.workspaceId(),
        user_id: request.userId,
        session_id: request.sessionId,
        sockets: closed,
      });
    }
    return {
      workstreamIds: [],
      // Every Canvas, unfiltered by person, for the reason automations are
      // below: who may read one moves with its audience, and a hop that finds
      // no socket to drop costs one call.
      channels: this.state.storage.sql.exec<{ canvas_id: string }>(
        `SELECT canvas_id FROM canvas_directory ORDER BY canvas_id`,
      ).toArray().map((row) => ({
        workstreamId: row.canvas_id,
        substreamIds: new HostedCanvas(this.hostedCanvasHost(), row.canvas_id).childRegistry()
          .map((child) => child.substreamId),
      })),
      // Every automation, unfiltered by person, for the same reason the
      // artifact list is: an automation's conversation admits its author and
      // its run-as principal, any member when it is workspace-scoped, and any
      // participant of the room that owns it, so this object cannot tell which
      // automations a given person holds a socket on. It once narrowed to the
      // author, and a member's sockets on every other readable automation
      // outlived their membership. A hop that finds nothing to drop costs one
      // call.
      automationIds: this.state.storage.sql.exec<{ automation_id: string }>(
        `SELECT automation_id FROM automation_directory
          WHERE lifecycle <> 'deleted' ORDER BY automation_id`,
      ).toArray().map((row) => row.automation_id),
      // Artifacts hang off the workspace for the same reason automations do:
      // `artifact_registry` lives here, beside the resource authority, and
      // `docs/access-revocation.md`'s rule is that only the object holding a
      // list can name its children. No work stream can name its artifacts —
      // that table is not in its database — so putting the hop there would
      // have meant a second copy of a fact this object already owns.
      //
      // The list is unfiltered by person, deliberately, and matches the
      // generosity the rest of this walk is built on: an artifact is readable
      // by anyone who can see its work stream, so this object cannot tell
      // which artifacts a given person holds a session on without asking every
      // work stream a question it would then have to cache. A hop that finds
      // no session to drop costs one call.
      artifactIds: this.state.storage.sql.exec<{ artifact_id: string }>(
        `SELECT artifact_id FROM artifact_registry ORDER BY artifact_id`,
      ).toArray().map((row) => row.artifact_id),
    };
  }

  /** Pin the workspace identity before any child object can be resolved. */
  async initializeWorkspace(workspaceId: string, placementAffinity: WorkspacePlacementAffinity): Promise<void> {
    await this.initialized;
    this.ensureIdentity(workspaceId, placementAffinity);
  }

  // ---------------------------------------------------------------------------
  // The conversation tools' scope: `rally:conversations` asks here, in one call
  // per tool call, which conversations a loop may reach and whether its acting
  // person can open the one it named. See docs/conversation-tools.md.
  // ---------------------------------------------------------------------------

  /**
   * The conversations in a scope this person can open now, archived ones
   * omitted. Re-admits on every call from the directories, so a person who
   * lost a Channel stops seeing it on the next list.
   */
  async conversationToolScope(input: unknown): Promise<ConversationToolScopeResult> {
    await this.initialized;
    const request = parseRpcInput(ConversationToolScopeRequestSchema, input, "conversation_tool_scope");
    this.assertWorkspace(request.workspaceId);
    const scoped = scopeConversations(this.state.storage.sql, request.scope);
    const person = this.conversationToolPerson(request);
    const conversations = person.itself ? scoped.filter((conversation) => !this.scopedConversationArchived(conversation))
      : await this.reachableConversations(request.workspaceId, scoped, person.userId);
    return { conversations: conversations.map(conversationToolEntry) };
  }

  /**
   * Whose access a Sidekick's reach is checked against.
   *
   * A run a schedule or an event started reaches its Sidekick's own
   * conversation and the Canvases the Sidekick is attached to as the Sidekick
   * itself: the attachment is the reach, whoever the run acts as, so a
   * delegate who cannot open a Canvas does not take it away from the run.
   *
   * A run a person asked for is held to what that person can open, whether
   * they asked from the Run button or by a message, as a delegate or under
   * their own access (`requester_user_id`, else the manual trigger's
   * `requestedByUserId`): a person must not read, through the Sidekick, what
   * they cannot open themselves.
   *
   * Anything else that names a run here has no run row: a background agent's
   * own conversation, or an id nobody made. It is never the Sidekick itself.
   * It reaches what `actingUserId`, the person its loop acts as, can open,
   * as the wizard does, and nothing when there is nobody.
   */
  private sidekickReach(sidekickId: string, runId: string | undefined, actingUserId: string | null):
    { itself: true } | { itself: false; userId: string | null } {
    if (runId === undefined) return { itself: false, userId: actingUserId };
    const run = this.state.storage.sql.exec<{ requester_user_id: string | null; kind: string | null; asked_by: string | null }>(
      `SELECT requester_user_id, json_extract(trigger_json, '$.kind') AS kind,
              json_extract(trigger_json, '$.requestedByUserId') AS asked_by
         FROM sidekick_runs WHERE sidekick_id = ? AND run_id = ?`, sidekickId, runId,
    ).toArray()[0];
    if (!run) return { itself: false, userId: actingUserId };
    const asker = run.requester_user_id ?? (run.kind === "manual" ? run.asked_by : null);
    return asker === null ? { itself: true } : { itself: false, userId: asker };
  }

  private conversationToolPerson(request: { userId: string | null; runId?: string | undefined; scope: { automationId: string } }):
    { itself: true } | { itself: false; userId: string | null } {
    return this.sidekickReach(request.scope.automationId, request.runId, request.userId);
  }

  /** Whether a conversation in a Sidekick's scope is archived, asked where no person's admission is. */
  private scopedConversationArchived(conversation: { parentKind: string; parentId: string }): boolean {
    const sql = this.state.storage.sql;
    return conversation.parentKind === "canvas"
      ? sql.exec(`SELECT 1 FROM canvas_directory WHERE canvas_id = ? AND archived_at IS NULL`, conversation.parentId).toArray().length === 0
      : sql.exec(`SELECT 1 FROM automation_directory WHERE automation_id = ? AND lifecycle <> 'deleted'`, conversation.parentId).toArray().length === 0;
  }

  /**
   * The conversations of a scope this person can read, each admitted as its
   * own transport admits it (`conversationToolAdmission`): a Canvas by
   * `canvasAdmits`, a Sidekick by `sidekickAdmits`.
   */
  private async reachableConversations<T extends { parentId: string; substreamId: string }>(
    workspaceId: string,
    scoped: readonly T[],
    userId: string | null,
  ): Promise<T[]> {
    if (userId === null) return [];
    const relationship = await this.readRelationship(workspaceId, userId);
    if (relationship?.status !== "active") return [];
    const reachable: T[] = [];
    for (const conversation of scoped) {
      const admission = await this.conversationToolAdmission(workspaceId, conversation, userId, relationship);
      if (admission.authorized && !admission.archived) reachable.push(conversation);
    }
    return reachable;
  }

  /**
   * One person's admission to one conversation, as its transport decides it:
   * an active relationship, then the hosted parent's `authorizeViewer`, which
   * for a guest consults only their grants (`ConversationService` does the
   * same through the role it reads from the session).
   */
  private async conversationToolAdmission(
    workspaceId: string,
    address: { parentId: string; substreamId: string },
    userId: string,
    /** The person's relationship when the caller already read it. */
    known?: WorkspaceRelationship | null,
  ): Promise<{ authorized: boolean; archived: boolean }> {
    const relationship = known ?? await this.readRelationship(workspaceId, userId);
    if (relationship?.status !== "active") return { authorized: false, archived: false };
    return this.authorizeViewer({
      workspaceId: asWorkspaceId(workspaceId),
      parentId: address.parentId,
      substreamId: asSubstreamId(address.substreamId),
      userId: asUserId(userId),
      ...(relationship.accessClass === "guest" ? { requireGrantAuthority: true } : {}),
    });
  }

  /**
   * One conversation a read or a post named, checked against the scope and
   * then admitted through the hosted parent's `authorizeViewer`, which is what
   * the conversation's own transport asks. The directory rows decide the
   * scope; the parent decides the person.
   */
  async resolveConversationToolTarget(input: unknown): Promise<ConversationToolResolveResult> {
    await this.initialized;
    const request = parseRpcInput(ConversationToolResolveRequestSchema, input, "conversation_tool_resolve");
    this.assertWorkspace(request.workspaceId);
    const scoped = scopeConversations(this.state.storage.sql, request.scope);
    // A conversation named by its id is checked against the scope and then
    // admitted, and a refusal may name it: the caller already holds the id.
    // A title is matched only among the conversations this person can open,
    // so a title never confirms, or hands over the id of, one they cannot.
    const byId = conversationNamedById(scoped, request.reference);
    const person = this.conversationToolPerson(request);
    let target: ScopedConversation;
    if (byId) {
      target = byId;
      // The Sidekick itself is admitted by being in scope: the scope is its
      // own conversation and its attachments.
      const admission = person.itself ? { authorized: true, archived: this.scopedConversationArchived(target) }
        : person.userId === null ? { authorized: false, archived: false }
        : await this.conversationToolAdmission(request.workspaceId, target, person.userId);
      if (!admission.authorized) return conversationToolRefusal("conversation_access_denied", [], target.parentId);
      if (admission.archived) return conversationToolRefusal("conversation_archived", [], target.parentId);
    } else {
      // Admitted already: `reachableConversations` keeps only what the
      // person can open now and is not archived.
      const reachable = person.itself ? scoped.filter((conversation) => !this.scopedConversationArchived(conversation))
        : await this.reachableConversations(request.workspaceId, scoped, person.userId);
      const match = matchConversationReference<ScopedConversation>(reachable, request.reference);
      if (match.outcome === "missing") {
        return conversationToolRefusal("conversation_not_in_scope", reachable.map((conversation) => conversation.conversationId));
      }
      if (match.outcome === "ambiguous") {
        return conversationToolRefusal("conversation_ambiguous", match.matches.map((conversation) => conversation.conversationId));
      }
      target = match.conversation;
    }
    const sidekickName = this.state.storage.sql.exec<{ title: string }>(
      `SELECT title FROM automation_directory WHERE automation_id = ?`, request.scope.automationId,
    ).toArray()[0]?.title || "New Sidekick";
    return { ok: true, conversation: conversationToolEntry(target), sidekickName };
  }

  /**
   * Attach a conversation to a Sidekick, from its configuration conversation.
   *
   * Attaching is the consent to publish there: whatever a run posts is read by
   * that conversation's audience. So the person attaching must be able to post
   * in it now, which is the parent's admission plus the conversation not being
   * archived, the rule `ConversationService.writableClient` applies to a write.
   */
  async attachSidekickConversation(input: unknown): Promise<ConversationToolAttachResult> {
    await this.initialized;
    const request = parseRpcInput(ConversationToolAttachRequestSchema, input, "conversation_tool_attach");
    this.assertWorkspace(request.workspaceId);
    const sql = this.state.storage.sql;
    // A Canvas named by id or link, or else by the title the person used,
    // among the Canvases they can open: a title never reveals one they cannot.
    const id = parseConversationId(request.reference);
    let target: ScopedConversation;
    if (id) {
      const title = canvasTitle(sql, id.parentId);
      if (title === null) return conversationToolRefusal("conversation_not_found", []);
      target = { parentKind: "canvas", parentId: id.parentId, substreamId: "0", conversationId: id.parentId,
        kind: "canvas", title, isOwn: false, isParent: false };
    } else {
      const titled = await this.reachableConversations(request.workspaceId, canvasesTitled(sql, request.reference), request.userId);
      if (titled.length === 0) return conversationToolRefusal("conversation_not_found", []);
      if (titled.length > 1) {
        return conversationToolRefusal("conversation_ambiguous", titled.map((conversation) => conversation.conversationId));
      }
      target = titled[0]!;
    }
    const admission = await this.conversationToolAdmission(request.workspaceId, target, request.userId);
    if (!admission.authorized) return conversationToolRefusal("conversation_access_denied", [], target.parentId);
    if (admission.archived) return conversationToolRefusal("conversation_archived", [], target.parentId);
    const attached = this.state.storage.transactionSync(() => {
      if (sql.exec(`SELECT 1 FROM automation_directory WHERE automation_id = ? AND lifecycle <> 'deleted'`,
        request.automationId).toArray().length === 0) return null;
      const result = attachSidekickConversation(sql, {
        automationId: request.automationId, address: { parentKind: "canvas", parentId: target.parentId, substreamId: "0" },
        userId: request.userId, now: Date.now(),
      });
      this.pendingSyncFollowUps.push(this.recordSyncFollowUp({
        workspaceId: request.workspaceId, syncTopics: ["automations"],
      }));
      // The Canvas's card and detail name its Sidekicks, and the Sidekick's
      // card names its Canvases: both lists moved.
      if (!result.alreadyAttached) {
        this.noteCanvasDirectoryMoved();
        sql.exec(`UPDATE workspace_sidebar_list_state SET waterline = waterline + 1 WHERE list = 'automations'`);
        this.sidekickDirectoryMoved = true;
      }
      return result;
    });
    if (!attached) throw new ApiError(404, "sidekick_not_found", "This Sidekick does not exist");
    this.publishSidekickList();
    this.publishCanvasList();
    // A notification failure must not turn a committed attachment into a
    // failed tool call. The normal post-commit lane retries the signal.
    await this.afterHostedWrite();
    return { ok: true, alreadyAttached: attached.alreadyAttached, conversation: conversationToolEntry(target) };
  }

  /**
   * What `write_artifact_data` needs to gate a row write: the artifact a
   * resource is, its Canvas, and whether that Canvas is open and attached to
   * the Sidekick named. One local read; it admits nobody by itself
   * (`workspace-artifact-data-write.ts`).
   */
  async artifactDataWriteFacts(input: unknown): Promise<ArtifactDataWriteFacts | null> {
    await this.initialized;
    const request = parseRpcInput(ArtifactDataWriteFactsRequestSchema, input, "artifact_data_write_facts");
    this.assertWorkspace(request.workspaceId);
    const sql = this.state.storage.sql;
    const facts = artifactDataWriteFacts(sql, request);
    if (!facts) return null;
    const canvas = sql.exec<CanvasRow>(`SELECT * FROM canvas_directory WHERE canvas_id = ?`, facts.canvasId).toArray()[0];
    // A run a schedule or an event started writes as the Sidekick itself: its
    // attachment, which `facts` carries, is all it needs. A run a person asked
    // for, a loop with no run row, and a Canvas's Chat write as a person who
    // must be able to open the Canvas now (`sidekickReach`).
    const reach = request.sidekickId !== null
      ? this.sidekickReach(request.sidekickId, request.runId, request.userId)
      : { itself: false as const, userId: request.userId };
    if (reach.itself) return { ...facts, actorAdmitted: canvas !== undefined };
    const person = reach.userId;
    if (person === null) return { ...facts, actorAdmitted: false };
    const relationship = await this.readRelationship(request.workspaceId, person);
    const actorRole = relationship?.status === "active" && relationship.accessClass === "member" ? relationship.role ?? "member" : null;
    return { ...facts, actorAdmitted: relationship?.status === "active" && canvas !== undefined
      && canvasReaderAllows(canvas, { userId: person, actorRole }, sql) };
  }

  /**
   * The automations in a person's left sidebar, drafts included.
   *
   * A draft is a conversation in progress, and its row is how the person gets
   * back to it. A room's automation is listed in that room's rail and nowhere
   * else: in a personal list it would be an object somebody sees without the
   * context that explains it.
   */
  async listAutomationDirectory(input: unknown): Promise<{ items: AutomationSummary[] }> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    if (!await this.activeWorkspaceMember(request.workspaceId, request.userId)) {
      throw new ApiError(403, "sidekick_directory_access_denied", "You cannot list this workspace's Sidekicks");
    }
    return { items: this.listSidebarAutomations(request.workspaceId, request.userId, 250) };
  }

  /** Internal candidates only; every result must pass the Sidekick owner's read gate. */
  async sidekickSkillCandidates(input: unknown): Promise<string[]> {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return this.loadableSidekickIds(request.workspaceId);
  }

  private loadableSidekickIds(workspaceId: string): string[] {
    return this.state.storage.sql.exec<{ automation_id: string }>(
      `SELECT automation_id FROM automation_directory WHERE workspace_id = ? AND lifecycle = 'active' AND loadable = 1 ORDER BY automation_id`,
      workspaceId,
    ).toArray().map((row) => row.automation_id);
  }

  /**
   * For a caller that already proved active membership: Bind for its command,
   * and `AutomationService.listSidekicks` for an authenticated request. Scope
   * filtering remains local.
   */
  async listSidekickDirectoryForAuthorizedMember(input: {
    workspaceId: string;
    userId: string;
    /** What the caller's authentication already read; the object reads it only when absent. */
    accessClass?: "member" | "guest";
    role?: "owner" | "admin" | "member" | null;
  }): Promise<{ items: AutomationSummary[] }> {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema, userId: UserIdSchema,
      accessClass: z.enum(["member", "guest"]).optional(),
      role: z.enum(["owner", "admin", "member"]).nullable().optional(),
    }).parse(input);
    this.assertWorkspace(request.workspaceId);
    const candidates = this.state.storage.sql.exec<AutomationDirectoryRow & {
      author_user_id: string; run_as_user_id: string | null; owning_substream_id: string; workspace_id: string; last_run_at: number | null;
      shared_with_user_ids: string; shared: number; trigger_kinds: string;
    }>(
      `SELECT directory.*, ${AUTOMATION_AUDIENCE_SQL}, ${AUTOMATION_TRIGGER_KINDS_SQL},
              EXISTS (SELECT 1 FROM sidekick_audience audience
                       WHERE audience.sidekick_id = directory.automation_id AND audience.user_id = ?2) AS shared,
              (SELECT MAX(created_at) FROM sidekick_runs WHERE sidekick_id = directory.automation_id) AS last_run_at
         FROM automation_directory directory WHERE workspace_id = ?1 AND lifecycle <> 'deleted'
        ORDER BY title COLLATE NOCASE, automation_id`, request.workspaceId, request.userId,
    ).toArray();
    // The management read rule (`sidekickReaderAllows`), the same one the
    // detail screen applies: a guest is not listed Organization-scope
    // Sidekicks, and a personal one is listed to its author, the person it
    // runs as and the people it is shared with.
    // The role decides Organization-scope rows only, so it is read at most
    // once and only when such a row is not already the person's own.
    let actorRole: "owner" | "admin" | "member" | null | undefined = request.accessClass === undefined
      ? undefined
      : request.accessClass === "guest" ? null : request.role ?? null;
    const admitted: typeof candidates = [];
    for (const row of candidates) {
      const own = row.author_user_id === request.userId || row.run_as_user_id === request.userId;
      if (actorRole === undefined && row.scope === "workspace" && !own) {
        const relationship = await this.readRelationship(request.workspaceId, request.userId);
        actorRole = relationship?.accessClass === "guest" ? null : relationship?.role ?? null;
      }
      // `sidekickReaderAllows`' rule, with the list membership read above.
      if (sidekickAdmits({ scope: row.scope, author: row.author_user_id === request.userId,
        executor: row.run_as_user_id === request.userId, shared: row.shared === 1 }, (actorRole ?? null) !== null)) {
        admitted.push(row);
      }
    }
    const report = this.invalidAppearanceReporter(request.workspaceId);
    // The sidebar's rule: a member's own reach, without an owner's into every Canvas.
    const canvases = canvasesAttachedTo(this.state.storage.sql,
      { userId: request.userId, actorRole: request.accessClass === "guest" ? null : "member" }, admitted.map((row) => row.automation_id), canvasAppearanceReporter(this.env));
    return { items: admitted.map((row) => ({ ...automationSummary(row, report), attachedCanvases: canvases.get(row.automation_id) ?? [] })) };
  }

  /**
   * Replace one destination's registration rows, inside the caller's
   * transaction, and return the event sequence they take effect after: an
   * event admitted before the call is never matched by a rule that did not
   * exist when it arrived. A hosted Sidekick's own transaction writes through
   * here.
   */
  private replaceExternalEventRegistrationRows(
    request: z.infer<typeof ExternalEventRegistrationProjectionV1Schema>,
    destinationKey: string,
    now: number,
    preserveActive = false,
  ): { effectiveAfterEventSequence: number; applied: true } {
    const destinationKind = request.destination.kind;
    const cutoff = this.latestConnectorEventSequence();
    this.state.storage.sql.exec(
      `UPDATE workspace_external_event_registrations
          SET state = 'removed', updated_at = ?
        WHERE destination_kind = ? AND destination_key = ?
          AND state = 'active' AND (? = 0 OR registration_id NOT IN (SELECT value FROM json_each(?)))`,
      now,
      destinationKind,
      destinationKey,
      preserveActive ? 1 : 0,
      JSON.stringify(request.evaluators.map((evaluator) => evaluator.evaluatorId)),
    );
    for (const evaluator of request.evaluators) {
      if (preserveActive && this.state.storage.sql.exec(
        `SELECT 1 FROM workspace_external_event_registrations WHERE registration_id=? AND destination_key=?
          AND state='active' AND evaluator_json=?`, evaluator.evaluatorId, destinationKey, JSON.stringify(evaluator),
      ).toArray().length > 0) continue;
      this.state.storage.sql.exec(
        `INSERT INTO workspace_external_event_registrations
           (registration_id, destination_key, workspace_id, effective_after_event_sequence,
            connection_id, connector_type, event_type, resource_id, evaluator_json,
            destination_kind, automation_id, workstream_id, substream_id,
            destination_resource_id, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
         ON CONFLICT(registration_id) DO UPDATE SET state = 'active', effective_after_event_sequence = excluded.effective_after_event_sequence,
           connection_id = excluded.connection_id, connector_type = excluded.connector_type,
           event_type = excluded.event_type, resource_id = excluded.resource_id, evaluator_json = excluded.evaluator_json,
           updated_at = excluded.updated_at`,
        // Each row keeps its evaluator's id, which is what an admitted event names.
        evaluator.evaluatorId,
        destinationKey,
        request.workspaceId,
        cutoff,
        evaluator.source.connectionId,
        evaluator.source.connectorType,
        evaluator.source.eventType,
        evaluator.source.resourceId ?? null,
        JSON.stringify(evaluator),
        destinationKind,
        request.destination.automationId,
        null,
        null,
        null,
        now,
        now,
      );
    }
    // Rows removed long ago are noise in every candidate scan; keep the
    // table to what still matches.
    this.state.storage.sql.exec(
      `DELETE FROM workspace_external_event_registrations
        WHERE state = 'removed' AND updated_at < ?`,
      now - 24 * 60 * 60_000,
    );
    return { effectiveAfterEventSequence: cutoff, applied: true };
  }

  /**
   * Queue the joins a Sidekick's saved Slack sources need (the Slack storage
   * decides what they are; see `enqueueSlackSourceJoins`) and hand each to the
   * ingress queue. Best effort: the registration has committed, and a join
   * that failed to queue is logged and made again by the next save.
   */
  private async joinSlackSourceConversations(
    workspaceId: string,
    automationId: string,
    revision: number,
    evaluators: readonly { source: { connectorType: string; connectionId: string }; when: unknown }[],
  ): Promise<void> {
    let jobs: Awaited<ReturnType<typeof enqueueSlackSourceJoins>>;
    try {
      jobs = await enqueueSlackSourceJoins(this.state.storage, {
        workspaceId, automationId, revision, evaluators, appId: this.env.SLACK_APP_ID ?? null,
      });
    } catch (error) {
      logWarn(this.env, "slack_sidekick_source_join_enqueue_failed", {
        workspace_id: workspaceId,
        automation_id: automationId,
        reason: diagnosticErrorCode(error, "slack_sidekick_source_join_enqueue_failed"),
      });
      return;
    }
    if (jobs.length > 0) this.refreshScheduleAfterSlackWrite(workspaceId);
    for (const job of jobs) {
      try {
        await sendInteractive(this.env, SlackIngressQueueMessageSchema.parse({
          kind: "slack_ingress",
          region: this.env.AVALON_REGION,
          workspaceId,
          jobId: job.jobId,
        }));
      } catch (error) {
        logWarn(this.env, "slack_sidekick_source_join_enqueue_failed", {
          workspace_id: workspaceId,
          automation_id: automationId,
          connection_id: job.connectionId,
          reason: diagnosticErrorCode(error, "slack_sidekick_source_join_enqueue_failed"),
        });
      }
    }
  }

  /** Cheap connector-ingress admission check; matching still happens after normalization. */
  async hasActiveExternalEventRegistration(input: unknown): Promise<{ active: boolean }> {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema,
      connectionId: IdSchema,
      eventType: z.string().min(1).max(200),
    }).parse(input);
    this.assertWorkspace(request.workspaceId);
    const row = this.state.storage.sql.exec<{ one: number }>(
      `SELECT 1 AS one
         FROM workspace_external_event_registrations
        WHERE workspace_id = ? AND connection_id = ? AND event_type = ? AND state = 'active'
        LIMIT 1`,
      request.workspaceId,
      request.connectionId,
      request.eventType,
    ).toArray()[0];
    return { active: row !== undefined };
  }

  /**
   * Every destination one accepted event reaches, each as a complete Queue
   * message.
   *
   * No ledger and no lease. Each delivery carries the registration, the
   * destination and the event, and the object it lands on is idempotent on
   * that pair: an automation keys its run on the event id, a watched work
   * stream keys its receipt on the event and registration ids. A redelivery
   * is therefore a no-op there, which is all a lease ever guaranteed.
   */
  async matchExternalEventDestinations(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, eventId: IdSchema }), input, "match_external_event_destinations");
    this.assertWorkspace(request.workspaceId);
    const event = this.state.storage.sql.exec<{
      event_id: string;
      event_sequence: number;
      payload_hash: string;
      connection_id: string;
      connector_type: string;
      event_type: string;
      title: string;
      summary: string;
      occurred_at: number;
      text_snippet: string | null;
      metadata_json: string;
      connection_scope: string;
      connection_owner_user_id: string | null;
      target_user_ids_json: string;
      visibility_json: string;
    }>(`SELECT event_id, event_sequence, payload_hash, connection_id, connector_type,
              event_type, title, summary, occurred_at, text_snippet, metadata_json,
              connection_scope, connection_owner_user_id, target_user_ids_json, visibility_json
          FROM workspace_connector_events WHERE event_id = ?`, request.eventId).toArray()[0];
    if (!event) throw new Error("connector_event_not_found");
    const metadata = JSON.parse(event.metadata_json) as Record<string, unknown>;
    const context = externalEventContext(metadata, event.text_snippet);
    const resourceIds = Array.isArray(metadata.resourceIds)
      ? metadata.resourceIds.filter((value): value is string => typeof value === "string")
      : [];
    const registrations = this.state.storage.sql.exec<{
      registration_id: string;
      resource_id: string | null;
      evaluator_json: string;
      destination_kind: "automation" | "workstream_resource_update";
      automation_id: string | null;
      workstream_id: string | null;
      substream_id: string | null;
      destination_resource_id: string | null;
    }>(`SELECT registration_id, resource_id, evaluator_json, destination_kind, automation_id,
              workstream_id, substream_id, destination_resource_id
          FROM workspace_external_event_registrations
         WHERE state = 'active' AND connection_id = ? AND connector_type = ?
           AND event_type = ? AND effective_after_event_sequence < ?
         ORDER BY registration_id`,
    event.connection_id, event.connector_type, event.event_type, event.event_sequence).toArray();
    // Who this activity may reach, from the one implementation of that rule.
    // An automation is a reader like any other: a message in a private Slack
    // channel arrives on the *workspace* connection and carries its restriction
    // in `visibility`, so matching on connection and event type alone would let
    // a personal automation's evaluator probe content its author cannot see.
    const restrictedUserIds = restrictedActivityUserIds(event);
    // The host wrote the occurrence key beside the provider's metadata at
    // ingest; the destination gets it as its own field and dedupes on it.
    const { occurrenceKey, ...eventMetadata } = metadata;
    const workspaceEvent = {
      id: event.event_id,
      eventSequence: event.event_sequence,
      eventType: event.event_type,
      title: event.title,
      summary: event.summary,
      textSnippet: event.text_snippet ?? "",
      metadata: eventMetadata,
      ...(typeof occurrenceKey === "string" && occurrenceKey.length > 0 ? { occurrenceKey } : {}),
      occurredAt: event.occurred_at,
      audienceUserIds: restrictedUserIds ?? [],
      audienceKind: restrictedUserIds === null ? "workspace" as const : "restricted" as const,
      sourceConnectionId: event.connection_id,
      sourceConnectionScope: event.connection_scope === "personal" ? "personal" as const : "workspace" as const,
      sourceConnectionOwnerUserId: event.connection_owner_user_id,
    };
    // A message in a bound external conversation is claimed by its binding,
    // as a matched watch claims one. The adapter wrote the binding key beside the provider
    // metadata; any connector that writes one is resolved the same way.
    const boundKey = ExternalConversationKeySchema.safeParse({
      installationId: metadata.externalConversationInstallationId,
      path: metadata.externalConversationPath,
    });
    const binding = !boundKey.success ? null : this.externalBindings().resolve({
      installationId: boundKey.data.installationId,
      path: boundKey.data.path,
      addressed: false,
      claimKey: null,
      pendingStaleBefore: new Date(0).toISOString(),
    });
    // A reply bound to a Sidekick's run continues that run through the
    // binding. The same message is not also a new trigger for that Sidekick,
    // or one answer would start a second run beside the one it answers.
    const boundSidekickId = binding?.outcome === "deliver" && binding.target.parentKind === "automation"
      ? binding.target.parentId
      : null;
    const sourceRelationships: SidekickSourceRelationships = new Map();
    const matches = await Promise.all(registrations.map(async (registration) => {
      if (registration.resource_id && !resourceIds.includes(registration.resource_id)) return [];
      if (boundSidekickId !== null && registration.automation_id === boundSidekickId) return [];
      const evaluator = ExternalEventEvaluatorV1Schema.parse(JSON.parse(registration.evaluator_json));
      if (!evaluateExternalEventPredicate(evaluator.when, context)) return [];
      if (registration.destination_kind === "automation") {
        const sidekick = registration.automation_id === null ? null : await this.sidekickParent(registration.automation_id, request.workspaceId);
        // Whose events may start a Sidekick is its sources' answer, never its
        // delegates': see docs/sidekick-sources.md.
        if (!sidekick || await sidekick.eventSource(workspaceEvent, registration.registration_id, sourceRelationships) === null) {
          if (sidekick && registration.automation_id) await this.sidekickCall(registration.automation_id, request.workspaceId,
            (target) => target.noteDelegationAttention("event_no_eligible_delegate"));
          logInfo(this.env, "external_event_source_refused", {
            workspace_id: request.workspaceId, event_id: request.eventId,
            automation_id: registration.automation_id, code: "sidekick_source_not_permitted",
          });
          return [];
        }
      }
      const destination = registration.destination_kind === "automation"
        ? { kind: "automation" as const, automationId: registration.automation_id! }
        : {
            kind: "workstream_resource_update" as const,
            workstreamId: registration.workstream_id!,
            substreamId: registration.substream_id!,
            resourceId: registration.destination_resource_id!,
          };
      return [WorkspaceExternalEventDeliveryQueueMessageSchema.parse({
        type: "workspace_external_event_delivery_v1",
        schemaVersion: 1,
        region: this.env.AVALON_REGION,
        workspaceId: request.workspaceId,
        registrationId: registration.registration_id,
        destination,
        event: workspaceEvent,
        payloadHash: event.payload_hash,
      })];
    }));
    const deliveries = matches.flat();
    // A silent non-match reads exactly like a lost event to the person whose
    // automation never fired; the count and the event are what they need.
    logInfo(this.env, "external_event_matched", {
      workspace_id: request.workspaceId,
      event_id: request.eventId,
      event_type: event.event_type,
      connector_type: event.connector_type,
      delivery_count: deliveries.length,
      destinations: deliveries.map((delivery) => `${delivery.destination.kind}:${delivery.registrationId}`).slice(0, 20),
    });
    return WorkspaceExternalEventMatchResultSchema.parse({
      matched: deliveries.length > 0 || binding?.outcome === "deliver",
      deliveries,
    });
  }

  private latestConnectorEventSequence(): number {
    return this.state.storage.sql.exec<{ sequence: number }>(
      `SELECT COALESCE(MAX(event_sequence), 0) AS sequence FROM workspace_connector_events`,
    ).one().sequence;
  }

  /**
   * The Organization's General Space with its hosted parent, created once.
   *
   * Two forms, because `SpaceService` writes the D1 anchor under General's id
   * before General exists and so has to learn first whether it does. Without
   * a `spaceId` this only answers: General, or `absent`; that is the whole
   * cost for every caller after the first. With one, General and its hosted
   * parent are written in one transaction, or the General a concurrent caller
   * made is the answer (`created: false`) and the unique partial index is
   * still what decided it.
   */

  /** This person's personal system prompt here; empty text and revision 0 for none. */
  async personalSystemPrompt(input: PersonalSystemPromptReadRequest): Promise<PersonalSystemPromptRecord> {
    await this.initialized;
    const request = parseRpcInput(PersonalSystemPromptReadRequestSchema, input, "personal_system_prompt");
    this.assertWorkspace(request.workspaceId);
    const row = this.state.storage.sql.exec<{ text: string; revision: number }>(
      `SELECT text, revision FROM member_personal_system_prompts WHERE user_id = ?`,
      request.userId,
    ).toArray()[0];
    return { personalSystemPrompt: row?.text ?? "", revision: row?.revision ?? 0 };
  }

  /** Replace this person's personal system prompt and answer with what was stored. */
  async savePersonalSystemPrompt(input: PersonalSystemPromptWriteRequest): Promise<PersonalSystemPromptRecord> {
    await this.initialized;
    const request = parseRpcInput(PersonalSystemPromptWriteRequestSchema, input, "save_personal_system_prompt");
    this.assertWorkspace(request.workspaceId);
    const row = this.state.storage.sql.exec<{ text: string; revision: number }>(
      `INSERT INTO member_personal_system_prompts (user_id, text, revision, updated_at) VALUES (?, ?, 1, ?)
       ON CONFLICT (user_id) DO UPDATE SET text = excluded.text, revision = revision + 1,
         updated_at = excluded.updated_at
       RETURNING text, revision`,
      request.userId,
      request.personalSystemPrompt,
      Date.now(),
    ).one();
    return { personalSystemPrompt: row.text, revision: row.revision };
  }

  async memberPreferences(input: MemberPreferencesReadRequest): Promise<MemberPreferences> {
    await this.initialized;
    const request = parseRpcInput(MemberPreferencesReadRequestSchema, input, "member_preferences");
    this.assertWorkspace(request.workspaceId);
    return this.readMemberPreferences(request.userId);
  }

  /**
   * Save what this person changed and answer with everything stored. A field,
   * kind or push switch the save leaves out keeps its stored value.
   */
  async saveMemberPreferences(input: MemberPreferencesWriteRequest): Promise<MemberPreferences> {
    await this.initialized;
    const request = parseRpcInput(MemberPreferencesWriteRequestSchema, input, "save_member_preferences");
    this.assertWorkspace(request.workspaceId);
    const row = this.memberPreferencesRow(request.userId);
    const current = storedMemberPreferences(row);
    const showAgentWork = request.preferences.showAgentWork ?? current.showAgentWork;
    const push = mergePushPreferences(storedPushPreferences(row?.push_json), request.preferences.push);
    const notify = savedNotify(row, current.notify, request.preferences);
    const stored = { show_agent_work: showAgentWork ? 1 : 0, push_json: JSON.stringify(push), notify_json: JSON.stringify(notify) };
    this.state.storage.sql.exec(
      `INSERT INTO member_preferences (user_id, show_agent_work, push_json, notify_json, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET show_agent_work = excluded.show_agent_work,
         push_json = excluded.push_json, notify_json = excluded.notify_json, updated_at = excluded.updated_at`,
      request.userId,
      stored.show_agent_work,
      stored.push_json,
      stored.notify_json,
      Date.now(),
    );
    return storedMemberPreferences(stored);
  }

  /**
   * The audiences a new Canvas starts with; see canvas-sharing-defaults.ts.
   * Settings may ask before the Organization has any Canvas, so this binds
   * the object's identity as `canvasCreate` does.
   */
  async canvasSharingDefaults(input: CanvasSharingDefaultsReadRequest): Promise<CanvasSharingDefaults> {
    await this.initialized;
    const request = parseRpcInput(CanvasSharingDefaultsReadRequestSchema, input, "canvas_sharing_defaults");
    await this.ensureParentWorkspace(request.workspaceId);
    return readCanvasSharingDefaults(this.state.storage.sql);
  }

  /** Save the defaults given; the caller has checked the person administers the Organization. */
  async saveCanvasSharingDefaults(input: CanvasSharingDefaultsWriteRequest): Promise<CanvasSharingDefaults> {
    await this.initialized;
    const request = parseRpcInput(CanvasSharingDefaultsWriteRequestSchema, input, "save_canvas_sharing_defaults");
    await this.ensureParentWorkspace(request.workspaceId);
    return saveCanvasSharingDefaults(this.state.storage.sql, request.defaults, Date.now());
  }

  private memberPreferencesRow(userId: string) {
    return this.state.storage.sql.exec<{ show_agent_work: number; push_json: string; notify_json: string }>(
      `SELECT show_agent_work, push_json, notify_json FROM member_preferences WHERE user_id = ?`,
      userId,
    ).toArray()[0];
  }

  private readMemberPreferences(userId: string): MemberPreferences {
    return storedMemberPreferences(this.memberPreferencesRow(userId));
  }

  /** Whether this person's choices send a notification of this kind on this channel. */
  async notificationAllows(input: NotificationAllowsRequest): Promise<boolean> {
    await this.initialized;
    const request = parseRpcInput(NotificationAllowsRequestSchema, input, "notification_allows");
    this.assertWorkspace(request.workspaceId);
    // A person's choice for one Canvas's notices outranks their Settings for it.
    const override = request.kind === "canvas_notice" && request.parentId !== undefined
      ? canvasNoticeOverride(this.state.storage.sql, request.parentId, request.userId) : undefined;
    if (override !== undefined) return override.includes(request.channel);
    return notificationAllows(this.readMemberPreferences(request.userId).notify, request.kind, request.channel);
  }

  /**
   * Tell each socket which of these resources have a new head, so a preview
   * open on one moves to it. A socket hears only the artifacts of a Canvas its
   * person may open (`canvas_artifacts`, written by the publish that attached
   * each one). Not on the waterline and never replayed: a client that was
   * away reads each head when it next opens the Canvas.
   *
   * The heads are built from bounded columns (`readResourceHeads`), so the
   * event is assembled rather than parsed again for every person.
   *
   * One visibility read per person, whatever the number of their sockets.
   */
  private publishResourceVersions(heads: readonly ResourceHead[]): void {
    if (heads.length === 0) return;
    const linkedTo = new Map<string, string[]>();
    for (const row of this.state.storage.sql.exec<{ resource_id: string; canvas_id: string }>(
      `SELECT resource_id, canvas_id FROM canvas_artifacts
        WHERE resource_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(heads.map((head) => head.resourceId)),
    )) {
      linkedTo.set(row.resource_id, [...linkedTo.get(row.resource_id) ?? [], row.canvas_id]);
    }
    if (linkedTo.size === 0) return;
    const occurredAt = new Date().toISOString();
    const payloads = new Map<string, string | null>();
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment?.subscribed) continue;
      const key = `${attachment.userId}:${attachment.accessClass ?? "member"}`;
      let payload = payloads.get(key);
      if (payload === undefined) {
        const viewer = viewerOf(attachment);
        const opened = new Map<string, boolean>();
        // An artifact belongs to the Canvas whose conversation made it; the
        // viewer is sent its head when they may open that Canvas.
        const opens = (canvasId: string): boolean => {
          let open = opened.get(canvasId);
          if (open === undefined) {
            open = this.canvasVisible(viewer, canvasId) === true;
            opened.set(canvasId, open);
          }
          return open;
        };
        const visible = heads.filter((head) => (linkedTo.get(head.resourceId) ?? []).some(opens));
        const event: WorkspaceResourceVersionsEvent = {
          type: "workspace_resource_versions",
          occurredAt,
          resources: visible,
        };
        payload = visible.length === 0 ? null : JSON.stringify(event);
        payloads.set(key, payload);
      }
      if (payload === null) continue;
      try {
        socket.send(payload);
      } catch {
        // Hibernation owns cleanup; a reconnecting client reads the heads it opens.
      }
    }
  }

  /**
   * The conversations one listed thread's job runs over, or `null` (settling
   * the row) when there is nothing to do. Server-to-server, like the
   * channel-colour RPCs above.
   */
  async applyConversationView(input: unknown): Promise<void> {
    await this.initialized;
    const value = parseRpcInput(ConversationViewProjectionSchema, input, "conversation_view_projection");
    this.assertWorkspace(value.workspaceId);
    if (value.region !== this.env.AVALON_REGION) throw new Error("conversation_view_region_mismatch");
    new WorkspaceConversationView(this.state.storage).apply(value);
  }

  /**
   * The conversation one marked row asks to refresh the digest copies of, or
   * `null` (settling the row when the holder is gone) when there is nothing to
   * do. Server-to-server, like the channel-colour RPCs above.
   */
  async memoryDigestSyncWork(input: MemoryDigestSyncMessage): Promise<MemoryDigestSyncWork> {
    await this.initialized;
    const request = parseRpcInput(MemoryDigestSyncMessageSchema, input, "memory_digest_sync_work");
    this.assertWorkspace(request.workspaceId);
    const work = MemoryDigestSyncWorkSchema.parse(this.state.storage.transactionSync(() => memoryDigestSyncWork(
      this.state.storage.sql, { conversation: request.conversation, revision: request.revision },
    )));
    // A settled row may be the last of its batch, which lets the next one go.
    if (work === null) await this.armNextAlarm();
    return work;
  }

  /** Settle a conversation whose digest copies were refreshed. */
  async completeMemoryDigestSync(input: MemoryDigestSyncMessage): Promise<boolean> {
    await this.initialized;
    const request = parseRpcInput(MemoryDigestSyncMessageSchema, input, "complete_memory_digest_sync");
    this.assertWorkspace(request.workspaceId);
    const completed = completeMemoryDigestSync(this.state.storage.sql, request.conversation, request.revision);
    await this.armNextAlarm();
    return completed;
  }

  /** A conversation the consumer could not refresh: it retries at its own gate and holds back nothing. */
  async releaseMemoryDigestSync(input: MemoryDigestSyncMessage): Promise<boolean> {
    await this.initialized;
    const request = parseRpcInput(MemoryDigestSyncMessageSchema, input, "release_memory_digest_sync");
    this.assertWorkspace(request.workspaceId);
    const released = releaseMemoryDigestSync(this.state.storage.sql, request.conversation, request.revision);
    await this.armNextAlarm();
    return released;
  }

  /**
   * Accept one workspace-scoped connector event from the regional Queue.
   *
   * The ingress identifier names a delivery attempt. Provider identity and the
   * connector dedupe key choose the canonical event, so an at-least-once Queue
   * delivery or a provider replay cannot create a second durable record.
   */
  async ingestConnectorEvent(
    input: WorkspaceConnectorEventIngestRequest,
  ): Promise<WorkspaceConnectorEventIngestResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceConnectorEventIngestRequestSchema, input, "ingest_connector_event");
    if (!this.workspaceId()) {
      this.ensureIdentity(
        request.workspaceId,
        await workspacePlacementAffinity(this.env, request.workspaceId),
      );
    }
    this.assertWorkspace(request.workspaceId);
    const activity = request.event.activity;
    // Evaluators address canonical Rally identities, never provider IDs. Resolve
    // provider relationships once before the canonical event commits so every
    // destination sees one closed context without per-evaluator provider work.
    const relatedResourceIds = resolveWorkspaceEventResources(this.state.storage.sql, {
      workspaceId: request.workspaceId,
      connectionId: activity.connectionId,
      provider: activity.provider,
      providerResourceId: activity.providerResourceId,
      entityKeys: activity.entityKeys,
    });
    const resolvedPeople = (activity.externalPeople ?? []).flatMap((person) => {
      // SQL equality with NULL cannot match an identity; Gmail addresses have
      // no provider user ID, so avoid a query per address on large messages.
      if (!person.providerUserId || !person.providerTenantId) return [];
      const row = this.state.storage.sql.exec<{ user_id: string }>(
        `SELECT user_id FROM external_user_identities
          WHERE workspace_id = ? AND provider = ?
            AND provider_tenant_id = ? AND provider_user_id = ?`,
        request.workspaceId,
        person.provider,
        person.providerTenantId,
        person.providerUserId,
      ).toArray()[0];
      return row ? [{ userId: row.user_id, role: person.role }] : [];
    });
    const participantPersonIds = [...new Set(resolvedPeople.map((person) => person.userId))];
    const authorPersonIds = [...new Set(resolvedPeople
      .filter((person) => person.role === "author" || person.role === "actor")
      .map((person) => person.userId))];
    // The occurrence key is the adapter's, never the provider payload's: a
    // same-named key in the activity's metadata is dropped here — metadata
    // can carry whatever a provider put there — and the one the contract
    // carries is written under the host's name for the matcher to lift.
    const providerMetadata = Object.fromEntries(
      Object.entries(activity.metadata).filter(([key]) => key !== "occurrenceKey"),
    );
    const evaluatorMetadata = {
      ...providerMetadata,
      ...(activity.occurrenceKey ? { occurrenceKey: activity.occurrenceKey } : {}),
      ...(relatedResourceIds.length > 0 ? { resourceIds: relatedResourceIds } : {}),
      ...(participantPersonIds.length > 0 ? { participantPersonIds } : {}),
      ...(authorPersonIds.length > 0 ? { authorPersonIds } : {}),
      ...(authorPersonIds[0] ? { actorPersonId: authorPersonIds[0] } : {}),
    };
    const contentFingerprint = activity.providerResourceId
      ? await workspaceConnectorEventContentFingerprint(request.event)
      : null;
    // Hashing awaits outside the transaction. Recheck the exact snapshot hash
    // before using a compatibility result, because another ingest can interleave.
    const replayCandidates = activity.provider === "google" ? this.state.storage.sql.exec<WorkspaceConnectorEventRow>(
      `SELECT * FROM workspace_connector_events WHERE event_id = (
         SELECT connector_event_id FROM workspace_connector_event_ingress_receipts WHERE ingress_event_id = ?)
       OR (connection_id = ? AND (provider_event_id = ? AND event_type = ? OR dedupe_key = ?))`,
      request.ingressEventId, activity.connectionId, activity.providerEventId, activity.eventType, activity.dedupeKey,
    ).toArray() : [];
    const compatibleReplays = new Map<string, { hash: string; enrichment: { event: WorkspaceConnectorEvent; hash: string; fingerprint: string } | null }>();
    for (const candidate of replayCandidates) {
      if (candidate.payload_hash === request.payloadHash) continue;
      const compatibility = await googleConnectorReplayCompatibility(
        connectorEventFromRow(this.state.storage.sql, candidate, request.workspaceId, this.env.AVALON_REGION), request.event,
      );
      if (compatibility.compatible) {
        const event = compatibility.enrichedEvent;
        const enrichment = event ? {
          event,
          hash: await workspaceConnectorEventPayloadHash(event),
          fingerprint: await workspaceConnectorEventContentFingerprint(event),
        } : null;
        compatibleReplays.set(candidate.event_id, { hash: candidate.payload_hash, enrichment });
      }
    }
    const compatible = (eventId: string, hash: string) => {
      const snapshot = compatibleReplays.get(eventId);
      if (snapshot && snapshot.hash !== hash) throw new Error("connector_event_replay_raced");
      return Boolean(snapshot);
    };
    const enrichReplay = (eventId: string) => {
      const snapshot = compatibleReplays.get(eventId);
      const enrichment = snapshot?.enrichment;
      if (!enrichment) return;
      const row = this.state.storage.sql.exec<{ payload_hash: string; metadata_json: string }>(
        "SELECT payload_hash, metadata_json FROM workspace_connector_events WHERE event_id = ?", eventId).one();
      if (row.payload_hash !== snapshot.hash) throw new Error("connector_event_replay_raced");
      this.state.storage.sql.exec("DELETE FROM workspace_connector_event_people WHERE event_id = ?", eventId);
      writeConnectorEventPeople(this.state.storage.sql, eventId, enrichment.event.activity.externalPeople ?? []);
      // Keep host-derived evaluator identities while enriching provider context.
      const previousMetadata = JSON.parse(row.metadata_json);
      for (const key of ["resourceIds", "participantPersonIds", "authorPersonIds"] as const) {
        const combined = [...(previousMetadata[key] ?? []), ...(evaluatorMetadata[key] ?? [])];
        if (combined.length > 0) previousMetadata[key] = [...new Set(combined)];
      }
      previousMetadata.actorPersonId ??= evaluatorMetadata.actorPersonId;
      this.state.storage.sql.exec("UPDATE workspace_connector_events SET payload_hash = ?, metadata_json = ?, external_people_json = '[]' WHERE event_id = ?",
        enrichment.hash, JSON.stringify({ ...previousMetadata, ...enrichment.event.activity.metadata }), eventId);
      this.state.storage.sql.exec(
        "UPDATE workspace_connector_event_latest_content SET content_fingerprint = ? WHERE event_id = ?", enrichment.fingerprint, eventId);
    };
    let unchangedContent = false;
    const result = WorkspaceConnectorEventIngestResultSchema.parse(
      this.state.storage.transactionSync(() => {
        const receipt = this.state.storage.sql.exec<{
          payload_hash: string;
          canonical_payload_hash: string;
          connector_event_id: string;
          processing_status: WorkspaceConnectorEventRow["processing_status"];
          processing_attempt: number;
          provider_event_id: string;
          dedupe_key: string;
          restored_event_id: string | null;
        }>(
          `SELECT receipt.payload_hash, event.payload_hash AS canonical_payload_hash, receipt.connector_event_id, event.processing_status,
                  event.processing_attempt, event.provider_event_id, event.dedupe_key,
                  restored.event_id AS restored_event_id
             FROM workspace_connector_event_ingress_receipts receipt
             JOIN workspace_connector_events event ON event.event_id = receipt.connector_event_id
             LEFT JOIN workspace_connector_events restored
               ON restored.event_id = receipt.restored_event_id
              AND restored.processing_status = 'pending'
            WHERE receipt.ingress_event_id = ?`,
          request.ingressEventId,
        ).toArray()[0];
        if (receipt) {
          if (receipt.payload_hash !== request.payloadHash && receipt.canonical_payload_hash !== request.payloadHash
            && !compatible(receipt.connector_event_id, receipt.canonical_payload_hash)) {
            throw new Error("connector_event_ingress_idempotency_conflict");
          }
          enrichReplay(receipt.connector_event_id);
          // Only a content match receipts a delivery against an event with
          // neither its provider identity nor its dedupe key, so a redelivered
          // repeat is still answered as one.
          unchangedContent = receipt.provider_event_id !== activity.providerEventId
            && receipt.dedupe_key !== activity.dedupeKey;
          return {
            eventId: receipt.connector_event_id,
            duplicate: true,
            processingStatus: receipt.processing_status,
            processingAttempt: receipt.processing_attempt,
            ...(unchangedContent ? { unchangedContent: true as const } : {}),
            ...(receipt.restored_event_id ? { restoredEventId: receipt.restored_event_id } : {}),
          };
        }

        const byProvider = this.state.storage.sql.exec<WorkspaceConnectorEventRow>(
          `SELECT * FROM workspace_connector_events
            WHERE connection_id = ? AND provider_event_id = ? AND event_type = ?`,
          activity.connectionId,
          activity.providerEventId,
          activity.eventType,
        ).toArray()[0];
        const byDedupe = this.state.storage.sql.exec<WorkspaceConnectorEventRow>(
          `SELECT * FROM workspace_connector_events
            WHERE connection_id = ? AND dedupe_key = ?`,
          activity.connectionId,
          activity.dedupeKey,
        ).toArray()[0];
        if (byProvider && byDedupe && byProvider.event_id !== byDedupe.event_id) {
          throw new Error("connector_event_identity_collision");
        }
        const canonical = byProvider ?? byDedupe;
        if (canonical && canonical.payload_hash !== request.payloadHash
          && !compatible(canonical.event_id, canonical.payload_hash)) {
          throw new Error("connector_event_identity_reused_with_different_content");
        }
        if (canonical) enrichReplay(canonical.event_id);

        const now = Date.now();
        const occurredAt = Date.parse(activity.occurredAt);
        // What this resource's latest content is, and the newest occurrence it
        // stands for. See docs/connectors.md#dropping-events-that-say-nothing-new.
        const latest = !canonical && contentFingerprint
          ? this.state.storage.sql.exec<{
            content_fingerprint: string;
            occurred_at: number;
            dropped_json: string | null;
            event_id: string;
            processing_status: WorkspaceConnectorEventRow["processing_status"];
            processing_attempt: number;
          }>(
            `SELECT latest.content_fingerprint, latest.occurred_at, latest.dropped_json,
                    event.event_id, event.processing_status, event.processing_attempt
               FROM workspace_connector_event_latest_content latest
               JOIN workspace_connector_events event ON event.event_id = latest.event_id
              WHERE latest.connection_id = ? AND latest.event_type = ?
                AND latest.provider_resource_id = ?`,
            activity.connectionId,
            activity.eventType,
            activity.providerResourceId,
          ).toArray()[0]
          : undefined;
        // Arriving no earlier than the latest occurrence, a repeat of its
        // content is that event again: receipted against it, and nothing new
        // is stored or processed. Its identity is kept on the row in case an
        // older, different event arrives after it. Never a failed event: its
        // content was never delivered, so a repeat of it is stored with a
        // fresh retry budget instead.
        const inOrder = !latest || occurredAt >= latest.occurred_at;
        const unchanged = latest && inOrder
          && latest.content_fingerprint === contentFingerprint
          && latest.processing_status !== "failed"
          ? latest
          : undefined;
        unchangedContent = Boolean(unchanged);
        const existing = canonical ?? unchanged;
        let eventId = existing?.event_id ?? activity.id;
        let processingStatus = existing?.processing_status ?? "pending";
        let restoredEventId: string | null = null;
        if (unchanged) {
          this.state.storage.sql.exec(
            `UPDATE workspace_connector_event_latest_content
                SET occurred_at = ?, dropped_json = ?
              WHERE connection_id = ? AND event_type = ? AND provider_resource_id = ?`,
            occurredAt,
            JSON.stringify({
              eventId: activity.id,
              payloadHash: request.payloadHash,
              providerEventId: activity.providerEventId,
              dedupeKey: activity.dedupeKey,
              occurredAt,
              receivedAt: Date.parse(activity.receivedAt),
              payloadRef: activity.payloadRef,
            } satisfies DroppedConnectorEventIdentity),
            activity.connectionId,
            activity.eventType,
            activity.providerResourceId,
          );
        }
        if (!existing) {
          this.state.storage.sql.exec(
            `INSERT INTO workspace_connector_events (
              event_id, payload_hash, connection_id, connection_scope,
              connection_owner_user_id, connector_type, provider,
              provider_event_id, event_type, resource_type, provider_resource_id,
              item_type, item_id,
              actor_json, subject_json, occurred_at, received_at, title, summary,
              text_snippet, payload_ref, visibility_json, target_user_ids_json,
              entity_keys_json, dedupe_key, raw_content_hash, metadata_json,
              external_people_json, processing_status, workflow_instance_id,
              processing_attempt, claimed_at, processed_at, processing_error, created_at, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, 'pending', NULL, -1, NULL, NULL, NULL, ?, ?
            )`,
            activity.id,
            request.payloadHash,
            activity.connectionId,
            activity.connectionScope,
            activity.connectionOwnerUserId,
            request.event.connectorType,
            activity.provider,
            activity.providerEventId,
            activity.eventType,
            activity.resourceType,
            activity.providerResourceId,
            activity.item?.type ?? null,
            activity.item?.id ?? null,
            JSON.stringify(activity.actor),
            JSON.stringify(activity.subject),
            occurredAt,
            Date.parse(activity.receivedAt),
            activity.title,
            activity.summary,
            activity.textSnippet,
            activity.payloadRef,
            JSON.stringify(activity.visibility),
            JSON.stringify(activity.targetUserIds),
            JSON.stringify(activity.entityKeys),
            activity.dedupeKey,
            activity.rawContentHash,
            JSON.stringify(evaluatorMetadata),
            '[]',
            now,
            now,
          );
          writeConnectorEventPeople(this.state.storage.sql, activity.id, activity.externalPeople ?? []);
          eventId = activity.id;
          processingStatus = "pending";
          if (contentFingerprint && inOrder) {
            this.state.storage.sql.exec(
              `INSERT INTO workspace_connector_event_latest_content
                 (connection_id, event_type, provider_resource_id, content_fingerprint, event_id,
                  occurred_at, dropped_json)
               VALUES (?, ?, ?, ?, ?, ?, NULL)
               ON CONFLICT (connection_id, event_type, provider_resource_id) DO UPDATE SET
                 content_fingerprint = excluded.content_fingerprint,
                 event_id = excluded.event_id,
                 occurred_at = excluded.occurred_at,
                 dropped_json = NULL`,
              activity.connectionId,
              activity.eventType,
              activity.providerResourceId,
              contentFingerprint,
              activity.id,
              occurredAt,
            );
          } else if (latest?.dropped_json && latest.content_fingerprint !== contentFingerprint) {
            // A different event older than a dropped repeat: that repeat was
            // news after all, the state this one changed back from. Restore it
            // from the event whose content it repeated, under its own identity.
            const dropped = JSON.parse(latest.dropped_json) as DroppedConnectorEventIdentity;
            this.state.storage.sql.exec(
              `INSERT INTO workspace_connector_events (
                event_id, payload_hash, connection_id, connection_scope,
                connection_owner_user_id, connector_type, provider,
                provider_event_id, event_type, resource_type, provider_resource_id,
                item_type, item_id,
                actor_json, subject_json, occurred_at, received_at, title, summary,
                text_snippet, payload_ref, visibility_json, target_user_ids_json,
                entity_keys_json, dedupe_key, raw_content_hash, metadata_json,
                external_people_json, processing_status, workflow_instance_id,
                processing_attempt, claimed_at, processed_at, processing_error, created_at, updated_at
              )
              SELECT ?, ?, connection_id, connection_scope,
                     connection_owner_user_id, connector_type, provider,
                     ?, event_type, resource_type, provider_resource_id,
                     item_type, item_id,
                     actor_json, subject_json, ?, ?, title, summary,
                     text_snippet, ?, visibility_json, target_user_ids_json,
                     entity_keys_json, ?, raw_content_hash, metadata_json,
                     external_people_json, 'pending', NULL, -1, NULL, NULL, NULL, ?, ?
                FROM workspace_connector_events WHERE event_id = ?`,
              dropped.eventId,
              dropped.payloadHash,
              dropped.providerEventId,
              dropped.occurredAt,
              dropped.receivedAt,
              dropped.payloadRef,
              dropped.dedupeKey,
              now,
              now,
              latest.event_id,
            );
            this.state.storage.sql.exec(
              `UPDATE workspace_connector_event_latest_content
                  SET event_id = ?, dropped_json = NULL
                WHERE connection_id = ? AND event_type = ? AND provider_resource_id = ?`,
              dropped.eventId,
              activity.connectionId,
              activity.eventType,
              activity.providerResourceId,
            );
            copyConnectorEventPeople(this.state.storage.sql, latest.event_id, dropped.eventId);
            restoredEventId = dropped.eventId;
          }
        }
        this.state.storage.sql.exec(
          `INSERT INTO workspace_connector_event_ingress_receipts
             (ingress_event_id, payload_hash, connector_event_id, received_at, restored_event_id)
           VALUES (?, ?, ?, ?, ?)`,
          request.ingressEventId,
          request.payloadHash,
          eventId,
          now,
          restoredEventId,
        );
        this.state.storage.sql.exec(
          `DELETE FROM workspace_connector_event_ingress_receipts
            WHERE ingress_event_id IN (
              SELECT ingress_event_id FROM workspace_connector_event_ingress_receipts
               WHERE received_at < ?
               ORDER BY received_at, ingress_event_id LIMIT 100
            )`,
          now - CONNECTOR_EVENT_INGRESS_RECEIPT_RETENTION_MS,
        );
        return {
          eventId,
          duplicate: Boolean(existing),
          processingStatus,
          processingAttempt: existing?.processing_attempt ?? -1,
          ...(unchangedContent ? { unchangedContent: true as const } : {}),
          ...(restoredEventId ? { restoredEventId } : {}),
        };
      }),
    );
    logInfo(this.env, "connector_event_authority_ingested", {
      workspace_id: request.workspaceId,
      connection_id: activity.connectionId,
      connector_type: request.event.connectorType,
      provider: activity.provider,
      ingress_event_id: request.ingressEventId,
      connector_event_id: result.eventId,
      duplicate: result.duplicate,
      unchanged_content: unchangedContent,
      restored_event_id: result.restoredEventId ?? null,
      processing_status: result.processingStatus,
      processing_attempt: result.processingAttempt,
      outcome: "committed",
    });
    return result;
  }

  async connectorEvent(input: WorkspaceConnectorEventRequest): Promise<WorkspaceConnectorEvent | null> {
    await this.initialized;
    const request = WorkspaceConnectorEventRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const row = this.state.storage.sql.exec<WorkspaceConnectorEventRow>(
      `SELECT * FROM workspace_connector_events WHERE event_id = ?`,
      request.eventId,
    ).toArray()[0];
    return row ? connectorEventFromRow(this.state.storage.sql, row, request.workspaceId, this.env.AVALON_REGION) : null;
  }

  /** Delivery projection: avoid returning the entire roster when only context is needed. */
  async connectorEventContext(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, eventId: IdSchema }), input, "connector_event_context");
    this.assertWorkspace(request.workspaceId);
    const row = this.state.storage.sql.exec<{ text_snippet: string | null; metadata_json: string }>(
      "SELECT text_snippet, metadata_json FROM workspace_connector_events WHERE event_id = ?", request.eventId,
    ).toArray()[0];
    if (!row) throw new Error("connector_event_not_found");
    const { occurrenceKey, ...metadata } = z.record(z.string(), z.unknown()).parse(JSON.parse(row.metadata_json));
    void occurrenceKey; // The delivery carries the host-owned occurrence field separately.
    return { textSnippet: row.text_snippet ?? "", metadata };
  }

  async claimConnectorEvent(
    input: WorkspaceConnectorEventClaimRpcRequest,
  ): Promise<WorkspaceConnectorEventClaimRpcResult> {
    await this.initialized;
    const rpcRequest = parseRpcInput(WorkspaceConnectorEventClaimRpcRequestSchema, input, "claim_connector_event");
    const legacyWorkflowContract = "workflowInstanceId" in rpcRequest;
    const request: WorkspaceConnectorEventClaimRequest = legacyWorkflowContract
      ? {
          workspaceId: rpcRequest.workspaceId,
          eventId: rpcRequest.eventId,
          processingOwnerId: rpcRequest.workflowInstanceId,
          attempt: rpcRequest.attempt,
          orchestrator: "workflow",
        }
      : WorkspaceConnectorEventClaimRequestSchema.parse(rpcRequest);
    this.assertWorkspace(request.workspaceId);
    const result = WorkspaceConnectorEventClaimResultSchema.parse(
      this.state.storage.transactionSync(() => {
        const row = this.state.storage.sql.exec<WorkspaceConnectorEventRow>(
          `SELECT * FROM workspace_connector_events WHERE event_id = ?`,
          request.eventId,
        ).toArray()[0];
        if (!row) throw new Error("connector_event_not_found");
        if (row.processing_status === "processed") return { outcome: "processed" as const };
        const now = Date.now();
        // A pre-cutover Workflow may replay its claim step after WorkspaceDO
        // committed the claim but before Workflows persisted the step result.
        // Reissuing that exact Workflow lease is idempotent. Queue owners are
        // only correlation IDs, so Queue replays must never use this exception.
        const sameLegacyWorkflowLease = request.orchestrator === "workflow"
          && row.processing_status === "processing"
          && (row.processing_orchestrator ?? "workflow") === "workflow"
          && row.workflow_instance_id === request.processingOwnerId;
        if (row.processing_status === "processing" && !sameLegacyWorkflowLease) {
          // A pre-v12 active claim has no discriminator because only Workflows
          // could create it. Workflow step timeouts apply per retry attempt, so
          // no finite Queue lease can safely prove that handler has stopped.
          // Its own terminal path either completes or enqueues a failed redrive.
          if ((row.processing_orchestrator ?? "workflow") === "workflow") {
            return {
              outcome: "busy" as const,
              reason: "legacy_workflow_active" as const,
              retryAt: null,
            };
          }
          const claimedAt = typeof row.claimed_at === "number" ? row.claimed_at : now;
          const retryAt = claimedAt + CONNECTOR_EVENT_PROCESSING_LEASE_MS;
          if (retryAt > now) {
            return {
              outcome: "busy" as const,
              reason: "active_lease_not_expired" as const,
              retryAt,
            };
          }
        }
        if (
          (row.processing_status === "processing" || row.processing_status === "failed")
          && request.attempt < row.processing_attempt
        ) {
          return {
            outcome: "busy" as const,
            reason: "failed_attempt_not_advanced" as const,
            retryAt: null,
          };
        }
        // `workflow_instance_id` is the compatibility-era physical column. A
        // Workflow's instance ID remains its lease; Queue claims receive a new
        // authority-generated UUID on every acquisition. Settlement fences on
        // this value, so an expired handler cannot settle its successor's work.
        const processingLeaseId = request.orchestrator === "workflow"
          ? request.processingOwnerId
          : uuidV7(now);
        const processingLeaseExpiresAt = request.orchestrator === "workflow"
          ? null
          : now + CONNECTOR_EVENT_PROCESSING_LEASE_MS;
        this.state.storage.sql.exec(
          `UPDATE workspace_connector_events
              SET processing_status = 'processing', workflow_instance_id = ?,
                  processing_orchestrator = ?, processing_attempt = ?, claimed_at = ?,
                  processing_error = NULL, updated_at = ?
            WHERE event_id = ?`,
          processingLeaseId,
          request.orchestrator,
          request.attempt,
          now,
          now,
          request.eventId,
        );
        return {
          outcome: "claimed" as const,
          event: connectorEventFromRow(this.state.storage.sql, row, request.workspaceId, this.env.AVALON_REGION),
          processingLeaseId,
          processingLeaseExpiresAt,
        };
      }),
    );
    logInfo(this.env, "connector_event_authority_claimed", {
      workspace_id: request.workspaceId,
      connector_event_id: request.eventId,
      processing_owner_id: request.processingOwnerId,
      processing_attempt: request.attempt,
      processing_orchestrator: request.orchestrator,
      processing_rpc_contract: legacyWorkflowContract ? "legacy_workflow" : "current",
      processing_lease_id: result.outcome === "claimed" ? result.processingLeaseId : null,
      processing_lease_expires_at: result.outcome === "claimed"
        ? result.processingLeaseExpiresAt
        : result.outcome === "busy"
          ? result.retryAt
          : null,
      outcome: result.outcome,
      reason: result.outcome === "busy" ? result.reason : null,
    });
    if (!legacyWorkflowContract) return result;
    return LegacyWorkspaceConnectorEventClaimResultSchema.parse(
      result.outcome === "claimed"
        ? { outcome: "claimed", event: result.event }
        : { outcome: result.outcome },
    );
  }

  async settleConnectorEvent(input: WorkspaceConnectorEventSettleRpcRequest): Promise<void> {
    await this.initialized;
    const rpcRequest = parseRpcInput(WorkspaceConnectorEventSettleRpcRequestSchema, input, "settle_connector_event");
    const legacyWorkflowContract = "workflowInstanceId" in rpcRequest;
    const request: WorkspaceConnectorEventSettleRequest = legacyWorkflowContract
      ? {
          workspaceId: rpcRequest.workspaceId,
          eventId: rpcRequest.eventId,
          processingOwnerId: rpcRequest.workflowInstanceId,
          outcome: rpcRequest.outcome,
          error: rpcRequest.error,
        }
      : rpcRequest;
    this.assertWorkspace(request.workspaceId);
    // A persisted pre-cutover Workflow claim has no separate lease in its step
    // result; its instance ID is exactly the value stored in the physical lease
    // column, so this fallback is both narrow and replay-compatible.
    const processingLeaseId = request.processingLeaseId ?? request.processingOwnerId;
    const now = Date.now();
    const settledRow = this.state.storage.sql.exec<{ received_at: number }>(
      `UPDATE workspace_connector_events
          SET processing_status = ?, processed_at = CASE WHEN ? = 'processed' THEN ? ELSE NULL END,
              processing_error = ?, updated_at = ?
        WHERE event_id = ? AND workflow_instance_id = ? AND processing_status = 'processing'
        RETURNING received_at`,
      request.outcome,
      request.outcome,
      now,
      request.error,
      now,
      request.eventId,
      processingLeaseId,
    ).toArray()[0];
    if (settledRow !== undefined) {
      // A processed row is now due for `connector_event_reap`. Nothing else
      // may arm the alarm in a quiet Organization, so bring it forward here.
      if (request.outcome === "processed") {
        await this.ensureAlarmNoLaterThan(settledRow.received_at + CONNECTOR_EVENT_BODY_RETENTION_MS);
      }
      logInfo(this.env, "connector_event_authority_terminal", {
        workspace_id: request.workspaceId,
        connector_event_id: request.eventId,
        processing_owner_id: request.processingOwnerId,
        processing_lease_id: processingLeaseId,
        processing_rpc_contract: legacyWorkflowContract ? "legacy_workflow" : "current",
        outcome: request.outcome,
        reason: "settlement_committed",
        // `reason` says the write landed. What the settler was told went
        // wrong is `error`, persisted above and written for a person; the
        // code the settler derived from it is what the row indexes.
        ...(request.outcome === "failed" && "errorCode" in request && request.errorCode
          ? { error_code: request.errorCode }
          : {}),
      });
      return;
    }
    const settled = this.state.storage.sql.exec<{
      processing_status: WorkspaceConnectorEventRow["processing_status"];
      workflow_instance_id: string | null;
      received_at: number;
    }>(
      `SELECT processing_status, workflow_instance_id, received_at
         FROM workspace_connector_events WHERE event_id = ?`,
      request.eventId,
    ).toArray()[0];
    if (
      settled?.workflow_instance_id === processingLeaseId
      && settled.processing_status === request.outcome
    ) {
      // The first settle may have committed its row and died before arming.
      if (request.outcome === "processed") {
        await this.ensureAlarmNoLaterThan(settled.received_at + CONNECTOR_EVENT_BODY_RETENTION_MS);
      }
      logInfo(this.env, "connector_event_authority_terminal", {
        workspace_id: request.workspaceId,
        connector_event_id: request.eventId,
        processing_owner_id: request.processingOwnerId,
        processing_lease_id: processingLeaseId,
        processing_rpc_contract: legacyWorkflowContract ? "legacy_workflow" : "current",
        outcome: request.outcome,
        reason: "settlement_replayed",
      });
      return;
    }
    logWarn(this.env, "connector_event_authority_settlement_failed", {
      workspace_id: request.workspaceId,
      connector_event_id: request.eventId,
      processing_owner_id: request.processingOwnerId,
      processing_lease_id: processingLeaseId,
      processing_rpc_contract: legacyWorkflowContract ? "legacy_workflow" : "current",
      requested_outcome: request.outcome,
      authoritative_outcome: settled?.processing_status ?? "missing",
      authoritative_processing_owner_id: settled?.workflow_instance_id ?? null,
      reason: "settlement_fenced",
    });
    throw new Error("connector_event_settlement_fenced");
  }

  /**
   * Freeze upload drafts for one pending work-stream input.
   *
   * The returned descriptors and the reservation commit are one WorkspaceDO
   * transaction. Product therefore never prepares bytes from a row that a
   * concurrent explicit delete or TTL pass can remove after admission.
   */
  async reserveDraftAttachments(
    input: WorkspaceReserveDraftAttachmentsRequest,
  ): Promise<WorkspaceReserveDraftAttachmentsResult> {
    await this.initialized;
    const request = WorkspaceReserveDraftAttachmentsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = this.state.storage.transactionSync(() => {
      const existing = this.state.storage.sql.exec<{
        workspace_id: string;
        workstream_id: string;
        input_id: string;
        resource_id: string;
        user_id: string;
      }>(
        `SELECT workspace_id, workstream_id, input_id, resource_id, user_id
           FROM pending_attachment_reservations
          WHERE input_id = ? ORDER BY resource_id`,
        request.inputId,
      ).toArray();
      const requestedIds = [...new Set(request.resourceIds)].sort();
      if (requestedIds.length !== request.resourceIds.length) {
        return WorkspaceReserveDraftAttachmentsResultSchema.parse({ outcome: "unavailable" });
      }
      if (existing.length > 0) {
        const existingIds = existing.map((row) => row.resource_id).sort();
        const identityMatches = existing.every((row) => (
          row.workspace_id === request.workspaceId
          && row.workstream_id === request.workstreamId
          && row.user_id === request.userId
        ));
        if (!identityMatches || JSON.stringify(existingIds) !== JSON.stringify(requestedIds)) {
          // This is an expected idempotency refusal, not an object failure. A
          // thrown Durable Object RPC error can break the input gate after the
          // caller has already handled the rejection, while the typed
          // unavailable outcome preserves the same fail-closed behavior.
          return WorkspaceReserveDraftAttachmentsResultSchema.parse({ outcome: "unavailable" });
        }
      }
      if (request.resourceIds.length === 0) {
        return WorkspaceReserveDraftAttachmentsResultSchema.parse({
          outcome: existing.length > 0 ? "replayed" : "reserved",
          resources: [],
        });
      }
      const rows = this.state.storage.sql.exec<{
        id: string;
        connection_id: string | null;
        resource_type: string;
        provider: string;
        provider_resource_id: string | null;
        title: string;
        mime_type: string | null;
        content_ref: string | null;
        content_sha256: string | null;
        canonical_url: string | null;
        metadata_json: string;
        model_content_ref: string | null;
        model_mime_type: string | null;
        model_content_sha256: string | null;
        model_metadata_json: string | null;
        model_content_status: "pending" | "processing" | "ready" | "failed" | "unsupported" | null;
        model_content_extractor_version: string | null;
        model_content_error_code: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, connection_id, resource_type, provider, provider_resource_id, title,
                mime_type, content_ref, content_sha256, canonical_url, metadata_json,
                model_content_ref, model_mime_type, model_content_sha256,
                model_metadata_json, model_content_status, model_content_extractor_version,
                model_content_error_code, created_at, updated_at
           FROM resources
          WHERE workspace_id = ? AND uploaded_by_user_id = ?
            AND attachment_status = 'draft'
            AND id IN (SELECT value FROM json_each(?))`,
        request.workspaceId,
        request.userId,
        JSON.stringify(request.resourceIds),
      ).toArray();
      if (rows.length !== request.resourceIds.length) {
        return WorkspaceReserveDraftAttachmentsResultSchema.parse({ outcome: "unavailable" });
      }
      if (existing.length === 0) {
        const now = Date.now();
        for (const resourceId of request.resourceIds) {
          this.state.storage.sql.exec(
            `INSERT INTO pending_attachment_reservations
               (workspace_id, workstream_id, input_id, resource_id, user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            request.workspaceId,
            request.workstreamId,
            request.inputId,
            resourceId,
            request.userId,
            now,
          );
        }
      }
      const byId = new Map(rows.map((row) => [row.id, row]));
      return WorkspaceReserveDraftAttachmentsResultSchema.parse({
        outcome: existing.length > 0 ? "replayed" : "reserved",
        resources: request.resourceIds.map((resourceId) => {
          const row = byId.get(resourceId)!;
          return {
            id: row.id,
            connectionId: row.connection_id,
            resourceType: row.resource_type,
            provider: row.provider,
            providerResourceId: row.provider_resource_id,
            title: row.title,
            mimeType: row.mime_type,
            contentRef: row.content_ref,
            contentSha256: row.content_sha256,
            canonicalUrl: row.canonical_url,
            metadataJson: row.metadata_json,
            modelContentRef: row.model_content_ref,
            modelMimeType: row.model_mime_type,
            modelContentSha256: row.model_content_sha256,
            modelMetadataJson: row.model_metadata_json,
            modelContentStatus: row.model_content_status,
            modelContentExtractorVersion: row.model_content_extractor_version,
            modelContentErrorCode: row.model_content_error_code,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          };
        }),
      });
    });
    if (request.resourceIds.length > 0) {
      await this.refreshScheduleKinds(request.workspaceId, ["maintenance"]);
    }
    return result;
  }

  /**
   * Publish accepted upload reservations independently of the parent directory.
   * The Queue consumer calls this after parent admission; child resource state
   * must reach this owner even when the child's private directory does not.
   */
  async publishConversationAttachments(input: ConversationEffectEnvelope): Promise<void> {
    await this.initialized;
    const envelope = ConversationEffectEnvelopeSchema.parse(input);
    this.assertWorkspace(envelope.workspaceId);
    if (envelope.region !== this.env.AVALON_REGION) throw new Error("attachment_publication_region_mismatch");
    if (envelope.effect.kind !== "directory_common") return;
    const effect = envelope.effect;
    const linked = new Set((effect.resourceLinks ?? []).map((link) => link.resourceId));
    this.state.storage.transactionSync(() => {
      for (const release of effect.attachmentReservationReleases ?? []) {
        if (!linked.has(release.resourceId)) throw new Error("attachment_reservation_release_missing_resource_link");
        // A committed message owns this exact reservation. Replays after its
        // release cannot publish a different draft or consume another hold.
        this.state.storage.sql.exec(`UPDATE resources SET attachment_status = 'attached', updated_at = ?
          WHERE workspace_id = ? AND id = ? AND provider = 'avalon_upload' AND attachment_status = 'draft'
            AND EXISTS (SELECT 1 FROM pending_attachment_reservations
              WHERE workspace_id = ? AND workstream_id = ? AND input_id = ? AND resource_id = ?)`,
        new Date().toISOString(),envelope.workspaceId,release.resourceId,
        envelope.workspaceId,envelope.parentId,release.inputId,release.resourceId);
        this.state.storage.sql.exec(`DELETE FROM pending_attachment_reservations
          WHERE workspace_id = ? AND workstream_id = ? AND input_id = ? AND resource_id = ?`,
        envelope.workspaceId,envelope.parentId,release.inputId,release.resourceId);
      }
    });
    await this.refreshScheduleKinds(envelope.workspaceId,["maintenance"]);
  }

  /** Idempotently release one failed or discarded Product preparation. */
  async releaseDraftAttachments(
    input: WorkspaceReleaseDraftAttachmentsRequest,
  ): Promise<WorkspaceReleaseDraftAttachmentsResult> {
    await this.initialized;
    const request = WorkspaceReleaseDraftAttachmentsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const released = this.state.storage.sql.exec<{ resource_id: string }>(
      `DELETE FROM pending_attachment_reservations
        WHERE workspace_id = ? AND workstream_id = ? AND input_id = ?
        RETURNING resource_id`,
      request.workspaceId,
      request.workstreamId,
      request.inputId,
    ).toArray().length;
    // Always reconcile on replay: the preceding attempt may have committed the
    // delete and then lost the response while refreshing the single alarm.
    await this.refreshScheduleKinds(request.workspaceId, ["maintenance"]);
    return WorkspaceReleaseDraftAttachmentsResultSchema.parse({ released });
  }

  // ---------------------------------------------------------------------------
  // Workspace membership, as this object last heard it.
  // ---------------------------------------------------------------------------

  /** What the member table says about each viewer a batch names; absent means never heard of. */
  private memberStatuses(envelopes: readonly ParentEffectEnvelope[]): Map<string, boolean> {
    const userIds = [...new Set(envelopes.flatMap((envelope) => (
      envelope.effect.kind === "directory_user" ? [envelope.effect.userId] : []
    )))];
    if (userIds.length === 0) return new Map();
    return new Map(this.state.storage.sql.exec<{ user_id: string; active: number }>(
      `SELECT user_id, active FROM workspace_member_status WHERE user_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(userIds),
    ).toArray().map((row) => [row.user_id, row.active === 1]));
  }

  /**
   * A person's workspace relationship, answered from this object's table.
   *
   * The relationship change events keep the table current (the product
   * accepts that an answer may trail D1 by the time one takes to arrive; the
   * team set the tolerance at five minutes and chose to trust the events
   * rather than re-read on a timer). D1 is read once, for someone the table
   * has never heard of: a member from before the table existed.
   */
  private async readRelationship(workspaceId: string, userId: string): Promise<WorkspaceRelationship | null> {
    const known = this.knownRelationship(userId);
    if (known !== undefined) return known;
    const relationship = await readWorkspaceRelationship(this.env.DB, workspaceId, userId);
    if (relationship) {
      this.noteRelationship(relationship);
    } else {
      // Somebody with no relationship. A row that arrived during the read came
      // from an event or another read, and either is at least as new as this.
      this.state.storage.sql.exec(
        `INSERT INTO workspace_member_status (user_id, relationship_json, removed_incarnation, active, sequence, updated_at)
         VALUES (?, NULL, NULL, 0, 0, ?) ON CONFLICT (user_id) DO NOTHING`,
        userId, Date.now(),
      );
    }
    await this.armNextAlarm();
    return relationship;
  }

  /** `activeSpaceMember` from the table alone, for a synchronous commit; unknown reads as no. */
  private knownActiveMember(userId: string): boolean {
    const known = this.knownRelationship(userId);
    return known?.status === "active" && known.accessClass === "member";
  }

  /** The table's answer, with no D1 read; `undefined` for somebody it has never heard of. */
  private knownRelationship(userId: string): WorkspaceRelationship | null | undefined {
    const row = this.state.storage.sql.exec<{ relationship_json: string | null }>(
      `SELECT relationship_json FROM workspace_member_status WHERE user_id = ?`, userId,
    ).toArray()[0];
    if (!row) return undefined;
    return row.relationship_json === null ? null : WorkspaceRelationshipSchema.parse(JSON.parse(row.relationship_json));
  }

  /**
   * A relationship this request just read from or wrote to D1. It replaces
   * the stored row only when it is provably newer: the stored relationship
   * was removed (or never existed) and this is a different incarnation, as
   * for a guest removed and invited again, or it is the same incarnation at a
   * higher revision. Anything else is left alone: an event may have landed
   * while the request waited on D1, and it is at least as new as the read. A
   * removed incarnation never comes back, and a live row of another
   * incarnation cannot be ordered against this one. The sequence is kept, so
   * every event after it still applies.
   */
  private noteRelationship(relationship: WorkspaceRelationship): void {
    this.state.storage.sql.exec(
      `INSERT INTO workspace_member_status (user_id, relationship_json, removed_incarnation, active, sequence, updated_at)
       VALUES (?, ?, NULL, ?, 0, ?)
       ON CONFLICT (user_id) DO UPDATE SET relationship_json = excluded.relationship_json,
         removed_incarnation = NULL, active = excluded.active, updated_at = excluded.updated_at
       WHERE (workspace_member_status.relationship_json IS NULL
               AND workspace_member_status.removed_incarnation IS NOT ?)
          OR (json_extract(workspace_member_status.relationship_json, '$.incarnation') = ?
               AND json_extract(workspace_member_status.relationship_json, '$.revision') < ?)`,
      relationship.userId,
      JSON.stringify(relationship),
      relationship.status === "active" ? 1 : 0,
      Date.now(),
      relationship.incarnation,
      relationship.incarnation,
      relationship.revision,
    );
  }

  /** The viewers a directory batch names that the member table has never heard of. */
  private unknownMembers(
    envelopes: readonly ParentEffectEnvelope[],
    known: ReadonlyMap<string, boolean> = this.memberStatuses(envelopes),
  ): string[] {
    return [...new Set(envelopes.flatMap((envelope) => (
      envelope.effect.kind === "directory_user" && !known.has(envelope.effect.userId) ? [envelope.effect.userId] : []
    )))];
  }

  /** Learn people the member table has never heard of: one D1 read each, recorded. */
  private async learnMembers(userIds: readonly string[]): Promise<void> {
    const workspaceId = this.workspaceId();
    if (!workspaceId || userIds.length === 0) return;
    const known = new Set(this.state.storage.sql.exec<{ user_id: string }>(
      `SELECT user_id FROM workspace_member_status WHERE user_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(userIds),
    ).toArray().map((row) => row.user_id));
    await Promise.all([...new Set(userIds)].filter((userId) => !known.has(userId))
      .map((userId) => this.readRelationship(workspaceId, userId)));
  }

  /**
   * A workspace relationship change event, applied in D1's order. Someone who
   * stops being an active member leaves every viewer directory in the same
   * transaction, so they drop out of other people's participant lists at once
   * rather than when their next projection arrives.
   */
  async applyMemberStatus(input: {
    workspaceId: string;
    sequence: number;
    removed: boolean;
    relationship: WorkspaceRelationship;
  }): Promise<{ applied: boolean }> {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema,
      sequence: z.number().int().positive(),
      removed: z.boolean(),
      relationship: WorkspaceRelationshipSchema,
    }).parse(input);
    // An object that has not learned its own identity yet still records the
    // relationship; refusing would block the revocation that follows it.
    if (this.workspaceId()) this.assertWorkspace(request.workspaceId);
    const userId = request.relationship.userId;
    const active = !request.removed && request.relationship.status === "active";
    const applied = this.state.storage.transactionSync(() => {
      const current = this.state.storage.sql.exec<{ sequence: number; incarnation: string | null; revision: number | null }>(
        `SELECT sequence, json_extract(relationship_json, '$.incarnation') AS incarnation,
                json_extract(relationship_json, '$.revision') AS revision
           FROM workspace_member_status WHERE user_id = ?`, userId,
      ).toArray()[0];
      if (current && current.sequence >= request.sequence) return false;
      if (!request.removed && current?.incarnation === request.relationship.incarnation
        && (current.revision ?? 0) > request.relationship.revision) {
        // A request already recorded a later revision it read from D1; this
        // event is an older step on the way there. Take its place in the order
        // without moving the answer backwards.
        this.state.storage.sql.exec(
          `UPDATE workspace_member_status SET sequence = ? WHERE user_id = ?`, request.sequence, userId,
        );
        return true;
      }
      this.state.storage.sql.exec(
        `INSERT INTO workspace_member_status (user_id, relationship_json, removed_incarnation, active, sequence, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET relationship_json = excluded.relationship_json,
           removed_incarnation = excluded.removed_incarnation, active = excluded.active,
           sequence = excluded.sequence, updated_at = excluded.updated_at`,
        userId, request.removed ? null : JSON.stringify(request.relationship),
        request.removed ? request.relationship.incarnation : null, active ? 1 : 0,
        request.sequence, Date.now(),
      );
      this.queueSidekickSourcesForUsers([userId]);
      return true;
    });
    await this.armNextAlarm();
    return { applied };
  }

  async readNotificationIntentForDelivery(input: WorkspaceNotificationIntentRequest): Promise<WorkspaceNotificationIntentDelivery | null> {
    await this.initialized;
    const request = WorkspaceNotificationIntentRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return readStoredPushIntent(this.state.storage, request);
  }

  /** Claim one notification intent without exposing SQL or physical write counters. */
  async claimWorkstreamNotificationIntent(
    input: WorkspaceNotificationIntentRequest,
  ): Promise<WorkspaceNotificationIntentClaimResult> {
    await this.initialized;
    const request = WorkspaceNotificationIntentRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = WorkspaceNotificationIntentClaimResultSchema.parse(
      claimStoredWorkspaceNotificationIntent(
        this.state.storage,
        request,
        uuidV7(),
        Date.now(),
      ),
    );
    logInfo(this.env, "workstream_notification_intent_claim", {
      workspace_id: request.workspaceId,
      notification_intent_id: request.intentId,
      workstream_id: result.outcome === "missing" ? null : result.intent.workstreamId,
      recipient_user_id: result.outcome === "missing" ? null : result.intent.recipientUserId,
      kind: result.outcome === "missing" ? null : result.intent.notificationKind,
      state: result.outcome === "missing" ? null : result.intent.state,
      lease_id: result.outcome === "claimed" ? result.leaseId : null,
      outcome: result.outcome,
    });
    // A terminal replay can mean the earlier settle committed and its
    // post-commit schedule refresh failed. Reconcile here so that failure
    // cannot strand the terminal receipt past its retention window.
    if (result.outcome === "terminal") await this.refreshScheduleKinds(request.workspaceId, ["maintenance"]);
    return result;
  }

  /** Apply one lease-fenced notification lifecycle transition. */
  async transitionWorkstreamNotificationIntent(
    input: WorkspaceNotificationIntentTransitionRequest,
  ): Promise<WorkspaceNotificationIntentTransitionResult> {
    await this.initialized;
    const request = WorkspaceNotificationIntentTransitionRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = WorkspaceNotificationIntentTransitionResultSchema.parse(
      transitionStoredWorkspaceNotificationIntent(this.state.storage, request, Date.now()),
    );
    logInfo(this.env, "workstream_notification_intent_transition", {
      workspace_id: request.workspaceId,
      notification_intent_id: request.intentId,
      lease_id: request.leaseId,
      transition: request.transition,
      requested_state: request.transition === "settle" ? request.state : null,
      error_code: request.transition === "settle" ? null : request.errorCode,
      current_state: result.outcome === "lease_lost" ? result.state : null,
      outcome: result.outcome,
    });
    if (
      request.transition === "settle"
      && (result.outcome === "applied"
        || (result.outcome === "lease_lost"
          && (result.state === "delivered" || result.state === "skipped")))
    ) {
      await this.refreshScheduleKinds(request.workspaceId, ["maintenance"]);
    }
    return result;
  }

  /** Derive the retention alarm target from terminal notification receipts. */
  async notificationIntentMaintenanceTarget(
    input: WorkspaceNotificationIntentMaintenanceRequest,
  ): Promise<WorkspaceNotificationIntentMaintenanceTarget> {
    await this.initialized;
    const request = WorkspaceNotificationIntentMaintenanceRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return WorkspaceNotificationIntentMaintenanceTargetSchema.parse(
      storedWorkspaceNotificationIntentMaintenanceTarget(this.state.storage, request.workspaceId),
    );
  }

  /** Reap terminal notification receipts and return exact deleted identities. */
  async reapSettledWorkstreamNotificationIntents(
    input: WorkspaceNotificationIntentReapRequest,
  ): Promise<WorkspaceNotificationIntentReapResult> {
    await this.initialized;
    const request = WorkspaceNotificationIntentReapRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = WorkspaceNotificationIntentReapResultSchema.parse(
      reapStoredWorkspaceNotificationIntents(this.state.storage, request, Date.now()),
    );
    logInfo(this.env, "workstream_notification_intent_reap", {
      workspace_id: request.workspaceId,
      reaped_intent_ids: result.reapedIntentIds,
      reaped_count: result.reapedIntentIds.length,
      outcome: result.reapedIntentIds.length > 0 ? "deleted" : "empty",
    });
    return result;
  }

  async applyScopeGrantDirectory(input: unknown): Promise<{ applied: boolean }> {
    await this.initialized;
    const envelope = ParentEffectEnvelopeSchema.parse(input);
    this.assertWorkspace(envelope.workspaceId);
    if (envelope.region !== this.env.AVALON_REGION) throw new Error("scope_grant_directory_region_mismatch");
    return { applied: applyScopeGrantDirectory(this.state.storage, envelope) };
  }

  async listScopeGrantCandidates(input: unknown): Promise<string[]> {
    await this.initialized;
    const request = ScopeGrantCandidatesRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return this.conversationCandidates(request.userId, request.membershipIncarnation);
  }

  /**
   * The Channels where this person may be able to read some conversation
   * without reaching the Channel through the member directory: an explicit
   * scope grant, or membership of one of its breakouts. Discovery only; every
   * Channel named here decides for itself which conversations it releases.
   */
  private conversationCandidates(userId: string, membershipIncarnation: string): string[] {
    return [...new Set(scopeGrantCandidates(this.state.storage, userId, membershipIncarnation))].sort();
  }

  /**
   * Member attention for the account menu's other Organizations and the push
   * badge: this person's unseen Activity, by the page's own filter and seen
   * rule (`activityCounts`), so the number is the one their Activity rail
   * shows; `waitingForYou` is the unseen runs waiting on them. The reason
   * ranks a waiting run over an unseen mention over anything else unseen.
   */
  async attention(input: WorkspaceAttentionRequest): Promise<WorkspaceAttentionResult> {
    await this.initialized;
    const request = WorkspaceAttentionRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const member = request.accessClass === "member";
    const counts = activityCounts(this.state.storage.sql, { userId: request.userId, workspaceId: request.workspaceId, member },
      SIDEBAR_SIDEKICK_LISTED_SQL,
      (sidekickId) => writerSidekickAdmits(this.state.storage.sql, sidekickId, { userId: request.userId, actorRole: member ? "member" : null }));
    return WorkspaceAttentionSchema.parse({
      waitingForYou: counts.unseenNeedsInput,
      waitingReason: counts.unseenNeedsInput > 0 ? "needs_input" : counts.unseenMentions > 0 ? "mentioned" : counts.unseen > 0 ? "unseen" : null,
      hasUnreadActivity: counts.unseen > 0,
      readerAttentionCount: counts.unseen,
    });
  }

  /**
   * The title to show as a generated work stream's origin label.
   *
   * The Channel's main conversation renders the summary and does not hold the automation's
   * directory row. It used to read it as SQL through the workspace runtime
   * facade, which routes by table name and sends an unrecognised one to the
   * regional database — which is how this read came to answer
   * `no such table: automation_directory` on every attempt to open an
   * automation's run work stream.
   *
   * A deleted automation answers `null` rather than its last title: the work
   * stream outlives the automation that made it, and the label should go quiet
   * rather than name something the workspace no longer has.
   */
  /**
   * Admit one realtime dictation socket: sweep, spend the ticket, take a slot.
   *
   * The service used to send these as separate statements through the
   * workspace runtime facade — three round trips, and three critical sections
   * rather than one. Here it is a single decision, and the concurrency caps
   * live beside the insert that enforces them rather than travelling from a
   * caller that could pass a larger number.
   *
   * A refusal comes back as an outcome rather than a throw: a replayed ticket
   * and a workspace at its cap are ordinary answers, and the sentence the
   * person reads is the service's to choose.
   */
  /**
   * Re-derive the alarm after a typed method moved an outbox due time.
   *
   * `executeRuntimeSql` does this for any facade statement that writes an
   * alarm-source table; a typed method that writes `note_privacy_change_outbox`
   * or `note_resource_deletion_outbox` owes the alarm the same refresh, or the
   * pass those rows are due for never wakes.
   */
  private refreshScheduleAfterWrite(workspaceId: string): void {
    this.state.waitUntil(this.refreshScheduleKinds(workspaceId, ["maintenance"]).catch((error: unknown) => {
      // Swallowed silently, a failed refresh here leaves a schedule dark until
      // something else reconciles; this line is how anyone finds out the
      // alarm's own end-of-drain backstop was needed.
      logWarn(this.env, "workspace_schedule_auto_refresh_failed", {
        workspace_id: workspaceId,
        code: error instanceof Error ? error.message : "unknown_error",
      });
    }));
  }

  private isRetiredMeetingResource(resource: z.infer<typeof AuthorizationResourceSchema>): boolean {
    return resource.kind === 'resource' && this.state.storage.sql.exec(
      'SELECT 1 FROM retired_meeting_resources WHERE resource_id = ?', resource.resourceId).toArray().length > 0;
  }

  async createConnectorInstallation(input: InstallationCreate) {
    await this.initialized; const request = InstallationCreateSchema.parse(input);
    this.assertWorkspace(request.installation.workspaceId);
    return createInstallation(this.state.storage, request);
  }
  async connectorInstallation(input: { workspaceId: string; connectionId: string }) {
    await this.initialized; const request = InstallationReadSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return readInstallation(this.state.storage, request.connectionId);
  }
  /** One hop for the connections list, which asks about every disabled row at once. */
  async connectorInstallations(input: InstallationBatchRead) {
    await this.initialized; const request = parseRpcInput(InstallationBatchReadSchema, input, "connector_installations_read");
    this.assertWorkspace(request.workspaceId);
    return readInstallations(this.state.storage, request.connectionIds);
  }
  async claimConnectorInstallationStep(input: InstallationClaim) {
    await this.initialized; const request = InstallationClaimSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return claimInstallation(this.state.storage, request);
  }
  async settleConnectorInstallationStep(input: InstallationSettle) {
    await this.initialized; const request = InstallationSettleSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return settleInstallation(this.state.storage, request);
  }
  async replaceConnectorInstallationCredentials(input: InstallationCredentialReplace) {
    await this.initialized;
    const request = InstallationCredentialReplaceSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return replaceInstallationCredentials(this.state.storage, request);
  }
  async prepareConnectorInstallationMaintenance(input: InstallationMaintenance) {
    await this.initialized;
    const request = InstallationMaintenanceSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return prepareInstallationMaintenance(this.state.storage, request);
  }
  async cancelConnectorInstallationMaintenance(input: InstallationMaintenanceCancel) {
    await this.initialized;
    const request = InstallationMaintenanceCancelSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return cancelInstallationMaintenance(this.state.storage, request);
  }
  async prepareConnectorInstallationRotation(input: InstallationRotationPrepare) {
    await this.initialized;
    const request = InstallationRotationPrepareSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return prepareInstallationRotation(this.state.storage, request);
  }

  async receiveConnectorInstallationEvent(input: InstallationDelivery) {
    await this.initialized;
    const request = InstallationDeliverySchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return recordInstallationDelivery(this.state.storage, request);
  }

  async connectorInstallationCleanup(input: InstallationClaim) {
    await this.initialized; const request = InstallationClaimSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const installation = readInstallation(this.state.storage, request.connectionId);
    const registration = installation?.registrations.find((item) => item.stepId === request.stepId);
    if (!installation || installation.generation !== request.generation || registration?.action !== "remove"
      || registration.state !== "dispatched" || !registration.providerId || !registration.providerIdVerified) throw new Error("connector_cleanup_not_authorized");
    const row = this.state.storage.sql.exec<{ cleanup_ciphertext: string | null; cleanup_iv: string | null; cleanup_key_version: number | null; granted_scopes_json: string; config_json: string }>(
      `SELECT i.cleanup_ciphertext, i.cleanup_iv, i.cleanup_key_version, c.granted_scopes_json, c.config_json
       FROM connector_installations i JOIN connector_connections c ON c.id = i.connection_id
       WHERE i.connection_id = ? AND c.status = 'disabled'`, request.connectionId).toArray()[0];
    if (!row?.cleanup_ciphertext || !row.cleanup_iv) throw new Error("connector_cleanup_credential_unavailable");
    return { providerId: registration.providerId, encrypted_credentials: row.cleanup_ciphertext,
      credential_iv: row.cleanup_iv, credential_key_version: row.cleanup_key_version,
      grantedScopes: z.array(z.string()).parse(JSON.parse(row.granted_scopes_json)) };
  }

  async changeConnectorInstallation(input: InstallationChange) {
    await this.initialized; const request = InstallationChangeSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return changeInstallation(this.state.storage, request);
  }

  /** Record a started connector OAuth handoff, pending until settled. */
  async startConnectorOAuthAttempt(
    input: WorkspaceConnectorOAuthAttemptStartRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptStartRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    startWorkspaceConnectorOAuthAttempt(this.state.storage, request);
  }

  /** Delete a pending start whose regional state receipt failed to write. */
  async abandonConnectorOAuthAttempt(
    input: WorkspaceConnectorOAuthAttemptAbandonRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptAbandonRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    abandonWorkspaceConnectorOAuthAttempt(this.state.storage, request);
  }

  /** Revive an attempt for GitHub's install-then-authorize second leg. */
  async extendConnectorOAuthAttempt(
    input: WorkspaceConnectorOAuthAttemptExtendRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptExtendRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    extendWorkspaceConnectorOAuthAttempt(this.state.storage, request);
  }

  /**
   * One attempt, optionally settling a due expiry in the same transaction.
   *
   * Through the facade the expiry sweep and the read were two round trips;
   * asked here they are one critical section, and a member-scoped request
   * cannot expire or observe another member's attempt.
   */
  async connectorOAuthAttempt(
    input: WorkspaceConnectorOAuthAttemptReadRequest,
  ): Promise<WorkspaceConnectorOAuthAttemptReadResult> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptReadRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return readWorkspaceConnectorOAuthAttempt(this.state.storage, request);
  }

  /**
   * Settle an attempt on a returned witness, or report how it already ended.
   *
   * A replayed callback converges rather than erring; a genuinely different
   * settlement answers `conflict` as an outcome, keeping the service's 409 and
   * its sentence rather than losing both to a thrown RPC error.
   */
  async finishConnectorOAuthAttempt(
    input: WorkspaceConnectorOAuthAttemptFinishRequest,
  ): Promise<WorkspaceConnectorOAuthAttemptFinishResult> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptFinishRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return finishWorkspaceConnectorOAuthAttempt(this.state.storage, request);
  }

  /** Attach the client's telemetry operation to an attempt, first writer wins. */
  async bindConnectorOAuthAttemptTelemetry(
    input: WorkspaceConnectorOAuthAttemptTelemetryBindRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceConnectorOAuthAttemptTelemetryBindRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    bindWorkspaceConnectorOAuthAttemptTelemetry(this.state.storage, request);
  }

  /**
   * Claim one webhook delivery and sweep the connection's expired receipts.
   *
   * The duplicate branch is decided by the insert's returned witness rather
   * than by the facade's physical `rowsWritten` counter, and the sweep —
   * which the granola path never had, so its receipts grew without bound —
   * runs in the same transaction as the claim it makes room for.
   */
  async claimWebhookReceipt(
    input: WorkspaceWebhookReceiptClaimRequest,
  ): Promise<WorkspaceWebhookReceiptClaimResult> {
    await this.initialized;
    const request = WorkspaceWebhookReceiptClaimRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return claimWorkspaceWebhookReceipt(this.state.storage, request);
  }

  /** The Terminal network policy and its domains, creating the default if absent. */
  async terminalNetworkSettings(
    input: WorkspaceTerminalNetworkSettingsRequest,
  ): Promise<WorkspaceTerminalNetworkSettings> {
    await this.initialized;
    const request = WorkspaceTerminalNetworkSettingsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceTerminalNetworkSettings(this.state.storage, request);
  }

  /** The Terminal egress mode alone, for the agent path; writes nothing. */
  async terminalNetworkMode(
    input: { workspaceId: string },
  ): Promise<WorkspaceTerminalNetworkMode> {
    await this.initialized;
    const workspaceId = IdSchema.parse(input.workspaceId);
    this.assertWorkspace(workspaceId);
    return workspaceTerminalNetworkMode(this.state.storage, workspaceId);
  }

  /** Record a previewed policy change so confirming it can be checked against it. */
  async recordTerminalPolicyPreview(
    input: WorkspaceTerminalPolicyPreviewRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceTerminalPolicyPreviewRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    recordWorkspaceTerminalPolicyPreview(this.state.storage, request);
  }

  /**
   * Take the policy and its preview together, or take neither.
   *
   * The service used to claim them as two conditional updates over the runtime
   * facade, and carried a compensating restore for the window where the first
   * succeeded and the second did not. One transaction has no such window.
   */
  async claimTerminalPolicyApplication(
    input: WorkspaceTerminalPolicyClaimRequest,
  ): Promise<WorkspaceTerminalPolicyClaimResult> {
    await this.initialized;
    const request = WorkspaceTerminalPolicyClaimRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return claimWorkspaceTerminalPolicyApplication(this.state.storage, request);
  }

  /**
   * Release a claim with a reason, keeping the last verified policy.
   *
   * Answers `stale` when the named application is no longer the pending one,
   * rather than releasing whichever claim happens to hold the revision.
   */
  async failTerminalPolicyApplication(
    input: WorkspaceTerminalPolicyFailRequest,
  ): Promise<WorkspaceTerminalPolicySettlementResult> {
    await this.initialized;
    const request = WorkspaceTerminalPolicyFailRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return failWorkspaceTerminalPolicyApplication(this.state.storage, request);
  }

  /**
   * Publish the applied policy: domains, the new revision, and the ledger.
   *
   * Answers `stale` for a replayed commit, having written nothing.
   */
  async commitTerminalPolicyApplication(
    input: WorkspaceTerminalPolicyCommitRequest,
  ): Promise<WorkspaceTerminalPolicySettlementResult> {
    await this.initialized;
    const request = WorkspaceTerminalPolicyCommitRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return commitWorkspaceTerminalPolicyApplication(this.state.storage, request);
  }

  /**
   * Admit one realtime dictation socket: sweep, spend the ticket, take a slot.
   *
   * The service used to send these as separate statements through the
   * workspace runtime facade — three round trips, and three critical sections
   * rather than one. Here it is a single decision, and the concurrency caps
   * live beside the insert that enforces them rather than travelling from a
   * caller that could pass a larger number.
   *
   * A refusal comes back as an outcome rather than a throw: a replayed ticket
   * and a workspace at its cap are ordinary answers, and the sentence the
   * person reads is the service's to choose.
   */
  async admitTranscriptionSession(
    input: WorkspaceTranscriptionAdmitRequest,
  ): Promise<WorkspaceTranscriptionAdmitResult> {
    await this.initialized;
    const request = WorkspaceTranscriptionAdmitRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return admitWorkspaceTranscriptionSession(this.state.storage, request);
  }

  /** Give a dictation slot back when its socket closes. */
  async releaseTranscriptionSession(
    input: WorkspaceTranscriptionSessionRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceTranscriptionSessionRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    releaseWorkspaceTranscriptionSession(this.state.storage, request);
  }

  /** Extend a live dictation lease, and say so when there was nothing to extend. */
  async renewTranscriptionSession(
    input: WorkspaceTranscriptionRenewRequest,
  ): Promise<WorkspaceTranscriptionRenewResult> {
    await this.initialized;
    const request = WorkspaceTranscriptionRenewRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return renewWorkspaceTranscriptionSession(this.state.storage, request);
  }

  /** The named resources, in the columns the cross-authority readers consume. */
  async resourceDescriptors(
    input: WorkspaceResourceDescriptorsRequest,
  ): Promise<WorkspaceResourceDescriptorList> {
    await this.initialized;
    const request = WorkspaceResourceDescriptorsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceResourceDescriptors(this.state.storage, request);
  }

  /** Whether any resource — draft or attached — already holds this id. */
  async resourceExists(
    input: WorkspaceResourceExistsRequest,
  ): Promise<WorkspaceResourceExistsResult> {
    await this.initialized;
    const request = WorkspaceResourceExistsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceResourceExists(this.state.storage, request.workspaceId, request.resourceId);
  }

  /**
   * Commit an upload draft and adopt its staged object, or write neither.
   *
   * A duplicate draft id is an outcome rather than a primary-key throw: the
   * separate existence check the service ran first could lose a race to a
   * concurrent upload of the same id, and the loser surfaced as a 500.
   */
  async createUploadDraftResource(
    input: WorkspaceUploadDraftCreateRequest,
  ): Promise<WorkspaceUploadDraftCreateResult> {
    await this.initialized;
    const request = WorkspaceUploadDraftCreateRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return createWorkspaceUploadDraft(this.state.storage, request);
  }

  /** Store a site viewer's upload as a draft the artifact owns; see `createWorkspaceArtifactUpload`. */
  async createArtifactUpload(
    input: WorkspaceArtifactUploadCreateRequest,
  ): Promise<WorkspaceArtifactUploadCreateResult> {
    await this.initialized;
    const request = WorkspaceArtifactUploadCreateRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return createWorkspaceArtifactUpload(this.state.storage, request);
  }

  /** The site's hook kept an upload: commit its draft. */
  async keepArtifactUpload(
    input: WorkspaceArtifactUploadKeepRequest,
  ): Promise<WorkspaceArtifactUploadKeepResult> {
    await this.initialized;
    const request = WorkspaceArtifactUploadKeepRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return keepWorkspaceArtifactUpload(this.state.storage, request);
  }

  /** Delete an artifact's upload unless a conversation holds it. */
  async deleteArtifactUpload(
    input: WorkspaceArtifactUploadDeleteRequest,
  ): Promise<WorkspaceArtifactUploadDeleteResult> {
    await this.initialized;
    const request = WorkspaceArtifactUploadDeleteRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return deleteWorkspaceArtifactUpload(this.state.storage, request);
  }

  /** Where each of an artifact's uploads was sent, for its Uploaded files list. */
  async artifactUploadSends(input: { workspaceId: string; artifactId: string }) {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, artifactId: ArtifactIdSchema })
      .parse(input);
    this.assertWorkspace(request.workspaceId);
    return artifactUploadSends(this.state.storage.sql, request.artifactId);
  }

  /** Delete an unsent, unreserved draft the caller uploaded, or say it is gone. */
  async deleteUploadDraftResource(
    input: WorkspaceUploadDraftDeleteRequest,
  ): Promise<WorkspaceUploadDraftDeleteResult> {
    await this.initialized;
    const request = WorkspaceUploadDraftDeleteRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return deleteWorkspaceUploadDraft(this.state.storage, request);
  }

  /**
   * The canonical row for a connector resource, created if absent.
   *
   * One critical section instead of the read, insert-or-ignore and re-read
   * round trips the service used to make through the runtime facade.
   */
  async resolveConnectorResource(
    input: WorkspaceConnectorResourceResolveRequest,
  ): Promise<WorkspaceConnectorResourceResolveResult> {
    await this.initialized;
    const request = WorkspaceConnectorResourceResolveRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return resolveWorkspaceConnectorResource(this.state.storage, request);
  }

  /** The resource's version history, newest first — or one version of it. */
  async listResourceVersions(
    input: WorkspaceResourceVersionListRequest,
  ): Promise<WorkspaceResourceVersionList> {
    await this.initialized;
    const request = WorkspaceResourceVersionListRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return listWorkspaceResourceVersions(this.state.storage, request);
  }

  /**
   * Rename a resource as a person. Its pinners' open windows get their pin
   * list again, since a pinned artifact's row shows its title; the thread that
   * asked tells its own room.
   */
  async renameResource(input: WorkspaceResourceRenameRequest): Promise<WorkspaceResourceRenameResult> {
    await this.initialized;
    const request = WorkspaceResourceRenameRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = renameWorkspaceResource(this.state.storage, request);
    return result;
  }

  /** Record a re-fetch that produced the content the row already holds. */
  async refreshResourceHydration(
    input: WorkspaceResourceHydrationRefreshRequest,
  ): Promise<WorkspaceResourceHydrationResult> {
    await this.initialized;
    const request = WorkspaceResourceHydrationRefreshRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return refreshWorkspaceResourceHydration(this.state.storage, request);
  }

  /**
   * Swap in newly hydrated content, fenced on the content the caller read.
   *
   * `updated: false` means the fence refused the write — a concurrent
   * hydration moved the row — and the caller releases the object it staged.
   */
  async publishResourceHydration(
    input: WorkspaceResourceHydrationPublishRequest,
  ): Promise<WorkspaceResourceHydrationResult> {
    await this.initialized;
    const request = WorkspaceResourceHydrationPublishRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return publishWorkspaceResourceHydration(this.state.storage, request);
  }

  /** Enable — or re-enable, keeping the row's identity — one attachment watch. */
  async enableResourceWatch(input: WorkspaceResourceWatchEnableRequest): Promise<void> {
    await this.initialized;
    const request = WorkspaceResourceWatchEnableRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    enableWorkspaceResourceWatch(this.state.storage, request);
  }

  /** Pause a watch, keeping its cursor for a later re-enable. */
  async disableResourceWatch(input: WorkspaceResourceWatchDisableRequest): Promise<void> {
    await this.initialized;
    const request = WorkspaceResourceWatchDisableRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    disableWorkspaceResourceWatch(this.state.storage, request);
  }

  /** Outbox rows the object-deletion reaper should look at, one bounded batch. */
  async listReapableResourceObjects(
    input: WorkspaceReapableResourceObjectListRequest,
  ): Promise<WorkspaceReapableResourceObjectList> {
    await this.initialized;
    const request = WorkspaceReapableResourceObjectListRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return listWorkspaceReapableResourceObjects(this.state.storage, request.workspaceId);
  }

  /**
   * Decide what one outbox row wants from the reaper, in one critical section.
   *
   * The reference check and the retirement used to be two round trips guarded
   * by re-stating the check inside the delete; one transaction has no window
   * for a deletion to promote the row between them.
   */
  async claimResourceObjectRemoval(
    input: WorkspaceResourceObjectRefRequest,
  ): Promise<WorkspaceResourceObjectRemovalResult> {
    await this.initialized;
    const request = WorkspaceResourceObjectRefRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return claimWorkspaceResourceObjectRemoval(
      this.state.storage,
      request.workspaceId,
      request.objectRef,
    );
  }

  /** Retire one staging row after its bytes were deleted from R2. */
  async retireResourceObjectStaging(
    input: WorkspaceResourceObjectRefRequest,
  ): Promise<WorkspaceResourceObjectRetireResult> {
    await this.initialized;
    const request = WorkspaceResourceObjectRefRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return retireWorkspaceResourceObjectStaging(
      this.state.storage,
      request.workspaceId,
      request.objectRef,
    );
  }

  /** Count a failed R2 delete against its outbox row. */
  async recordResourceObjectCleanupFailure(
    input: WorkspaceResourceObjectFailureRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceResourceObjectFailureRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    recordWorkspaceResourceObjectCleanupFailure(this.state.storage, request);
  }

  /**
   * Remove expired, unattached, unreserved upload drafts — the staleness
   * check and the delete as one statement, so a draft attached between a read
   * and a write cannot be lost.
   */
  async reapExpiredDraftResources(
    input: WorkspaceExpiredDraftReapRequest,
  ): Promise<WorkspaceExpiredDraftReapResult> {
    await this.initialized;
    const request = WorkspaceExpiredDraftReapRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return reapWorkspaceExpiredDraftResources(this.state.storage, request.workspaceId);
  }

  /** Give the resource the candidate alias, or say exactly why not. */
  async claimResourceSlug(
    input: WorkspaceResourceSlugClaimRequest,
  ): Promise<WorkspaceResourceSlugClaimResult> {
    await this.initialized;
    const request = WorkspaceResourceSlugClaimRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return claimWorkspaceResourceSlug(this.state.storage, request);
  }

  /** Resources still waiting for an alias, oldest first, one bounded batch. */
  async listResourcesAwaitingSlug(
    input: WorkspaceResourceSlugBacklogRequest,
  ): Promise<WorkspaceResourceSlugBacklog> {
    await this.initialized;
    const request = WorkspaceResourceSlugBacklogRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return listWorkspaceResourcesAwaitingSlug(this.state.storage, request.workspaceId);
  }

  /** Register the resources a provider webhook mentioned for one connection. */
  async upsertDiscoveredResources(
    input: WorkspaceDiscoveredResourcesRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceDiscoveredResourcesRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    upsertWorkspaceDiscoveredResources(this.state.storage, request);
  }

  /**
   * Admit one Slack ingress job, or say what already stands under its id.
   *
   * A replay of the same delivery converges; Slack reusing an event identity
   * with different content is a conflict the caller refuses. The decision is
   * the row's own witness inside one transaction, never an affected-row count.
   */
  async enqueueSlackIngressJob(
    input: WorkspaceSlackIngressEnqueueRequest,
  ): Promise<WorkspaceSlackIngressEnqueueResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressEnqueueRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = enqueueWorkspaceSlackIngressJob(this.state.storage, request);
    if (result.outcome === "queued") this.refreshScheduleAfterSlackWrite(request.workspaceId);
    return result;
  }

  /**
   * Claim one ingress job for processing under a lease this object mints.
   *
   * A job at the attempt ceiling is unavailable; a `processing` job whose
   * lease has expired is reclaimed, because its worker died before recording
   * an outcome. The lease fences the completion and failure settlements.
   */
  async claimSlackIngressJob(
    input: WorkspaceSlackIngressClaimRequest,
  ): Promise<WorkspaceSlackIngressClaimResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressClaimRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = claimWorkspaceSlackIngressJob(this.state.storage, request);
    if (result.outcome === "claimed") this.refreshScheduleAfterSlackWrite(request.workspaceId);
    return result;
  }

  /** Settle a claimed ingress job as done, clearing its stored payload. */
  async completeSlackIngressJob(
    input: WorkspaceSlackIngressCompleteRequest,
  ): Promise<WorkspaceSlackIngressSettleResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressCompleteRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = completeWorkspaceSlackIngressJob(this.state.storage, request);
    if (result.outcome === "settled") this.refreshScheduleAfterSlackWrite(request.workspaceId);
    return result;
  }

  /**
   * Record a claimed job's failure and decide the exhaustion notice with it,
   * in one transaction, so concurrent exhaustions produce one first report.
   */
  async failSlackIngressJob(
    input: WorkspaceSlackIngressFailRequest,
  ): Promise<WorkspaceSlackIngressFailResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressFailRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = failWorkspaceSlackIngressJob(this.state.storage, request);
    if (result.outcome === "failed") this.refreshScheduleAfterSlackWrite(request.workspaceId);
    return result;
  }

  /** The ingress jobs whose payload survives and whose processing went quiet. */
  async recoverableSlackIngressJobs(
    input: WorkspaceSlackIngressRecoverableRequest,
  ): Promise<WorkspaceSlackIngressRecoverableResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressRecoverableRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return recoverableWorkspaceSlackIngressJobs(this.state.storage, request);
  }

  /**
   * One maintenance pass over the Slack ingress spine, returning the standing
   * exhausted report the pass leaves behind. The workspace alarm's
   * `slack_ingress` arm counts with the same predicates these reaps apply.
   */
  async sweepSlackIngress(
    input: WorkspaceSlackIngressSweepRequest,
  ): Promise<WorkspaceSlackIngressSweepResult> {
    await this.initialized;
    const request = WorkspaceSlackIngressSweepRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    // Deliberately no `refreshScheduleAfterSlackWrite`. This method has one
    // caller, `SlackAgentService.maintainIngress`, reached only as the
    // `slack_ingress` maintenance target — always inside this object's own
    // alarm drain, whose statements go through the local executor rather than
    // `executeRuntimeSql` and so never carried that auto-refresh. Adding it
    // here would start a `waitUntil` reconcile from a target list read
    // mid-drain and let it land after `schedule_reconcile` has written the
    // correct one, which is exactly what the comment on that end-of-drain
    // refresh exists to prevent. The drain reconciles; this pass does not.
    return sweepWorkspaceSlackIngress(this.state.storage, request);
  }

  /**
   * Whether a bare Slack thread reply belongs to Rally: an existing agent
   * session, or this member's live pending prompt awaiting `try again`.
   */
  async slackThreadRoutable(
    input: WorkspaceSlackThreadRoutableRequest,
  ): Promise<WorkspaceSlackThreadRoutableResult> {
    await this.initialized;
    const request = WorkspaceSlackThreadRoutableRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceSlackThreadRoutable(this.state.storage, request);
  }

  /** The prompt this Slack member is still owed a retry of, if unexpired. */
  async pendingSlackPrompt(
    input: WorkspaceSlackPendingPromptRequest,
  ): Promise<WorkspaceSlackPendingPromptResult> {
    await this.initialized;
    const request = WorkspaceSlackPendingPromptRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceSlackPendingPrompt(this.state.storage, request);
  }

  /** Drop a retained prompt: the request it held has been taken or superseded. */
  async clearSlackPendingPrompt(
    input: WorkspaceSlackPendingPromptClearRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceSlackPendingPromptClearRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    clearWorkspaceSlackPendingPrompt(this.state.storage, request);
    this.refreshScheduleAfterSlackWrite(request.workspaceId);
  }

  /**
   * Take the right to initialize one Slack thread's session, under a lease
   * this object mints; a live claim by anyone else answers `held`.
   */
  async claimSlackThread(
    input: WorkspaceSlackThreadClaimRequest,
  ): Promise<WorkspaceSlackThreadClaimResult> {
    await this.initialized;
    const request = WorkspaceSlackThreadClaimRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const result = claimWorkspaceSlackThread(this.state.storage, request);
    if (result.outcome === "claimed") this.refreshScheduleAfterSlackWrite(request.workspaceId);
    return result;
  }

  /** Give a thread-initialization claim back, if it is still the caller's. */
  async releaseSlackThreadClaim(
    input: WorkspaceSlackThreadReleaseRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceSlackThreadReleaseRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    releaseWorkspaceSlackThreadClaim(this.state.storage, request);
    this.refreshScheduleAfterSlackWrite(request.workspaceId);
  }

  /**
   * The App Home context Rally keeps for one Slack user on one connection.
   *
   * `slack_agent_contexts` is not an alarm source, so its write deliberately
   * does **not** call `refreshScheduleAfterSlackWrite`: a table that gains an
   * alarm target needs the refresh back.
   */
  async slackAppContext(
    input: WorkspaceSlackContextRequest,
  ): Promise<WorkspaceSlackContextResult> {
    await this.initialized;
    const request = WorkspaceSlackContextRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceSlackContext(this.state.storage, request);
  }

  /** Replace that context wholesale. */
  async storeSlackAppContext(
    input: WorkspaceSlackContextStoreRequest,
  ): Promise<void> {
    await this.initialized;
    const request = WorkspaceSlackContextStoreRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    storeWorkspaceSlackContext(this.state.storage, request);
  }

  private externalBindings(): ExternalConversationBindingStorage {
    return new ExternalConversationBindingStorage(this.state.storage);
  }

  /**
   * Resolve one verified external message's path, in one read: deliver to a
   * bound conversation, hold behind a creation in flight, stop at a suspended
   * binding, or do nothing. See
   * `docs/external-conversation-bindings.md`.
   */
  async resolveExternalConversation(input: unknown): Promise<ExternalBindingResolution> {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingResolveRequestSchema, input, "resolve_external_conversation");
    this.assertWorkspace(request.workspaceId);
    const resolution = this.externalBindings().resolve(request);
    return ExternalBindingResolutionSchema.parse(resolution);
  }

  /** One binding by its key, whatever its state. */
  async externalConversationBinding(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingReadRequestSchema, input, "external_conversation_binding");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingReadResultSchema.parse({
      binding: this.externalBindings().read(request.installationId, request.path),
    });
  }

  /** A creation finished: its pending thread binding becomes the thread's route. */
  async activateExternalConversationBinding(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingSettleRequestSchema, input, "activate_external_conversation_binding");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingActivateResultSchema.parse({
      outcome: this.externalBindings().activate(request.installationId, request.path, request.target, request.at),
    });
  }

  /** A creation failed: its pending claim goes, and nothing names the absent Channel. */
  async releaseExternalConversationBinding(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingSettleRequestSchema, input, "release_external_conversation_binding");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingReleaseResultSchema.parse({
      outcome: this.externalBindings().release(request.installationId, request.path, request.target)
        ? "released"
        : "absent",
    });
  }

  /**
   * Bind the reply thread of a message a Sidekick run sent to that run's child.
   * Delivered from the child's outbox, where it was committed with the tool
   * receipt; a redelivery is `already_bound`.
   */
  async recordOutboundExternalConversationBinding(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingOutboundRequestSchema, input, "record_outbound_external_conversation_binding");
    this.assertWorkspace(request.workspaceId);
    const outcome = this.externalBindings().recordOutbound(
      request.installationId, request.path, request.target, request.at,
    );
    if (outcome === "conflict") {
      logWarn(this.env, "external_binding_outbound_conflict", {
        workspace_id: request.workspaceId,
        installation_id: request.installationId,
        parent_kind: request.target.parentKind,
        parent_id: request.target.parentId,
        substream_id: request.target.substreamId,
      });
    }
    return ExternalBindingOutboundResultSchema.parse({ outcome });
  }

  /** The most recent active outbound binding under a room, for the one-to-one DM policy. */
  async latestOutboundExternalConversation(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingLatestOutboundRequestSchema, input, "latest_outbound_external_conversation");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingLatestOutboundResultSchema.parse({
      latest: this.externalBindings().latestOutboundUnder(request.installationId, request.prefix),
    });
  }

  /**
   * Suspend one binding (the bot left the room, the room was archived), or
   * every active binding of an installation (it disconnected). Rows and
   * targets stay, so a re-invitation or a reconnect brings them back.
   */
  async suspendExternalConversationBindings(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingSuspendRequestSchema, input, "suspend_external_conversation_bindings");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingSuspendResultSchema.parse({ suspended: this.externalBindings().suspend(request) });
  }

  /** Bring back the bindings a disconnect suspended, and only those. */
  async reactivateExternalConversationBindings(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingReactivateRequestSchema, input, "reactivate_external_conversation_bindings");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingSuspendResultSchema.parse({
      suspended: this.externalBindings().reactivate(request.installationId, request.at, request.path),
    });
  }

  /** A provider room changed its identifier: move it and every path beneath it. */
  async moveExternalConversationBindings(input: unknown) {
    await this.initialized;
    const request = parseRpcInput(ExternalBindingMoveRequestSchema, input, "move_external_conversation_bindings");
    this.assertWorkspace(request.workspaceId);
    return ExternalBindingMoveResultSchema.parse(
      this.externalBindings().move(request.installationId, request.from, request.to, request.at),
    );
  }

  /**
   * Re-derive the workspace alarm after a typed write to an alarm-source
   * Slack table, exactly as `executeRuntimeSql` does for a generic statement
   * naming one — without it, a job admitted or a prompt retained through a
   * typed method would wait for an unrelated write to arm the alarm that
   * recovers or reaps it. Failures are logged and swallowed for the same
   * reason as there: the alarm's own end-of-drain refresh is the backstop.
   *
   * Callers gate this on an outcome that moved a row. `executeRuntimeSql` could
   * not: it keys on the table names in the SQL text and has no idea whether the
   * statement matched anything, so a losing claim or a stale settlement paid for
   * a full reconcile there. A typed method can see its own refusal, and a
   * refusal changed no due time. Read-only methods never call this at all, and
   * neither does `sweepSlackIngress` — see the comment on it for why.
   */
  private refreshScheduleAfterSlackWrite(workspaceId: string): void {
    this.state.waitUntil(this.refreshScheduleKinds(workspaceId, ["maintenance"]).catch((error: unknown) => {
      logWarn(this.env, "workspace_schedule_auto_refresh_failed", {
        workspace_id: workspaceId,
        code: error instanceof Error ? error.message : "unknown_error",
      });
    }));
  }

  /** Create a memory scope if it is missing; answer with the stored row either way. */
  async ensureMemoryScope(input: WorkspaceMemoryScopeEnsureRequest): Promise<WorkspaceMemoryScope> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryScopeEnsureRequestSchema, input, "ensure_memory_scope");
    this.assertWorkspace(request.workspaceId);
    return ensureWorkspaceMemoryScope(this.state.storage, request);
  }

  /**
   * The facts this reader may use from inside this conversation, best match
   * first. Visibility is decided here from the facts' sources and subjects;
   * see `workspace-memory-facts-storage.ts`.
   */
  async recallMemoryFacts(input: unknown): Promise<WorkspaceMemoryRecallResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryRecallRequestSchema, input, "recall_memory_facts");
    this.assertWorkspace(request.workspaceId);
    return recallMemoryFacts(this.state.storage, request, await this.memoryReaderRelationship(request));
  }

  /** Record one fact a person asked Rally to remember; a replay answers from its receipt. */
  async rememberMemoryFact(input: unknown): Promise<WorkspaceMemoryRememberResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryRememberRequestSchema, input, "remember_memory_fact");
    this.assertWorkspace(request.workspaceId);
    return rememberMemoryFact(this.state.storage, request, await this.memoryReaderRelationship(request));
  }

  /** Retract one fact, when this reader may; seeing it is not the same question. */
  async forgetMemoryFact(input: unknown): Promise<WorkspaceMemoryForgetResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryForgetRequestSchema, input, "forget_memory_fact");
    this.assertWorkspace(request.workspaceId);
    const result = forgetMemoryFact(this.state.storage, request, await this.memoryReaderRelationship(request));
    // A retraction marked the digest holders that held the fact; the lane
    // sends them without waiting on an unrelated wake.
    if (result.outcome === "retracted") await this.armNextAlarm();
    return result;
  }

  /**
   * The facts one principal's digest copy in this conversation is refreshed
   * from, newest first, recording the conversation as a holder so the
   * copy-sync lane can reach it; see `memory-digest-sync.ts`.
   */
  async memoryDigest(input: unknown): Promise<WorkspaceMemoryDigestResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryDigestRequestSchema, input, "memory_digest");
    this.assertWorkspace(request.workspaceId);
    return memoryDigestFacts(this.state.storage, request, await this.memoryReaderRelationship(request));
  }

  /**
   * What Rally remembers in one scope, as one person reviews it: their own
   * facts, the Organization's, or one Thread's, Breakout's or Channel's.
   */
  async reviewMemoryFacts(input: unknown): Promise<WorkspaceMemoryReviewResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryReviewRequestSchema, input, "review_memory_facts");
    this.assertWorkspace(request.workspaceId);
    return reviewMemoryFacts(this.state.storage, request, await this.memoryReaderRelationship({
      workspaceId: request.workspaceId, reader: { kind: "person", userId: request.userId },
    }));
  }

  /** Remove one fact from a scope's review, when the person may; see `reviewMemoryFacts`. */
  async forgetReviewedMemoryFact(input: unknown): Promise<WorkspaceMemoryReviewForgetResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryReviewForgetRequestSchema, input, "forget_reviewed_memory_fact");
    this.assertWorkspace(request.workspaceId);
    const result = forgetReviewedMemoryFact(this.state.storage, request, await this.memoryReaderRelationship({
      workspaceId: request.workspaceId, reader: { kind: "person", userId: request.userId },
    }));
    // A retraction marked every digest holder; the lane sends them without
    // waiting on an unrelated wake.
    if (result.outcome === "retracted") await this.armNextAlarm();
    return result;
  }

  /** The facts a sweep of this conversation may read and revise, and where the conversation sits. */
  async memorySweepCandidates(input: unknown): Promise<WorkspaceMemorySweepCandidatesResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemorySweepCandidatesRequestSchema, input, "memory_sweep_candidates");
    this.assertWorkspace(request.workspaceId);
    return memorySweepCandidates(this.state.storage, request);
  }

  /** Apply one sweep's operations behind the conversation's cursor fence, in one transaction. */
  async applyMemorySweep(input: unknown): Promise<WorkspaceMemoryApplySweepResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryApplySweepRequestSchema, input, "apply_memory_sweep");
    this.assertWorkspace(request.workspaceId);
    const result = applyMemorySweep(this.state.storage, request);
    // A retraction marked the digest holders that held its fact; the lane
    // sends them without waiting on an unrelated wake.
    if (result.outcome === "applied" && result.markedHolders) await this.armNextAlarm();
    return result;
  }

  /** A person reader's Organization relationship, or nothing for a Sidekick reader. */
  private async memoryReaderRelationship(
    request: { workspaceId: string; reader: MemoryReader },
  ): Promise<WorkspaceRelationship | null> {
    if (request.reader.kind !== "person") return null;
    return this.readRelationship(request.workspaceId, request.reader.userId);
  }

  /** One durable table and its ordered columns, invalidated or not. */
  async memoryTableWithColumns(
    input: WorkspaceMemoryTableRequest,
  ): Promise<WorkspaceMemoryTableResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryTableRequestSchema, input, "memory_table_with_columns");
    this.assertWorkspace(request.workspaceId);
    return workspaceMemoryTableWithColumns(this.state.storage, request);
  }

  /** Live durable tables in the given scopes whose prose matches the pattern. */
  async searchMemoryTables(
    input: WorkspaceMemoryTableSearchRequest,
  ): Promise<WorkspaceMemoryTableSearchResult> {
    await this.initialized;
    const request = WorkspaceMemoryTableSearchRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return searchWorkspaceMemoryTables(this.state.storage, request);
  }

  /**
   * One page of rows and the revision they were read under, in one object
   * event. Through the facade the page and the stale-revision re-check were
   * separate round trips, so a mutation between them failed an innocent read
   * with `memory_table_query_changed_during_read`; here that window is gone.
   */
  async queryMemoryTableRows(
    input: WorkspaceMemoryTableQueryRequest,
  ): Promise<WorkspaceMemoryTableQueryResult> {
    await this.initialized;
    const request = WorkspaceMemoryTableQueryRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return queryWorkspaceMemoryTableRows(this.state.storage, request);
  }

  /** The rows a mutation names, in whatever state they currently hold. */
  async memoryTableRowsById(
    input: WorkspaceMemoryTableRowsByIdRequest,
  ): Promise<WorkspaceMemoryTableRowList> {
    await this.initialized;
    const request = WorkspaceMemoryTableRowsByIdRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return workspaceMemoryTableRowsById(this.state.storage, request);
  }

  /** A durable-table mutation receipt by idempotency key. */
  async memoryTableMutationReceipt(
    input: WorkspaceMemoryReceiptRequest,
  ): Promise<WorkspaceMemoryReceiptResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryReceiptRequestSchema, input, "memory_table_mutation_receipt");
    this.assertWorkspace(request.workspaceId);
    return workspaceMemoryTableMutationReceipt(this.state.storage, request);
  }

  /**
   * Create or reopen a typed durable table, reconciling metadata atomically.
   * A structural conflict returns its table id and incompatible field paths.
   */
  async createMemoryTable(
    input: WorkspaceMemoryTableCreateRequest,
  ): Promise<WorkspaceMemoryTableCreateResult> {
    await this.initialized;
    const request = parseRpcInput(WorkspaceMemoryTableCreateRequestSchema, input, "create_memory_table");
    this.assertWorkspace(request.workspaceId);
    return createWorkspaceMemoryTable(this.state.storage, request);
  }

  /**
   * Insert rows by natural key as one decision: revision bump, rows, cells,
   * and the audit record commit together. The facade path retried a D1 batch
   * against its own revision counter and threw
   * `memory_table_insert_contention` after three losses; a single transaction
   * has nothing to contend with, so that failure mode no longer exists.
   */
  async insertMemoryTableRows(
    input: WorkspaceMemoryTableInsertRowsRequest,
  ): Promise<WorkspaceMemoryTableInsertRowsResult> {
    await this.initialized;
    const request = WorkspaceMemoryTableInsertRowsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return insertWorkspaceMemoryTableRows(this.state.storage, request);
  }

  /** Patch rows at expected revisions; one stale row refuses the whole batch. */
  async updateMemoryTableRows(
    input: WorkspaceMemoryTableUpdateRowsRequest,
  ): Promise<WorkspaceMemoryTableWriteResult> {
    await this.initialized;
    const request = WorkspaceMemoryTableUpdateRowsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return updateWorkspaceMemoryTableRows(this.state.storage, request);
  }

  /** Reversibly invalidate rows at expected revisions, all or nothing. */
  async invalidateMemoryTableRows(
    input: WorkspaceMemoryTableInvalidateRowsRequest,
  ): Promise<WorkspaceMemoryTableWriteResult> {
    await this.initialized;
    const request = WorkspaceMemoryTableInvalidateRowsRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    return invalidateWorkspaceMemoryTableRows(this.state.storage, request);
  }

  /**
   * Whether a notification about a conversation may still reach this person,
   * read where the parent lives: a Canvas's row and who it admits, or a
   * Sidekick's row and who it is shared with. Both are written in this object,
   * so there is no projection to wait for. `null` for any other id: a Thread
   * or Channel retired with the rest (plan step B-7) has nobody to tell.
   */
  async notificationDirectoryState(
    input: WorkspaceDirectoryNotificationRequest,
  ): Promise<WorkspaceDirectoryNotificationState | null> {
    await this.initialized;
    const request = WorkspaceDirectoryNotificationRequestSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    const sql = this.state.storage.sql;
    // The role beside the access class: an owner or administrator opens every
    // Canvas (`canvasReaderAllows`), so reading every member as `member`
    // withheld a mention from an administrator a creator-only Canvas admits.
    // Read through `readRelationship`, not the table alone: a member this
    // object has not heard of yet (a Sidekick's admission never reads them)
    // read as nobody, and an Organization-wide Sidekick's mention was skipped
    // as `recipient_not_listable`.
    const relationship = await this.readRelationship(request.workspaceId, request.userId);
    const actorRole = relationship?.status !== "active" || relationship.accessClass !== "member" ? null
      : relationship.role === "owner" || relationship.role === "admin" ? relationship.role : "member" as const;
    const canvas = sql.exec<CanvasRow>(`SELECT * FROM canvas_directory WHERE canvas_id = ?`, request.workstreamId).toArray()[0];
    if (canvas) {
      return WorkspaceDirectoryNotificationStateSchema.parse({
        authorityGeneration: canvas.authority_generation,
        listable: canvasReaderAllows(canvas, { userId: request.userId, actorRole }, sql),
        title: canvas.title,
      });
    }
    const sidekick = sql.exec<{ automation_id: string; scope: string; author_user_id: string; run_as_user_id: string | null;
      lifecycle: string; title: string; authority_generation: number }>(
      `SELECT automation_id, scope, author_user_id, run_as_user_id, lifecycle, title, authority_generation
         FROM automation_directory WHERE automation_id = ?`, request.workstreamId,
    ).toArray()[0];
    if (!sidekick) return null;
    return WorkspaceDirectoryNotificationStateSchema.parse({
      authorityGeneration: sidekick.authority_generation,
      listable: sidekickReaderAllows(sidekick, { userId: request.userId, actorRole }, sql),
      title: sidekick.title,
    });
  }

  /**
   * The title of whatever a shared link names, or null when nothing here has
   * that id. Holding the link is the permission: a link's title is shown to
   * anyone who has it, so this reads no viewer and checks no scope, except
   * that a Personal Channel is never named. A deleted
   * Sidekick is gone; an archived Channel, Breakout or Space keeps its name.
   */
  async linkTitle(input: unknown): Promise<{ title: string | null }> {
    await this.initialized;
    const { workspaceId, target } = parseRpcInput(WorkspaceLinkTitleRequestSchema, input, "link_title");
    // An object no Organization ever opened, reached only where placement
    // falls back outside production: it holds nothing to name.
    if (this.workspaceId() === null) return { title: null };
    this.assertWorkspace(workspaceId);
    const sql = this.state.storage.sql;
    const row = target.kind === "canvas"
      ? sql.exec<{ title: string }>(`SELECT title FROM canvas_directory WHERE canvas_id = ?`, target.canvasId).toArray()[0]
      : sql.exec<{ title: string }>(
        `SELECT title FROM automation_directory WHERE automation_id = ? AND lifecycle <> 'deleted'`,
        target.sidekickId,
      ).toArray()[0];
    return { title: row?.title.trim() || null };
  }

  /**
   * Every Canvas and Sidekick, the parents whose conversations may hold a
   * Terminal sandbox, for the Organization's network policy pass. Unfiltered
   * by person: the policy is the Organization's.
   */
  async terminalSandboxParents(input: { workspaceId: string }): Promise<{
    parentKind: "canvas" | "automation"; workstreamId: string; title: string;
  }[]> {
    await this.initialized;
    this.assertWorkspace(WorkspaceIdSchema.parse(input.workspaceId));
    return this.state.storage.sql.exec<{ kind: "canvas" | "automation"; id: string; title: string }>(
      `SELECT 'canvas' AS kind, canvas_id AS id, title FROM canvas_directory
       UNION ALL SELECT 'automation', automation_id, title FROM automation_directory WHERE lifecycle <> 'deleted'
       ORDER BY id`,
    ).toArray().map((row) => ({ parentKind: row.kind, workstreamId: row.id, title: row.title }));
  }

  async readSearchAuthorizationSnapshots(input: unknown) {
    await this.initialized;
    const request = z.strictObject({ subject: AuthorizationSubjectSchema, resources: z.array(AuthorizationResourceSchema) }).parse(input);
    this.assertWorkspace(request.subject.workspaceId);
    return Promise.all(request.resources.map(async (resource) => {
      this.assertWorkspace(resource.workspaceId);
      const key = await searchAuthorizationKey(request.subject, resource);
      const row = this.state.storage.sql.exec<{ snapshot_json: string }>(
        'SELECT snapshot_json FROM authorization_snapshots WHERE cache_key = ?', key).toArray()[0];
      return row ? SearchAuthorizationSnapshotSchema.parse(JSON.parse(row.snapshot_json)) : null;
    }));
  }

  async registerSearchAuthorization(input: unknown) {
    await this.initialized;
    const request = z.strictObject({ subject: AuthorizationSubjectSchema, resources: z.array(AuthorizationResourceSchema),
      unregisteredOnly: z.literal(true).optional() }).parse(input);
    this.assertWorkspace(request.subject.workspaceId);
    // Resolve async keys first, then validate the whole batch before any writes.
    const keys = await Promise.all(request.resources.map(resource => searchAuthorizationKey(request.subject, resource)));
    for (const resource of request.resources) {
      this.assertWorkspace(resource.workspaceId);
      if (this.isRetiredMeetingResource(resource)) throw new Error('meeting_notes_retired');
    }
    // A null generation is a key this caller did not claim: already registered, under `unregisteredOnly`.
    const generations: (number | null)[] = [];
    for (const [index, resource] of request.resources.entries()) {
      const key = keys[index]!;
      // Allocate before owner reads. A later attempt supersedes an earlier one even in the same millisecond.
      const generation = this.state.storage.sql.exec<{ generation: number }>(`INSERT INTO search_authorization_keys
        (cache_key, generation, resource_id, parent_id, connection_id) VALUES (?, 1, ?, ?, ?)
        ON CONFLICT(cache_key) DO ${request.unregisteredOnly ? 'NOTHING' : 'UPDATE SET generation = generation + 1'} RETURNING generation`, key,
        resource.kind === 'resource' ? resource.resourceId : resource.kind === 'memory' ? resource.scopeId : null,
        resource.kind === 'conversation' || resource.kind === 'memory' ? resource.parentId : null,
        resource.kind === 'connection' ? resource.connectionId : null).toArray()[0]?.generation ?? null;
      generations.push(generation);
      if (generation === null) continue;
      const pending = { version: 1, generation, subject: request.subject, resource, observedAt: 0,
        decision: { status: 'unavailable', reason: 'projection_incomplete', retryable: true } };
      this.state.storage.sql.exec('INSERT INTO authorization_snapshots VALUES (?, ?, 0) ON CONFLICT(cache_key) DO NOTHING',
        key, JSON.stringify(pending));
      // Retain dependencies before owner reads, including an attachment removed while a first fill is in flight.
      if (resource.kind === 'resource') this.state.storage.sql.exec(`INSERT OR IGNORE INTO search_authorization_dependencies
        SELECT parent_id, ? FROM authorization_locations WHERE resource_id = ?`, key, resource.resourceId);
      if (resource.kind === 'memory') this.state.storage.sql.exec(`INSERT OR IGNORE INTO search_authorization_dependencies
        SELECT owner_id, ? FROM memory_scopes WHERE memory_scope_id = ?`, key, resource.scopeId);
    }
    // No re-arm: nothing written here is a lane of this object's alarm. The
    // pending snapshot's trigger still records a `search_authorization_push`
    // row, but that store has not been flushed or armed for since search
    // began filtering on row audience (#1007).
    return generations;
  }

  async listSearchAuthorizationSnapshots(input: { workspaceId: string; target?: z.infer<typeof SearchAuthorizationTargetSchema> }) {
    await this.initialized;
    this.assertWorkspace(WorkspaceIdSchema.parse(input.workspaceId));
    const target = input.target ? SearchAuthorizationTargetSchema.parse(input.target) : undefined;
    let keys: string;
    let bindings: string[];
    if (!target) { keys = 'SELECT cache_key FROM search_authorization_keys'; bindings = []; }
    else if (target.kind === 'resource') {
      keys = 'SELECT cache_key FROM search_authorization_keys WHERE resource_id = ?'; bindings = [target.id];
    } else if (target.kind === 'connection') {
      keys = `SELECT k.cache_key FROM resources r JOIN search_authorization_keys k ON k.resource_id = r.id WHERE r.connection_id = ?
        UNION SELECT cache_key FROM search_authorization_keys WHERE connection_id = ?`;
      bindings = [target.id, target.id];
    } else if (target.kind === 'member') {
      keys = `SELECT cache_key FROM authorization_snapshots WHERE json_extract(snapshot_json, '$.subject.userId') = ?`;
      bindings = [target.id];
    } else {
      // Indexed prior owners reach removed grants; current locations reach newly attached resources.
      keys = `SELECT cache_key FROM search_authorization_keys WHERE parent_id = ?
        UNION SELECT cache_key FROM search_authorization_dependencies WHERE parent_id = ?
        UNION SELECT k.cache_key FROM authorization_locations l JOIN search_authorization_keys k ON k.resource_id = l.resource_id WHERE l.parent_id = ?`;
      bindings = Array.from({ length: 3 }, () => target.id);
    }
    return this.state.storage.sql.exec<{ snapshot_json: string }>(
      `SELECT snapshot_json FROM authorization_snapshots WHERE cache_key IN (${keys})`, ...bindings).toArray()
      .map((row) => SearchAuthorizationSnapshotSchema.parse(JSON.parse(row.snapshot_json)));
  }

  /** `republish` is for a KV miss: KV lacks the decision whatever this object last recorded. */
  async writeSearchAuthorizationSnapshots(input: unknown, options?: unknown) {
    await this.initialized;
    const snapshots = z.array(SearchAuthorizationSnapshotSchema).parse(input);
    const { republish = false } = z.strictObject({ republish: z.boolean().optional() }).optional().parse(options) ?? {};
    const stats = { written: 0, unchanged: 0, superseded: 0, kvWriteMs: 0 };
    const results = await Promise.allSettled(snapshots.map(async (snapshot) => {
      this.assertWorkspace(snapshot.subject.workspaceId);
      this.assertWorkspace(snapshot.resource.workspaceId);
      const key = await searchAuthorizationKey(snapshot.subject, snapshot.resource);
      const previous = this.searchPublications.get(key) ?? Promise.resolve();
      // Serialize only this key's network writes; unrelated WorkspaceDO events stay runnable.
      const publication = previous.catch(() => {}).then(async () => {
        if (this.isRetiredMeetingResource(snapshot.resource)) { stats.superseded++; return; }
        const current = this.state.storage.sql.exec<{ generation: number; published_decision: string | null }>(
          'SELECT generation, published_decision FROM search_authorization_keys WHERE cache_key = ?', key).toArray()[0];
        if (current?.generation !== snapshot.generation) { stats.superseded++; return; }
        const fingerprint = searchDecisionFingerprint(snapshot.decision);
        this.state.storage.transactionSync(() => {
          this.state.storage.sql.exec(`INSERT INTO authorization_snapshots(cache_key, snapshot_json, validated_at) VALUES (?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET snapshot_json = excluded.snapshot_json, validated_at = excluded.validated_at`,
            key, JSON.stringify(snapshot), snapshot.observedAt);
          this.state.storage.sql.exec('DELETE FROM search_authorization_dependencies WHERE cache_key = ?', key);
          if (snapshot.decision.status !== 'unavailable') for (const evidence of snapshot.decision.evidence) {
            this.state.storage.sql.exec('INSERT OR IGNORE INTO search_authorization_dependencies VALUES (?, ?)', evidence.owner.split('/')[0]!, key);
          }
        });
        if (this.env.AVALON_REGION === 'global' && this.env.AUTHORIZATION_CACHE) {
          // Readers act only on the fingerprinted part, so KV already serves this decision.
          if (!republish && current.published_decision === fingerprint) { stats.unchanged++; stats.written++; return; }
          const startedAt = Date.now();
          // A put that fails may or may not have landed; forget what KV holds until one is acknowledged.
          this.state.storage.sql.exec('UPDATE search_authorization_keys SET published_decision = NULL WHERE cache_key = ?', key);
          try {
            await this.env.AUTHORIZATION_CACHE.put(key, JSON.stringify(snapshot));
            // Writes to one key are serialized above, so this is what KV now holds.
            this.state.storage.sql.exec('UPDATE search_authorization_keys SET published_decision = ? WHERE cache_key = ?', fingerprint, key);
          } catch (error) {
            this.state.storage.sql.exec(`INSERT INTO search_authorization_push VALUES (?, ?, 1, 0, ?, ?)
              ON CONFLICT(kind, target_id) DO UPDATE SET revision = revision + 1,
                timing_origin = CASE WHEN first_mutated_at IS NULL OR excluded.first_mutated_at < first_mutated_at THEN excluded.timing_origin ELSE timing_origin END,
                first_mutated_at = CASE WHEN first_mutated_at IS NULL THEN excluded.first_mutated_at
                  WHEN excluded.first_mutated_at IS NULL THEN first_mutated_at ELSE MIN(first_mutated_at, excluded.first_mutated_at) END`,
              snapshot.resource.kind === 'conversation' ? 'parent' : snapshot.resource.kind === 'connection' ? 'connection' : 'resource',
              snapshot.resource.kind === 'resource' ? snapshot.resource.resourceId : snapshot.resource.kind === 'conversation' ? snapshot.resource.parentId
                : snapshot.resource.kind === 'connection' ? snapshot.resource.connectionId : snapshot.resource.scopeId,
              snapshot.timing?.mutationAt ?? null, snapshot.timing?.origin ?? (snapshot.timing ? 'workspace_mutation' : 'cache_fill'));
            throw error;
          } finally { stats.kvWriteMs += Date.now() - startedAt; }
        }
        stats.written++;
      });
      this.searchPublications.set(key, publication);
      try { await publication; }
      finally { if (this.searchPublications.get(key) === publication) this.searchPublications.delete(key); }
    }));
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return stats;
  }

  async readAuthorizationSnapshots(input: unknown) {
    await this.initialized;
    const request = z.strictObject({ subject: AuthorizationSubjectSchema, resources: z.array(AuthorizationResourceSchema) }).parse(input);
    this.assertWorkspace(request.subject.workspaceId);
    return request.resources.map((resource) => {
      this.assertWorkspace(resource.workspaceId);
      // Legacy RPC: old snapshots have no mutation invalidation and cannot authorize reads.
      return null;
    });
  }

  async writeAuthorizationSnapshots(input: unknown) {
    await this.initialized;
    const snapshots = z.array(AuthorizationSnapshotSchema).parse(input);
    for (const snapshot of snapshots) {
      this.assertWorkspace(snapshot.subject.workspaceId);
      this.assertWorkspace(snapshot.resource.workspaceId);
    }
    // Compatibility during rollout: accept the old wire shape without persisting grants.
  }

  async applyAuthorizationLocations(input: unknown) {
    await this.initialized;
    const request = AuthorizationLocationSchema.parse(input);
    this.assertWorkspace(request.workspaceId);
    this.state.storage.transactionSync(() => {
      new AuthorizationStorage(this.state.storage).replaceLocations(request);
      if (request.mutationAt !== undefined) this.state.storage.sql.exec(
        "UPDATE search_authorization_push SET timing_origin = CASE WHEN first_mutated_at IS NULL OR ? <= first_mutated_at THEN 'source_mutation' ELSE timing_origin END, first_mutated_at = COALESCE(MIN(first_mutated_at, ?), ?) WHERE kind = 'parent' AND target_id = ?",
        request.mutationAt, request.mutationAt, request.mutationAt, request.parentId);
      this.state.storage.sql.exec('UPDATE authorization_backfill_children SET completed = 1 WHERE parent_id = ? AND substream_id = ?', request.parentId, request.substreamId);
    });
    await this.armNextAlarm();
  }

  /** Internal migration control; source permissions remain in their original objects. */
  async beginAuthorizationBackfill(input: { workspaceId: string; refresh?: boolean }) {
    await this.initialized;
    this.assertWorkspace(WorkspaceIdSchema.parse(input.workspaceId));
    const queued = this.state.storage.transactionSync(() => {
      let queued = 0;
      const parents = this.state.storage.sql.exec<{ parent_id: string; parent_kind: 'automation' }>(
        `SELECT automation_id AS parent_id, 'automation' AS parent_kind FROM automation_directory`,
      ).toArray();
      const workspaceId = asWorkspaceId(input.workspaceId);
      for (const parent of parents) {
        const parentId = IdSchema.parse(parent.parent_id);
        if (input.refresh !== false) {
          this.state.storage.sql.exec(`INSERT INTO authorization_backfill(parent_id, parent_kind) VALUES (?, ?)
            ON CONFLICT(parent_id) DO UPDATE SET completed = 0`, parent.parent_id, parent.parent_kind);
          queued += this.enqueueAuthorizationDiscovery({ type: 'authorization_projection_v1', region: this.env.AVALON_REGION,
            workspaceId, parentId });
          continue;
        }
        // The unavailable-read path repairs only discovery that is missing, never work that finished
        // or is already scheduled: a retryable 503 must not reset a workspace or amplify into writes.
        const tracked = this.state.storage.sql.exec<{ completed: number }>(
          'SELECT completed FROM authorization_backfill WHERE parent_id = ?', parent.parent_id).toArray()[0];
        if (!tracked) {
          this.state.storage.sql.exec('INSERT INTO authorization_backfill(parent_id, parent_kind) VALUES (?, ?)',
            parent.parent_id, parent.parent_kind);
        }
        if (!tracked || !tracked.completed) {
          if (!this.authorizationDeliveryScheduled(parent.parent_id, null)) {
            queued += this.enqueueAuthorizationDiscovery({ type: 'authorization_projection_v1', region: this.env.AVALON_REGION,
              workspaceId, parentId });
          }
          continue;
        }
        // A parent completes when its children are registered, so a child whose own discovery died
        // leaves the parent complete. Re-queue that child directly: re-running the parent would
        // reset its siblings' finished receipts and widen the very outage being repaired.
        for (const child of this.state.storage.sql.exec<{ substream_id: string }>(
          'SELECT substream_id FROM authorization_backfill_children WHERE parent_id = ? AND completed = 0',
          parent.parent_id).toArray()) {
          if (this.authorizationDeliveryScheduled(parent.parent_id, child.substream_id)) continue;
          queued += this.enqueueAuthorizationDiscovery({ type: 'authorization_projection_v1', region: this.env.AVALON_REGION,
            workspaceId, parentId, substreamId: SubstreamIdSchema.parse(child.substream_id) });
        }
      }
      return queued;
    });
    // A repair that found everything finished or already scheduled queued no
    // delivery, and nothing else it writes is an alarm lane.
    if (queued > 0) await this.armNextAlarm();
    return this.authorizationBackfillStatus(input);
  }

  /** Work already queued (including one waiting out a delivery backoff) needs no second request. */
  private authorizationDeliveryScheduled(parentId: string, substreamId: string | null): boolean {
    return this.state.storage.sql.exec('SELECT 1 FROM authorization_delivery WHERE job_key = ?',
      JSON.stringify([parentId, substreamId])).toArray().length > 0;
  }

  /**
   * Discovery for one parent or one conversation, queued for the
   * authorization projection Queue.
   *
   * Returns how many `authorization_delivery` rows it wrote, from the rows the
   * write returned: the caller's only reason to re-arm the alarm.
   */
  private enqueueAuthorizationDiscovery(job: AuthorizationProjectionJob): number {
    return this.state.storage.sql.exec(`INSERT INTO authorization_delivery(job_key, payload_json, not_before) VALUES (?, ?, 0)
      ON CONFLICT(job_key) DO UPDATE SET payload_json = CASE
        WHEN json_extract(authorization_delivery.payload_json, '$.mutationAt') IS NULL THEN excluded.payload_json
        WHEN json_extract(excluded.payload_json, '$.mutationAt') IS NULL THEN json_set(excluded.payload_json, '$.mutationAt', json_extract(authorization_delivery.payload_json, '$.mutationAt'))
        ELSE json_set(excluded.payload_json, '$.mutationAt', MIN(json_extract(authorization_delivery.payload_json, '$.mutationAt'), json_extract(excluded.payload_json, '$.mutationAt'))) END,
      revision = authorization_delivery.revision + 1
      RETURNING job_key`,
    JSON.stringify([job.parentId, job.substreamId ?? null]), JSON.stringify(job)).toArray().length;
  }

  async registerAuthorizationChildren(input: { workspaceId: string; parentId: string; substreamIds: string[]; refreshExisting?: boolean; mutationAt?: number }) {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, parentId: IdSchema, substreamIds: z.array(SubstreamIdSchema), refreshExisting: z.boolean().optional(), mutationAt: z.number().int().nonnegative().optional() }).parse(input);
    this.assertWorkspace(request.workspaceId);
    const queued = this.state.storage.transactionSync(() => this.registerAuthorizationChildrenInPlace(request));
    // Only a queued delivery moves this object's alarm. A registration that
    // skipped every child already known (`refreshExisting: false`) or only
    // dropped children queued nothing: a removed delivery can leave the alarm
    // early, never late, and an early wake finds nothing due and re-arms.
    if (queued > 0) await this.armNextAlarm();
  }

  /**
   * The registration itself, in the caller's transaction. Returns how many
   * deliveries it queued.
   */
  private registerAuthorizationChildrenInPlace(request: {
    workspaceId: AuthorizationProjectionJob["workspaceId"]; parentId: string;
    substreamIds: NonNullable<AuthorizationProjectionJob["substreamId"]>[];
    refreshExisting?: boolean | undefined; mutationAt?: number | undefined;
  }): number {
    let queued = 0;
    // Reconcile the exact registry: deleted/failed children must not leave immortal pending receipts.
    const expected = new Set(request.substreamIds);
    const old = this.state.storage.sql.exec<{ substream_id: string }>(
      'SELECT substream_id FROM authorization_backfill_children WHERE parent_id = ? UNION SELECT substream_id FROM authorization_inventories WHERE parent_id = ?',
      request.parentId, request.parentId,
    ).toArray();
    for (const child of old) if (!expected.has(SubstreamIdSchema.parse(child.substream_id))) {
      for (const table of ['authorization_backfill_children', 'authorization_inventories', 'authorization_locations']) {
        this.state.storage.sql.exec(`DELETE FROM ${table} WHERE parent_id = ? AND substream_id = ?`, request.parentId, child.substream_id);
      }
      this.state.storage.sql.exec('DELETE FROM authorization_delivery WHERE job_key = ?', JSON.stringify([request.parentId, child.substream_id]));
    }
    for (const substreamId of request.substreamIds) {
      if (request.refreshExisting === false && this.state.storage.sql.exec(
        'SELECT 1 FROM authorization_backfill_children WHERE parent_id = ? AND substream_id = ?', request.parentId, substreamId,
      ).toArray().length) continue;
      this.state.storage.sql.exec(`INSERT INTO authorization_backfill_children(parent_id, substream_id) VALUES (?, ?)
        ON CONFLICT(parent_id, substream_id) DO UPDATE SET completed = 0`, request.parentId, substreamId);
      queued += this.enqueueAuthorizationDiscovery({ type: 'authorization_projection_v1', region: this.env.AVALON_REGION,
        workspaceId: request.workspaceId, parentId: request.parentId, substreamId,
        ...(request.mutationAt === undefined ? {} : { mutationAt: request.mutationAt }) });
    }
    this.state.storage.sql.exec('UPDATE authorization_backfill SET completed = 1 WHERE parent_id = ?', request.parentId);
    if (request.mutationAt !== undefined) this.state.storage.sql.exec(
      "UPDATE search_authorization_push SET timing_origin = CASE WHEN first_mutated_at IS NULL OR ? <= first_mutated_at THEN 'source_mutation' ELSE timing_origin END, first_mutated_at = COALESCE(MIN(first_mutated_at, ?), ?) WHERE kind = 'parent' AND target_id = ?",
      request.mutationAt, request.mutationAt, request.mutationAt, request.parentId);
    return queued;
  }

  async authorizationBackfillStatus(input: { workspaceId: string }) {
    await this.initialized;
    this.assertWorkspace(WorkspaceIdSchema.parse(input.workspaceId));
    return this.authorizationCoverage();
  }

  private authorizationCoverage() {
    const parents = this.state.storage.sql.exec<{ pending: number }>('SELECT COUNT(*) AS pending FROM authorization_backfill WHERE completed = 0').one().pending;
    const children = this.state.storage.sql.exec<{ pending: number }>('SELECT COUNT(*) AS pending FROM authorization_backfill_children WHERE completed = 0').one().pending;
    const undiscovered = this.state.storage.sql.exec<{ pending: number }>(`SELECT COUNT(*) AS pending FROM (
      SELECT automation_id AS parent_id FROM automation_directory
    ) directory LEFT JOIN authorization_backfill tracked USING(parent_id) WHERE tracked.parent_id IS NULL`).one().pending;
    return { pendingParents: parents + undiscovered, pendingChildren: children,
      complete: parents === 0 && children === 0 && undiscovered === 0 };
  }

  /** A connection's resources are readable exactly when the connection is; one observation decides them all. */
  async authorizationConnectionFacts(input: { workspaceId: string; userId: string; connectionIds: string[] }) {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema, connectionIds: z.array(IdSchema) }).parse(input);
    this.assertWorkspace(request.workspaceId);
    return request.connectionIds.map((connectionId) => {
      const row = this.state.storage.sql.exec<{ scope: string; owner_user_id: string | null; status: string; updated_at: string }>(
        'SELECT scope, owner_user_id, status, updated_at FROM connector_connections WHERE id = ? AND workspace_id = ?', connectionId, request.workspaceId,
      ).toArray()[0];
      if (!row) return { connectionId, exists: false as const, validatedAt: Date.now() };
      return { connectionId, exists: true as const, validatedAt: Date.now(), revision: row.updated_at,
        allowed: connectionAdmits({ status: row.status, scope: row.scope, ownerUserId: row.owner_user_id }, request.userId) };
    });
  }

  /**
   * The search audience groups a person holds, as group UUIDs: the person side
   * of docs/PRDs/2026-09-26_search-audience-filtering/design.md, read on every
   * search. A search returns a row only when its `audience` shares a group
   * with this list.
   *
   * Everything is read from this object's own tables. A Canvas's Chat is
   * decided by `canvasReaderAllows`, the rule opening the Canvas applies; a
   * Sidekick and a connection by the predicates canonical authorization
   * shares (`sidekickAdmits`, `connectionAdmits`). One narrowing is search's own, from the PRD: a guest never holds
   * a workspace connection. A person who is not an active member of the
   * Organization holds no groups.
   */
  async readSearchAudience(input: unknown): Promise<string[]> {
    await this.initialized;
    const request = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, userId: UserIdSchema }),
      input, "read_search_audience");
    this.assertWorkspace(request.workspaceId);
    const relationship = await this.readRelationship(request.workspaceId, request.userId);
    if (relationship?.status !== "active") return [];
    const member = relationship.accessClass === "member";
    const sql = this.state.storage.sql;
    const groups = [searchAudienceGroup.user(request.userId)];
    // The members group is the audience of Organization-wide rows.
    if (admitsOrganizationWide(relationship.accessClass)) groups.push(searchAudienceGroup.members(request.workspaceId));
    for (const sidekick of sql.exec<{
      automation_id: string; scope: string; author_user_id: string; run_as_user_id: string | null; shared: number;
    }>(`SELECT automation_id, scope, author_user_id, run_as_user_id,
               EXISTS (SELECT 1 FROM sidekick_audience audience
                        WHERE audience.sidekick_id = automation_id AND audience.user_id = ?) AS shared
          FROM automation_directory WHERE lifecycle <> 'deleted'`, request.userId).toArray()) {
      // Whoever the Sidekick is shared with, the rule its canonical reads apply.
      const readable = sidekickAdmits({ scope: sidekick.scope, author: sidekick.author_user_id === request.userId,
        executor: sidekick.run_as_user_id === request.userId, shared: sidekick.shared === 1 }, member);
      if (readable) groups.push(searchAudienceGroup.sidekick(sidekick.automation_id));
    }
    // A Canvas's Chat is its conversation `0`, read by whoever opens the Canvas.
    const actorRole = member ? relationship.role ?? "member" : null;
    for (const canvas of sql.exec<CanvasRow>(`SELECT * FROM canvas_directory`).toArray()) {
      const artifactAccess = canvasArtifactAccessForReader(sql, canvas.canvas_id, relationship);
      // Public links do not advertise unrelated Canvases to Organization guests.
      if (artifactAccess?.allowed && (member || artifactAccess.editor || sql.exec("SELECT 1 FROM canvas_artifact_users WHERE canvas_id=? AND user_id=?", canvas.canvas_id, request.userId).toArray().length > 0)) groups.push(searchAudienceGroup.artifacts(canvas.canvas_id));
      if (canvasReaderAllows(canvas, { userId: request.userId, actorRole }, sql)) {
        groups.push(searchAudienceGroup.conversation(canvas.canvas_id, "0"));
      }
    }
    // A guest never gets a workspace connection (the PRD's decision 7); every
    // other reader is who `authorizationConnectionFacts` allows.
    for (const connection of sql.exec<{ id: string; scope: string; owner_user_id: string | null; status: string }>(
      "SELECT id, scope, owner_user_id, status FROM connector_connections WHERE workspace_id = ?",
      request.workspaceId).toArray()) {
      if (connectionAdmits({ status: connection.status, scope: connection.scope, ownerUserId: connection.owner_user_id }, request.userId)
        && (member || connection.scope !== "workspace")) {
        groups.push(searchAudienceGroup.connection(connection.id));
      }
    }
    return searchAudienceGroupIds(groups);
  }

  /**
   * The subjects and resources a push target reaches, from this object's
   * directories and the regional member list. Discovery for registration
   * only: every pair is still decided by its canonical owner.
   */
  async enumerateSearchAuthorization(input: { workspaceId: string; target: SearchAuthorizationTarget }) {
    await this.initialized;
    const request = z.strictObject({ workspaceId: WorkspaceIdSchema, target: SearchAuthorizationTargetSchema }).parse(input);
    this.assertWorkspace(request.workspaceId);
    const members = await this.env.DB.prepare(
      `SELECT user_id, role FROM workspace_members WHERE workspace_id = ? AND status = 'active'`,
    ).bind(request.workspaceId).all<{ user_id: string; role: string | null }>();
    return enumerateSearchAuthorizationUniverse(this.state.storage.sql, request.workspaceId,
      members.results.map((row) => row.user_id),
      members.results.filter((row) => row.role === "owner" || row.role === "admin").map((row) => row.user_id),
      request.target);
  }

  /** Complete older Organizations' sparse membership projection once, outside serving. */
  private async bootstrapArtifactAccessMembers(workspaceId: string): Promise<void> {
    const sql = this.state.storage.sql;
    if (sql.exec<{ completed: number }>('SELECT completed FROM canvas_artifact_access_bootstrap WHERE id=1').one().completed) return;
    const members = await this.env.DB.prepare('SELECT user_id FROM workspace_members WHERE workspace_id=?').bind(workspaceId).all<{ user_id: string }>();
    for (const member of members.results) await this.readRelationship(workspaceId, member.user_id);
    sql.exec('UPDATE canvas_artifact_access_bootstrap SET completed=1 WHERE id=1');
  }

  /** Queue consumers read complete snapshots. No artifact request calls this RPC. */
  async canvasArtifactAccessDelivery(input: { workspaceId: string; canvasId: string; resourceId?: string }) {
    await this.initialized;
    const request = parseRpcInput(z.strictObject({ workspaceId: WorkspaceIdSchema, canvasId: IdSchema, resourceId:IdSchema.optional() }), input, 'canvas_artifact_access_delivery');
    this.assertWorkspace(request.workspaceId);
    await this.bootstrapArtifactAccessMembers(request.workspaceId);
    const sql = this.state.storage.sql;
    const snapshot = canvasArtifactAccessSnapshot(sql, request.canvasId);
    const targets=canvasArtifactTargets(sql, request.canvasId);
    const file=request.resourceId && targets.some(target=>target.resourceId===request.resourceId)
      ? canvasArtifactFile(sql,request.resourceId) : null;
    // Capture permission and file versions together, before any await. A child
    // must never pair an old public snapshot with newly private file bytes.
    const delivery=snapshot ? {snapshot,targets,file} : null;
    await this.armNextAlarm();
    return delivery;
  }

  async canvasRegisterFileHost(input: {workspaceId:string;canvasId:string;resourceId:string;hostnameStub:string}) {
    await this.initialized;
    const request=parseRpcInput(z.strictObject({workspaceId:WorkspaceIdSchema,canvasId:IdSchema,resourceId:IdSchema,hostnameStub:ArtifactHostnameStubSchema}),input,'canvas_register_file_host');
    this.assertWorkspace(request.workspaceId);
    const sql=this.state.storage.sql;
    if(!canvasArtifactTargets(sql,request.canvasId).some(target=>target.resourceId===request.resourceId && target.artifactId===request.resourceId)) throw new Error('artifact_file_target_mismatch');
    sql.exec(`INSERT INTO artifact_registry(artifact_id,workspace_id,workstream_id,resource_id,mode,stateful,current_version,manifest_ref,created_at,updated_at,hostname_stub)
      SELECT id,workspace_id,?1,id,'static',0,COALESCE((SELECT MAX(version) FROM resource_versions WHERE resource_id=resources.id),1),content_ref,?2,?2,?3
      FROM resources WHERE id=?4 AND resource_type='generated_file' AND content_ref IS NOT NULL
      ON CONFLICT(resource_id) DO UPDATE SET current_version=excluded.current_version,manifest_ref=excluded.manifest_ref,updated_at=excluded.updated_at`,
      request.canvasId,Date.now(),request.hostnameStub,request.resourceId);
    await this.armNextAlarm();
  }

  async authorizationResourceFacts(input: {
    workspaceId: string; userId: string; resourceIds: string[];
    /** The reader's access class, which decides the Channels they read. */
    accessClass: "member" | "guest";
    includeReadMetadata?: boolean;
  }) {
    await this.initialized;
    const request = z.strictObject({
      workspaceId: WorkspaceIdSchema, userId: UserIdSchema, resourceIds: z.array(IdSchema),
      accessClass: z.enum(["member", "guest"]),
      includeReadMetadata: z.boolean().optional(),
    }).parse(input);
    this.assertWorkspace(request.workspaceId);
    // Only Canvas-owned outputs need the local editor/artifact predicate.
    // Other providers retain their existing resource authorization path.
    let artifactReader: WorkspaceRelationship | null = null;
    if (this.state.storage.sql.exec(`SELECT 1 FROM resources resource
      WHERE workspace_id=? AND provider='avalon_generated'
        AND id IN (SELECT value FROM json_each(?))
        AND (publication_parent_id IS NOT NULL OR EXISTS
          (SELECT 1 FROM canvas_artifacts WHERE resource_id=resource.id)) LIMIT 1`,
    request.workspaceId,JSON.stringify(request.resourceIds)).toArray().length) {
      artifactReader = await this.readRelationship(request.workspaceId,request.userId);
    }
    const locations = new AuthorizationStorage(this.state.storage);
    const coverage = this.authorizationCoverage();
    // Absence is evidence only as old as the oldest source observation, never today's projection read.
    const discoveryAt = this.state.storage.sql.exec<{ validated_at: number | null }>(
      'SELECT MIN(validated_at) AS validated_at FROM authorization_inventories').one().validated_at ?? Date.now();
    return request.resourceIds.map((resourceId) => {
      const row = this.state.storage.sql.exec<{
        provider: string; resource_type: string; uploaded_by_user_id: string | null;
        attachment_status: string | null; updated_at: string; connection_id: string | null; publication_parent_id: string | null;
      }>('SELECT provider, resource_type, uploaded_by_user_id, attachment_status, updated_at, connection_id, publication_parent_id FROM resources WHERE id = ? AND workspace_id = ?',
      resourceId, request.workspaceId).toArray()[0];
      const canvas = row?.provider === 'avalon_generated'
        ? resourceCanvasState(this.state.storage.sql, resourceId, row.publication_parent_id) : null;
      if (!row || canvas?.archived) {
        return { resourceId, exists: false as const, validatedAt: Date.now() };
      }
      const connection = row.connection_id ? this.state.storage.sql.exec<{ scope: string; owner_user_id: string | null; status: string }>(
        'SELECT scope, owner_user_id, status FROM connector_connections WHERE id = ?', row.connection_id,
      ).toArray()[0] : null;

      const ownerCanvasId = canvas?.ownerCanvasId;
      const canvasAccess = ownerCanvasId
        ? canvasArtifactAccessForReader(this.state.storage.sql, ownerCanvasId, artifactReader) : null;
      // Ambiguous legacy placements retain the attachment-based read policy.
      const owned = row.uploaded_by_user_id === request.userId;
      const placed = locations.locations(resourceId);
      // A merge once shared a resource with a Channel; Channels are retired
      // (plan step C-2), so none admits a reader through one now.
      const sharedThrough = null;
      // These rows are already local to the authority deciding the resource.
      // The caller discloses them only after composing the complete decision.
      const readMetadata = request.includeReadMetadata ? {
        placementAffinity: this.placementAffinity(),
        canEditArtifact: canvasAccess?.editor ?? null,
        resource: this.state.storage.sql.exec<Record<string, SqlStorageValue>>(`${RESOURCE_READ_PROJECTION_SQL}
          WHERE r.id = ? AND r.workspace_id = ?`, resourceId, request.workspaceId).one(),
        artifact: this.state.storage.sql.exec<{
          artifact_id: string; workstream_id: string; mode: string; stateful: number; hostname_stub: string | null;
        }>(`SELECT artifact_id, workstream_id, mode, stateful, hostname_stub FROM artifact_registry
          WHERE workspace_id = ? AND resource_id = ?`, request.workspaceId, resourceId).toArray()[0] ?? null,
      } : null;
      return { resourceId, exists: true as const, validatedAt: Date.now(), revision: row.updated_at, owned, sharedThrough, canvasAccess,
        connectionAllowed: !row.connection_id || Boolean(connection && connection.status !== 'disabled'
          && (connection.scope === 'workspace' || connection.owner_user_id === request.userId)),
        noteAllowed: row.provider !== 'avalon_note',
        draftAllowed: !isDraftUpload(row) || owned,
        requiresAttachment: requiresAttachment(row, owned),
        locations: placed.filter((location) => location.parentKind !== "space"), projectionComplete: coverage.complete, discoveryAt,
        readMetadata,
      };
    });
  }

  private async acceptSocket(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "websocket_upgrade_required" }, 426);
    }
    const identity = SocketIdentitySchema.safeParse({
      workspaceId: readRallyHeader(request.headers, RALLY_HEADERS.WORKSPACE_ID) ?? null,
      userId: readRallyHeader(request.headers, RALLY_HEADERS.USER_ID) ?? null,
      sessionId: readRallyHeader(request.headers, RALLY_HEADERS.SESSION_ID) ?? null,
      ticketId: readRallyHeader(request.headers, RALLY_HEADERS.SOCKET_TICKET_ID) ?? null,
      ticketExpiresAt: readRallyHeader(request.headers, RALLY_HEADERS.SOCKET_TICKET_EXPIRES_AT) ?? null,
      impersonatorUserId: readRallyHeader(request.headers, RALLY_HEADERS.SOCKET_IMPERSONATOR_ID),
      clientContract: readRallyHeader(request.headers, RALLY_HEADERS.SOCKET_CLIENT_CONTRACT),
    });
    if (!identity.success) return json({ error: "invalid_socket_identity" }, 400);

    const authority = await readWorkstreamAuthorityControl(this.env);
    if (!acceptsNewWorkstreamWork(authority) || authority.phase !== "durable_object_open") {
      return json({ error: "workstream_maintenance", phase: authority.phase }, 503);
    }
    const placementAffinity = readRallyHeader(request.headers, RALLY_HEADERS.PLACEMENT_AFFINITY) ?? null;
    if (!isWorkspacePlacementAffinityForRegion(this.env.AVALON_REGION, placementAffinity)) {
      return json({ error: "invalid_workspace_placement_affinity" }, 400);
    }
    this.ensureIdentity(identity.data.workspaceId, placementAffinity);
    if (!this.consumeSocketTicket(identity.data)) {
      return json({ error: "socket_ticket_replayed" }, 401);
    }
    const auth = await this.sessionAuth(identity.data);
    if (!auth) return json({ error: "session_revoked" }, 401);

    // The first-frame watch runs on the alarm, and a quiet workspace may have
    // none armed. Lowering-only, so a sooner wake reason keeps its slot. Armed
    // before the accept: a failure here must not leave an accepted socket that
    // no client holds, which the watch would later read as a silent one.
    const connectedAt = Date.now();
    await this.ensureAlarmNoLaterThan(connectedAt + this.socketFirstFrameDeadlineMs);
    const [client, server] = Object.values(new WebSocketPair());
    if (!client || !server) return json({ error: "websocket_unavailable" }, 500);
    const attachment: WorkspaceSocketAttachment = {
      ...identity.data,
      accessClass: auth.accessClass ?? "member",
      connectionId: uuidV7(),
      connectedAt: new Date(connectedAt).toISOString(),
      subscribed: false,
      firstFrameReported: false,
      lastWaterline: 0,
      presenceRevision: 0,
      applicationState: "background",
      foregroundWorkstreamId: null,
    };
    // Before the accept: an accepted socket without a row could never be counted once its client gave up.
    if (this.unheardLedger) {
      this.state.storage.sql.exec(
        `INSERT INTO workspace_socket_unheard (connection_id, accepted_at) VALUES (?, ?)`,
        attachment.connectionId,
        connectedAt,
      );
    }
    this.state.acceptWebSocket(server, [attachment.workspaceId, attachment.userId]);
    // Register the server end with the hibernation API before attaching the
    // state that handlers will recover after an isolate wake. Both operations
    // are synchronous, so no client event can interleave between them.
    server.serializeAttachment(attachment);
    this.logWorkspaceSocketHandshake(attachment, "accepted");
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Apply one directory effect a Channel published *about one of its
   * breakouts*.
   *
   * The Channel branch's structure against the breakout tables, and
   * deliberately none of the rest of it: a breakout has no resource links, no
   * attachment reservations, no watch registrations, no Terminal schedule of
   * its own (the Channel's row already carries the earliest of them) and no
   * sidebar row. What it has is a title, an activity time, a state and a
   * per-person read state, which is exactly what one line of a Space dashboard
   * is made of.
   *
   * The receipt is the Channel's existing one, keyed by the envelope's message
   * id, so a redelivery is a no-op through the same table that makes a
   * redelivered Channel projection one. A second receipt table would have been
   * a second thing to expire and a second way for the two to disagree about
   * whether a message had been seen.
   *
   * Returns whether the row moved, which is what decides whether the sockets
   * that can see this breakout's parent Channel are nudged. Nothing durable is
   * written outside the receipt's own transaction — there is no durable
   * dashboard signal at all.
   */

  /**
   * The automations a person's left sidebar lists: their own and the
   * workspace's, drafts included, never a room's.
   */
  /**
   * The Sidekick library a socket's sidebar carries. It is the Organization's
   * catalog rather than part of the Space/Channel/Breakout hierarchy, and its
   * routes are a member's, so a guest's socket carries none; a guest reaches a
   * Sidekick through the conversation it is attached to.
   */
  private sidekickLibrary(attachment: WorkspaceSocketAttachment): AutomationSummary[] {
    return viewerOf(attachment).accessClass === "member"
      ? this.listSidebarAutomations(attachment.workspaceId, attachment.userId)
      : [];
  }

  /** Whether {@link listSidebarAutomations} lists this Sidekick to this viewer, asked of its one row. */
  private sidekickListed(workspaceId: string, userId: string, automationId: string): boolean {
    return this.state.storage.sql.exec(
      `SELECT 1 FROM automation_directory directory
        WHERE directory.automation_id = ?3 AND ${SIDEBAR_SIDEKICK_LISTED_SQL} LIMIT 1`,
      userId, workspaceId, automationId,
    ).toArray().length > 0;
  }

  private listSidebarAutomations(workspaceId: string, userId: string, limit = SIDEBAR_LIST_LIMIT): AutomationSummary[] {
    // The viewer's own Sidekicks, the Organization's, and those shared with
    // them, each with what they have not read in its shared conversation.
    const rows = this.state.storage.sql.exec<AutomationDirectoryRow & { shared_with_user_ids: string; unread: number; needs_input: number;
      run_state: "working" | "needs_input" | null; pending_question: string | null; running: number; last_run_at: number | null;
      trigger_kinds: string | null; schedule_time_zone: string | null;
      pinned_position: number | null }>(
      `SELECT directory.automation_id, directory.loadable, directory.appearance_json, directory.lifecycle,
              directory.scope, directory.title, directory.description,
              directory.next_run_at, directory.projected_at, ${AUTOMATION_AUDIENCE_SQL}, ${AUTOMATION_VIEWER_SQL},
              ${AUTOMATION_RUN_STATE_SQL}, ${AUTOMATION_RUNNING_SQL}, ${AUTOMATION_TRIGGER_KINDS_SQL}, ${AUTOMATION_SCHEDULE_TIME_ZONE_SQL},
              -- When the newest run started, as the library read says it: a
              -- run waiting on input dates its row by when it began, not by
              -- the last time the Sidekick's definition moved.
              (SELECT MAX(created_at) FROM sidekick_runs WHERE sidekick_id = directory.automation_id) AS last_run_at,
              pin.position AS pinned_position
         FROM automation_directory directory
         ${AUTOMATION_VIEWER_JOINS}
         ${AUTOMATION_RUN_STATE_JOINS}
         LEFT JOIN workspace_pins pin ON pin.user_id = ?1 AND pin.item_kind = 'sidekick' AND pin.item_id = directory.automation_id
        WHERE ${SIDEBAR_SIDEKICK_LISTED_SQL}
        ORDER BY directory.title COLLATE NOCASE, directory.automation_id
        LIMIT ?3`,
      userId,
      workspaceId,
      limit,
    ).toArray();
    // Only a member is sent this list. Their role is not read: an owner's
    // reach into every Canvas is for managing one, not for listing it here.
    const canvases = canvasesAttachedTo(this.state.storage.sql, { userId, actorRole: "member" }, rows.map((row) => row.automation_id), canvasAppearanceReporter(this.env));
    return rows.map((row) => ({ ...automationSummary(row, this.invalidAppearanceReporter(workspaceId)),
      pinnedPosition: row.pinned_position, attachedCanvases: canvases.get(row.automation_id) ?? [] }));
  }

  /**
   * The whole sidebar for one viewer: the Sidekick and Canvas lists, from local
   * reads with no `await` between them, so it is one consistent snapshot rather
   * than two answers a concurrent write could land between.
   */
  private sidebarPayload(attachment: WorkspaceSocketAttachment): WorkspaceSidebar {
    return WorkspaceSidebarSchema.parse({
      automations: {
        waterline: this.sidebarListWaterline("automations"),
        items: this.sidekickLibrary(attachment),
      },
      canvases: { waterline: this.canvasListWaterline(), items: this.canvasList(attachment) },
      activity: { waterline: this.activityListWaterline(), ...this.activityList(attachment) },
    });
  }

  private sidebarListWaterline(list: SidebarList): number {
    return this.state.storage.sql.exec<{ waterline: number }>(
      `SELECT waterline FROM workspace_sidebar_list_state WHERE list = ?`,
      list,
    ).one().waterline;
  }

  /**
   * Send the Sidekick list what moved since it was last sent: every socket for
   * a change to a Sidekick's row, or only the sockets of the people whose read
   * of a shared conversation moved.
   */
  private publishSidekickList(): void {
    if (this.sidekickDirectoryMoved) {
      this.sidekickDirectoryMoved = false;
      this.sidekickReadersMoved.clear();
      this.publishSidebarList("automations");
    } else if (this.sidekickReadersMoved.size > 0) {
      const readers = new Set(this.sidekickReadersMoved);
      this.sidekickReadersMoved.clear();
      this.publishSidebarList("automations", readers);
    }
  }

  /**
   * Re-send one sidebar list to every subscribed socket, per viewer.
   *
   * Read once per socket rather than once per workspace because the list is
   * scoped — a personal automation belongs to its owner, and sending
   * one reader's list to another would leak it.
   *
   * The event carries the list's waterline, read once here so every socket is
   * told the same version of the same read. Transport ordering is not relied on
   * for that: `WorkspaceSidebarListEventSchema` carries the number because the
   * connect payload sends these lists too, and two producers cannot be ordered
   * by one of their transports.
   */
  private publishSidebarList(list: SidebarList, onlyUserIds?: ReadonlySet<string>): void {
    const occurredAt = new Date().toISOString();
    const waterline = this.sidebarListWaterline(list);
    // No authorization re-check on the way out. An open socket is closed by the
    // access-revocation queue, never by a publisher asking again — see
    // `docs/access-revocation.md`, which names that as the mechanism it
    // replaced and asks for it not to come back.
    for (const socket of this.state.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment?.subscribed || (onlyUserIds && !onlyUserIds.has(attachment.userId))) continue;
      const page = { items: this.sidekickLibrary(attachment) };
      try {
        socket.send(JSON.stringify(WorkspaceSidebarListEventSchema.parse({
          type: "workspace_sidebar_list",
          occurredAt,
          list,
          waterline,
          ...page,
        })));
      } catch {
        // Hibernation owns close cleanup, and a reconnect asks for the whole
        // sidebar again, so a socket that missed this list is not left stale.
      }
    }
  }

  private async activeWorkspaceMember(workspaceId: string, userId: string): Promise<boolean> {
    return (await this.readRelationship(workspaceId, userId))?.status === "active";
  }

  /**
   * Delete one page of processed connector event bodies past retention, on
   * the alarm rather than inside each ingest, so ingest stays short and an
   * Organization that stops receiving events still ages its old ones out.
   * Pending, processing and failed rows are never deleted.
   * Inclusive, to match the `connector_event_reap` lane
   * (`received_at + retention <= now`).
   */
  private reapExpiredConnectorEvents(now: number): void {
    this.state.storage.sql.exec(
      `DELETE FROM workspace_connector_events
        WHERE event_id IN (
          SELECT event_id FROM workspace_connector_events
           WHERE processing_status = 'processed' AND received_at <= ?
           ORDER BY received_at, event_sequence LIMIT ?
        )`,
      now - CONNECTOR_EVENT_BODY_RETENTION_MS,
      CONNECTOR_EVENT_REAP_PAGE,
    );
  }

  private assertWorkspace(workspaceId: string): void {
    if (this.workspaceId() !== workspaceId) throw new Error("workspace_object_identity_mismatch");
  }

  private ensureIdentity(
    workspaceId: string,
    placementAffinity: WorkspacePlacementAffinity,
  ): void {
    const existing = this.workspaceId();
    if (existing && existing !== workspaceId) throw new Error("workspace_object_identity_mismatch");
    const existingAffinity = this.placementAffinity();
    if (existing) {
      if (existingAffinity !== placementAffinity) {
        throw new Error("workspace_object_placement_affinity_mismatch");
      }
      return;
    }
    const now = Date.now();
    this.state.storage.sql.exec(
      `INSERT INTO workspace_identity
       (id, workspace_id, region, placement_affinity, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      workspaceId,
      this.env.AVALON_REGION,
      placementAffinity,
      now,
      now,
    );
  }

  private workspaceId(): string | null {
    return this.state.storage.sql.exec<{ workspace_id: string }>(
      `SELECT workspace_id FROM workspace_identity WHERE id = 1`,
    ).toArray()[0]?.workspace_id ?? null;
  }

  /**
   * This object's own name in `WORKSPACE_DOS`, or `null` before it has one.
   *
   * Memoized because a workspace identity is written once and never changes,
   * and because this is read on every name resolution the object performs.
   */
  private selfObjectName(): string | null {
    if (this.objectName !== null) return this.objectName;
    let workspaceId: string | null;
    try {
      workspaceId = this.workspaceId();
    } catch {
      // First wake: the identity table does not exist until the constructor's
      // migrations have run, and nothing can address this object by name yet.
      return null;
    }
    if (workspaceId === null) return null;
    this.objectName = workspaceDOName(this.env.AVALON_REGION, asWorkspaceId(workspaceId));
    return this.objectName;
  }

  private placementAffinity(): WorkspacePlacementAffinity | null {
    const value = this.state.storage.sql.exec<{ placement_affinity: string | null }>(
      `SELECT placement_affinity FROM workspace_identity WHERE id = 1`,
    ).toArray()[0]?.placement_affinity;
    return isWorkspacePlacementAffinityForRegion(this.env.AVALON_REGION, value) ? value : null;
  }

  private latestSyncWaterline(): number {
    return this.state.storage.sql.exec<{ waterline: number }>(
      `SELECT COALESCE(MAX(waterline), 0) AS waterline FROM workspace_sync_events`,
    ).one().waterline;
  }

  private async subscribe(
    socket: WebSocket,
    attachment: WorkspaceSocketAttachment,
    afterWaterline: number,
    diagnosticAttemptId?: string,
  ): Promise<void> {
    // Resolved before anything else is read. This is the subscribe's one
    // await, and a write landing during it publishes only to sockets already
    // marked subscribed, which this one is not until the answer is sent: a
    // sidebar or a sync log read before the await would answer with what the
    // write replaced, and nothing would ever send this socket the change.
    // From here to the attachment write below is synchronous, so the answer
    // and the first push this socket can receive are read from one ledger.
    const featureFlags = await resolveClientFeatureFlagsForSubject(this.env, {
        userId: attachment.userId,
        workspaceId: attachment.workspaceId,
    });
    this.logWorkspaceSocketHandshake(attachment, "flags_resolved", diagnosticAttemptId);
    const latest = this.latestSyncWaterline();
    const earliest = this.state.storage.sql.exec<{ waterline: number | null }>(
      `SELECT MIN(waterline) AS waterline FROM workspace_sync_events`,
    ).one().waterline;
    // Built once and attached to whichever event this subscribe answers with.
    // Every branch carries it, including the resume where no topic moved: a
    // push can have been missed while the socket was away — a scheduled
    // automation advancing its next run publishes no topic at all — and the
    // client's per-list comparison makes a resume that missed nothing free to
    // ignore.
    const sidebar = this.sidebarPayload(attachment);
    this.logWorkspaceSocketHandshake(attachment, "sidebar_built", diagnosticAttemptId);
    const viewerPreferences = this.readMemberPreferences(attachment.userId);
    let events: WorkspaceSocketSyncEvent[];
    if (afterWaterline === 0) {
      events = [{
        type: "workspace_sync",
        eventId: uuidV7(),
        waterline: latest,
        occurredAt: new Date().toISOString(),
        topics: [...WORKSPACE_SYNC_TOPICS],
        reason: "initial",
        sidebar,
      }];
    } else if (afterWaterline > latest || (earliest !== null && afterWaterline < earliest - 1)) {
      events = [{
        type: "workspace_sync",
        eventId: uuidV7(),
        waterline: latest,
        occurredAt: new Date().toISOString(),
        topics: [...WORKSPACE_SYNC_TOPICS],
        reason: "history_unavailable",
        sidebar,
      }];
    } else {
      // An event with an audience replays only to it, as it was sent only to it.
      const rows = this.state.storage.sql.exec<{
        waterline: number;
        event_id: string;
        topics_json: string;
        occurred_at: number;
      }>(
        `SELECT waterline, event_id, topics_json, occurred_at FROM workspace_sync_events
          WHERE waterline > ?
            AND (audience_json IS NULL
                 OR EXISTS (SELECT 1 FROM json_each(audience_json) WHERE value = ?))
          ORDER BY waterline`,
        afterWaterline,
        attachment.userId,
      ).toArray();
      const newest = rows.at(-1);
      const changedTopics = new Set<WorkspaceSyncTopic>();
      for (const row of rows) {
        const stored: unknown = JSON.parse(row.topics_json);
        const retired = retiredSyncTopics(stored);
        if (retired.length > 0) {
          logInfo(this.env, "workspace_sync_retired_topics_dropped", {
            workspace_id: attachment.workspaceId, waterline: row.waterline, source: "sync_event", topics: retired,
          });
        }
        for (const topic of StoredSyncTopicsSchema.parse(stored)) {
          changedTopics.add(topic);
        }
      }
      events = [WorkspaceSocketSyncEventSchema.parse(newest ? {
        type: "workspace_sync",
        eventId: newest.event_id,
        // The log's waterline, not this person's newest event's: events for
        // other people after it are skipped, not pending, and a cursor left
        // behind them would fall out of the pruning window and cost a
        // `history_unavailable` refetch of everything.
        waterline: latest,
        occurredAt: new Date(newest.occurred_at).toISOString(),
        topics: WORKSPACE_SYNC_TOPICS.filter((topic) => changedTopics.has(topic)),
        reason: "change",
        sidebar,
      } : {
        // Nothing to report, which is not the same as nothing to send.
        type: "workspace_sync",
        eventId: uuidV7(),
        waterline: latest,
        occurredAt: new Date().toISOString(),
        topics: [],
        reason: "resume",
        sidebar,
      })];
    }
    for (const event of events) {
      socket.send(JSON.stringify(WorkspaceSocketSyncEventSchema.parse({
        ...event, conversationViews: true, featureFlags, viewerPreferences,
      })));
    }
    this.logWorkspaceSocketHandshake(attachment, "sync_sent", diagnosticAttemptId);
    // The person's Canvases from their other Organizations, built by the
    // Worker and relayed back after this answer, never ahead of it. A support
    // session asks for none: they may span Organizations its grant does not.
    if (!attachment.impersonatorUserId) {
      this.state.waitUntil(this.env.ACTIVITY_QUEUE.send({
        kind: "shared_canvases_refresh", region: this.env.AVALON_REGION, workspaceId: asWorkspaceId(attachment.workspaceId),
        userId: asUserId(attachment.userId), scope: "this",
      } satisfies SharedCanvasesRefreshMessage).catch((error: unknown) => logWarn(this.env, "shared_canvases_refresh_unsent", {
        workspace_id: attachment.workspaceId, user_id: attachment.userId, code: diagnosticErrorCode(error, "shared_canvases_refresh_unsent"),
      })));
    }
    socket.serializeAttachment({
      ...attachment,
      subscribed: true,
      lastWaterline: events.at(-1)?.waterline ?? Math.max(afterWaterline, latest),
    });
  }

  private logWorkspaceSocketHandshake(
    attachment: WorkspaceSocketAttachment,
    phase: "accepted" | "frame_received" | "subscribe_received" | "subscribe_authorized" | "sidebar_built" | "flags_resolved" | "sync_sent",
    diagnosticAttemptId?: string,
  ): void {
    logInfo(this.env, "workspace_socket_handshake", {
      phase,
      workspace_id: attachment.workspaceId,
      user_id: attachment.userId,
      connection_id: attachment.connectionId,
      ...(diagnosticAttemptId ? { diagnostic_attempt_id: diagnosticAttemptId } : {}),
    });
  }

  private consumeSocketTicket(identity: SocketIdentity): boolean {
    // Ticket claims carry epoch seconds; object SQL stores unix-ms
    // (data-model invariant 7), so convert once at this boundary.
    const now = Date.now();
    const expiresAtMs = identity.ticketExpiresAt * 1_000;
    if (expiresAtMs <= now) return false;
    return this.state.storage.transactionSync(() => {
      this.state.storage.sql.exec(
        `DELETE FROM workspace_socket_ticket_receipts WHERE expires_at < ?`,
        now - 300_000,
      );
      const inserted = this.state.storage.sql.exec<{ ticket_id: string }>(
        `INSERT OR IGNORE INTO workspace_socket_ticket_receipts
           (ticket_id, user_id, expires_at, consumed_at)
         VALUES (?, ?, ?, ?)
         RETURNING ticket_id`,
        identity.ticketId,
        identity.userId,
        expiresAtMs,
        now,
      );
      return inserted.toArray().length === 1;
    });
  }

  /**
   * The authorization question every admission and every inbound command asks.
   *
   * Asked on the way in, never on the way out: a socket that is already open is
   * closed by the access-revocation queue rather than by this being re-asked.
   * See `docs/access-revocation.md`.
   */
  private async sessionAuth(identity: Pick<SocketIdentity, "sessionId" | "userId" | "workspaceId">): Promise<AuthContext | null> {
    const role = this.env.APP_ENV === "development"
      && this.env.RALLY_DEV_AUTH === "true"
      && identity.sessionId === "development"
      ? await this.env.DB.prepare(
        `SELECT member.role, member.access_class
           FROM workspace_members member
           JOIN workspaces workspace ON workspace.id = member.workspace_id
          WHERE member.workspace_id = ? AND member.user_id = ?
            AND member.status = 'active' AND workspace.region = ?
            AND workspace.abandoned_at IS NULL`,
      ).bind(identity.workspaceId, identity.userId, this.env.AVALON_REGION)
        .first<WorkspaceAuthRoleRow>()
      : await this.env.DB.prepare(
        // The workspace surrogate rides this query rather than being looked
        // up: a command socket authorizes itself on every frame anyway, and
        // `workspaces` is already joined. The person surrogate is not fetched
        // here — see `docs/performance-tracing.md` for where it comes from.
        `SELECT member.role, member.access_class, workspace.analytics_workspace_id
           FROM sessions session
           JOIN workspace_members member
             ON member.workspace_id = session.workspace_id
            AND member.user_id = session.user_id AND member.incarnation = session.workspace_incarnation
            AND member.status = 'active'
           JOIN workspaces workspace ON workspace.id = session.workspace_id
          WHERE session.id = ? AND session.user_id = ? AND session.workspace_id = ?
            AND session.region = ? AND session.revoked_at IS NULL
            AND session.expires_at > ? AND workspace.region = ?
            AND workspace.abandoned_at IS NULL`,
      ).bind(
        identity.sessionId,
        identity.userId,
        identity.workspaceId,
        this.env.AVALON_REGION,
        new Date().toISOString(),
        this.env.AVALON_REGION,
      ).first<WorkspaceAuthRoleRow>();
    if (role) await this.readRelationship(identity.workspaceId, identity.userId);
    return role ? {
      sessionId: identity.sessionId,
      userId: identity.userId,
      workspaceId: identity.workspaceId,
      region: this.env.AVALON_REGION,
      role: role.role,
      // Read as `member` when absent rather than as `guest`: the column is
      // `NOT NULL DEFAULT 'member'` in D1 and is left out only by the
      // development query above, so the other reading would hide every Space
      // from a developer's own sidebar.
      accessClass: role.access_class ?? "member",
      analyticsWorkspaceId: role.analytics_workspace_id ?? null,
    } : null;
  }

  /**
   * Close this workspace and record what closing it has to reach.
   *
   * Order is the whole point. The enumeration happens first, while the
   * directories still answer, and the tombstone lands in the same call — so
   * there is no window in which a caller writes into a workspace that is half
   * closed, and no second pass that reads an empty directory and concludes
   * there was nothing to retire.
   *
   * Idempotent by the same table. A resumed operation re-enters here and gets
   * the graph the first pass recorded, receipts included, rather than a fresh
   * and emptier one.
   */
  async beginWorkspaceRetirement(input: {
    retiredAt: number;
    operationId: string;
    actorUserId: string | null;
    reason: string;
    impersonationRevocation?: { workspaceId: string; authorityBasis: string };
  }): Promise<{ nodes: RetirementGraphNode[] }> {
    await this.initialized;
    const sql = this.state.storage.sql;
    // `INSERT OR IGNORE` rather than a replace: a node already receipted keeps
    // its receipt, so resuming never un-retires what the last pass finished.
    this.state.storage.transactionSync(() => {
      const now = Date.now();
      // A Canvas's Chat is its own conversation object, closed with its Canvas.
      for (const { canvas_id: canvasId } of sql.exec<{ canvas_id: string }>("SELECT canvas_id FROM canvas_directory").toArray()) {
        sql.exec(
          `INSERT OR IGNORE INTO workspace_retirement_graph
             (parent_kind, parent_id, recorded_at, retired_at)
           VALUES ('canvas', ?, ?, NULL)`,
          canvasId,
          now,
        );
      }
      for (const row of sql.exec<{ automation_id: string }>(
        "SELECT automation_id FROM automation_directory",
      ).toArray()) {
        sql.exec(
          `INSERT OR IGNORE INTO workspace_retirement_graph
             (parent_kind, parent_id, recorded_at, retired_at)
           VALUES ('automation', ?, ?, NULL)`,
          row.automation_id,
          now,
        );
      }
    });
    if (input.impersonationRevocation) {
      this.assertWorkspace(input.impersonationRevocation.workspaceId);
      new WorkspaceImpersonationStorage(this.state.storage).revoke({
        workspaceId: input.impersonationRevocation.workspaceId,
        authorityBasis: input.impersonationRevocation.authorityBasis,
        now: new Date(input.retiredAt).toISOString(),
      });
    }
    await this.retireObject(input);
    return { nodes: this.retirementGraphNodes() };
  }

  /** One descendant confirmed retired. Terminal: a replay does not reopen it. */
  async recordRetiredNode(input: RetirementGraphNode): Promise<{ remaining: number; complete: boolean }> {
    await this.initialized;
    this.state.storage.sql.exec(
      `UPDATE workspace_retirement_graph
          SET retired_at = ?
        WHERE parent_kind = ? AND parent_id = ? AND retired_at IS NULL`,
      Date.now(),
      input.parentKind,
      input.parentId,
    );
    return this.retirementProgress();
  }

  /**
   * One conversation confirmed retired. Terminal and idempotent. It only lets
   * a later pass skip the child; the parent's receipt still decides completion.
   */
  async recordRetiredChild(input: { parentId: string; substreamId: string }): Promise<void> {
    await this.initialized;
    this.state.storage.sql.exec(
      `INSERT OR IGNORE INTO workspace_retirement_children (parent_id, substream_id, retired_at)
       VALUES (?, ?, ?)`,
      input.parentId,
      input.substreamId,
      Date.now(),
    );
  }

  /**
   * What the walk has left.
   *
   * Read after the tombstone, which is why it is permitted: an operator asking
   * why a retirement is stuck, and the walk itself deciding whether to keep
   * going, both need an answer from an object that refuses everything else.
   */
  async workspaceRetirementProgress(): Promise<{
    remaining: number;
    complete: boolean;
    nodes: (RetirementGraphNode & { retired: boolean })[];
  }> {
    await this.initialized;
    const progress = this.retirementProgress();
    const nodes = this.state.storage.sql.exec<{
      parent_kind: RetirementParentKind;
      parent_id: string;
      retired_at: number | null;
    }>(
      `SELECT parent_kind, parent_id, retired_at FROM workspace_retirement_graph
        ORDER BY parent_kind, parent_id`,
    ).toArray();
    return {
      ...progress,
      nodes: nodes.map((node) => ({
        parentKind: node.parent_kind,
        parentId: node.parent_id,
        retired: node.retired_at !== null,
      })),
    };
  }

  private retirementGraphNodes(): RetirementGraphNode[] {
    return this.state.storage.sql.exec<{
      parent_kind: RetirementParentKind;
      parent_id: string;
    }>(
      `SELECT parent_kind, parent_id FROM workspace_retirement_graph
        ORDER BY parent_kind, parent_id`,
    ).toArray().map((row) => ({ parentKind: row.parent_kind, parentId: row.parent_id }));
  }

  private retirementProgress(): { remaining: number; complete: boolean } {
    const rows = this.state.storage.sql.exec<{ remaining: number; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE retired_at IS NULL) AS remaining,
              COUNT(*) AS total
         FROM workspace_retirement_graph`,
    ).toArray();
    const remaining = rows[0]?.remaining ?? 0;
    // Completeness is "this workspace was enumerated and nothing is left", and
    // the tombstone is what says the enumeration happened —
    // `beginWorkspaceRetirement` writes it in the same call that records the
    // graph. Reading it from the row count instead confused "nothing recorded
    // yet" with "nothing to record", so a workspace with no work streams and
    // no automations reported incomplete on the first pass and on every pass
    // after it.
    const enumerated = readObjectRetirement(this.state.storage.sql) !== null;
    return { remaining, complete: enumerated && remaining === 0 };
  }

}

applyRetirementGate(WorkspaceDO, {
  permit: [
    // Retirement's own walk. These read and write the recorded graph, which
    // only exists to be usable once the tombstone has closed everything else,
    // so refusing them would leave the walk unable to find its descendants or
    // report that it had reached them.
    // Only the entry points. A permit carries the whole call beneath it, so the
    // private helpers these reach need no entry of their own.
    "beginWorkspaceRetirement",
    "recordRetiredNode",
    "recordRetiredChild",
    "workspaceRetirementProgress",
    // The walk's read of a hosted parent's children. The parent is closed
    // with this object; its conversations are still separate objects the walk
    // has to find and close.
    "childrenForRetirement",
    // `archive_sidekick`, for the Sidekicks a closed Organization still lists.
    // It writes only this object's own storage; `docs/workspace-retirement.md`
    // says what has to stay true for that.
    "sidekickRemove",
  ],
  drop: {
    // A conversation's effects for a hosted parent, handed to the Queue before
    // the tombstone landed. Acknowledged as the legacy parents did, so the
    // message stops redelivering an effect nothing will apply.
    // It names no notification intent, so the consumer delivers nothing.
    receiveChildEffects: ([input]) => ({ accepted: droppedEnvelopeReceipts(input) }),
    // An HTTP door refuses in the protocol it speaks rather than by throwing,
    // so a caller reads a status instead of a 500 it has to guess about.
    fetch: () => retiredObjectResponse(),
    // Hibernated socket callbacks. The socket is already dead to the product;
    // throwing here would only turn a quiet close into an error nobody reads.
    webSocketMessage: () => Promise.resolve(),
    webSocketClose: () => Promise.resolve(),
    webSocketError: () => Promise.resolve(),
    // The platform retries an alarm that throws. A retired object answers the
    // wake by doing nothing and arming nothing, which is what quiet means.
    alarm: () => Promise.resolve(),
  },
});

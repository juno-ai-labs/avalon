import {
  asAutomationId,
  asHarnessRunId,
  asSubstreamId,
  asUserId,
  asWorkspaceId,
} from "@rally/contracts";

import type { SidekickRunProvisionQueueMessage } from "../durable-objects/automation-do-protocol";
import type { SidekickRunProvisioning } from "../durable-objects/hosted-sidekick";
import { substreamLoopId, workspaceDOName } from "../durable-objects/names";
import type { Env } from "../env";
import { durableObjectStubForWorkspace } from "../lib/durable-object-namespace";
import type { PendingInputAttachmentDescriptor } from "../durable-objects/workstream-transcript-storage";
import { resourceLinkDescriptor } from "../durable-objects/resource-link-descriptor";
import { uuidV7 } from "../lib/uuid-v7";
import { createHarnessRunObjectPort } from "../runtime/harness-run-port";
import { createMessageObjectPort } from "../runtime/message-port";
import { automationModelOverride, scheduledWorkstreamModel } from "./agent-model-flags";
import { activateWorkstreamLoop } from "./integrations";
import { refreshMemoryDigestCopy } from "./memory-digest-service";
import { readSidekickEventContent } from "./sidekick-event-content";
import { logInfo } from "../observability/logger";

import { bootstrapConversationChildRuntime, provisionWorkstreamObject } from "./workstream-runtime-database";
import { openingWithEventContent } from "@rally/prompts/api/sidekick-event-content";

/**
 * The files an app sent with its task (`send({ files })`), attached to the
 * opening as a chat message's are, so the model sees them on the run's first
 * turn and the conversation lists them. A file deleted since is left out;
 * the opening's text still names it.
 */
async function openingAttachments(
  describe: (resourceIds: string[]) => Promise<{ items: Record<string, unknown>[] }>,
  structuredContent: Record<string, unknown>,
): Promise<PendingInputAttachmentDescriptor[]> {
  const files = structuredContent.kind === "artifact_invocation" && Array.isArray(structuredContent.files)
    ? structuredContent.files as { id: string }[] : [];
  if (files.length === 0) return [];
  const { items } = await describe(files.map((file) => file.id));
  const now = Date.now();
  return files.flatMap(({ id }) => {
    const row = items.find((item) => String(item.id) === id);
    return row ? [{ resourceId: id, resourceJson: JSON.stringify(resourceLinkDescriptor(row)) }] : [];
  }).map((attachment, position) => ({
    ...attachment, position,
    attachmentJson: JSON.stringify({ attachedAt: new Date(now).toISOString() }),
    attachedByUserId: null, watchEnabled: false, relationshipType: "message_attachment",
    attachedAt: now, updatedAt: now,
  }));
}

/**
 * Open a hosted Sidekick's run conversation and start its loop.
 *
 * The Organization object hands each pending run here on the activity Queue
 * rather than awaiting it from its own alarm, where one slow cold conversation
 * would hold every other alarm job behind it. Every step is idempotent, so a
 * redelivery or a re-send resumes rather than provisioning twice: the child
 * bootstrap and provision are replays on an opened object, the run admission
 * answers `exists`, and the loop activation keys its receipt on the run. The
 * last step tells the Organization the run is running, which settles the entry
 * that sent this. See `HostedSidekick.startRun`.
 */
export async function provisionSidekickRun(env: Env, message: SidekickRunProvisionQueueMessage): Promise<void> {
  const workspaceId = asWorkspaceId(message.workspaceId);
  const workspace = await durableObjectStubForWorkspace(env, env.WORKSPACE_DOS, workspaceId,
    workspaceDOName(env.AVALON_REGION, workspaceId));
  const address = { workspaceId, automationId: message.automationId, runId: message.runId };
  // Typed here: the run definition's shape is opaque to the RPC type mapping.
  const run = await workspace.sidekickRunProvisioning(address) as SidekickRunProvisioning | null;
  // No longer pending: provisioned already, or stopped by a pause.
  if (!run) return;
  const { definition } = run;
  const now = Date.now();
  await bootstrapConversationChildRuntime(env, run.workspaceId, "automation", run.automationId, run.runId);
  await provisionWorkstreamObject(env, {
    workspaceId: run.workspaceId,
    workstreamId: run.automationId,
    substreamId: run.runId,
    title: definition.definition.name,
    objective: definition.definition.instructions,
    // A run is nested implementation detail, not a room: it admits only the
    // person it runs as, and nobody when it runs as the Sidekick itself. Who
    // reads it is the Sidekick's audience either way, decided by its parent.
    scope: "personal",
    createdByUserId: run.runAsUserId,
    participantUserIds: run.runAsUserId ? [run.runAsUserId] : [],
    harnessStatus: "scheduled",
    systemKind: null,
    modelOverride: run.modelOverride,
    now,
  });
  // Every run is a new conversation with no digest copy of its own, and the
  // copy is otherwise written only after a run settles: read it now so the
  // first activation starts with the Sidekick's facts. Never throws.
  await refreshMemoryDigestCopy(
    env,
    { workspaceId: run.workspaceId, parentKind: "automation", parentId: run.automationId, substreamId: run.runId },
    { kind: "sidekick", automationId: run.automationId },
  );
  let triggerMessageId: string | null = null;
  if (definition.opening) {
    // What the event is about, read with the connection it came from, so the
    // run says what a message said without holding that account's tools. The
    // append below lands once on the run's key, so a redelivery that reads
    // again changes nothing.
    const content = run.eventContent
      // No deadline of its own: the read is one provider call inside a Queue
      // delivery, bounded by what bounds every other call that delivery makes.
      ? await readSidekickEventContent(env, { workspaceId: run.workspaceId, request: run.eventContent }, new AbortController().signal)
      : { outcome: "none" as const };
    if (content.outcome !== "none") {
      logInfo(env, "sidekick_run_event_content", {
        workspace_id: run.workspaceId, automation_id: run.automationId, run_id: run.runId,
        connector_type: run.eventContent?.connectorType, outcome: content.outcome,
        ...(content.outcome === "unavailable" ? { code: content.code } : { truncated: content.truncated }),
      });
    }
    const appended = await createMessageObjectPort(env, run.workspaceId, run.automationId, undefined, run.runId)
      .appendMessage({
        messageId: uuidV7(Date.now()),
        clientMessageId: `automation-opening:${run.runId}`,
        authorType: "system",
        authorUserId: null,
        externalActorJson: null,
        messageType: "system",
        text: openingWithEventContent(definition.opening.textContent, content, run.runId),
        structuredContentJson: JSON.stringify(definition.opening.structuredContent),
        producedByRunId: null,
        now: Date.now(),
        attachments: await openingAttachments((resourceIds) => workspace.resourceDescriptors({
          workspaceId, resourceIds, draftUploadedByUserId: null,
        }), definition.opening.structuredContent),
      });
    triggerMessageId = appended.messageId;
  }
  const pinned = automationModelOverride(env, run.modelOverride, {
    workspaceId: run.workspaceId,
    automationId: run.automationId,
  });
  const model = pinned ?? await scheduledWorkstreamModel(env, {
    workspaceId: run.workspaceId,
    workstreamId: run.automationId,
  }, "sidekick_run");
  const runs = createHarnessRunObjectPort(env, run.workspaceId, run.automationId, undefined, run.runId);
  // With no delegate behind it a run acts as the Sidekick itself, under the
  // Organization's authority: its connections and the Sidekick's own reach.
  const executionPrincipal = run.runAsUserId
    ? { type: "user" as const, userId: asUserId(run.runAsUserId) }
    : { type: "workspace" as const, workspaceId };
  if (!await runs.run({ runId: run.harnessRunId })) {
    await runs.admitRun({
      runId: run.harnessRunId,
      origin: "automation_run",
      executionPrincipalJson: JSON.stringify(executionPrincipal),
      status: "admitted",
      startedAt: null,
      model,
      triggerPartId: null,
      parentRunId: null,
      expectedLatestRunId: null,
      now: Date.now(),
    });
  }
  await activateWorkstreamLoop(env, {
    region: run.region,
    workspaceId,
    parentKind: "automation",
    parentId: run.automationId,
    substreamId: asSubstreamId(run.runId),
    loopId: substreamLoopId(run.automationId, asSubstreamId(run.runId)),
    harnessRunId: asHarnessRunId(run.harnessRunId),
    triggerMessageId,
    activityId: null,
    automationRun: {
      schemaVersion: 1,
      automationId: asAutomationId(run.automationId),
      runId: run.runId,
      definitionRevision: run.definitionRevision,
      trigger: definition.trigger,
    },
    executionPrincipal,
    reason: definition.trigger.kind,
  });
  await workspace.sidekickRunProvisioned(address);
}

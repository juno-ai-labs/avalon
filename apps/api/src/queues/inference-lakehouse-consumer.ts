import { configuredRegions } from "@rally/contracts/regions";
import type { Env } from "../env";
import { sha256 } from "../lib/crypto";
import { logStructuredEvent } from "../observability/logger";
import {
  InferenceLakehousePointerSchema,
  InferenceLakehouseRecordSchema,
  type InferenceLakehouseRecord,
} from "../services/inference-lakehouse";
import { queueRetryDelaySeconds } from "./retry-backoff";

export const INFERENCE_LAKEHOUSE_QUEUE_NAMES = new Set(configuredRegions.map((region) => `avalon-${region}-inference-lakehouse`));

/**
 * The Pipeline binding refuses any single record above 1 MB
 * (`CF_PIPELINE_MESSAGE_TOO_LARGE`); every row is sent alone, so this binds.
 */
export const PIPELINE_MESSAGE_BYTES = 1_000_000;

export function isInferenceLakehouseQueue(queue: string): boolean {
  return INFERENCE_LAKEHOUSE_QUEUE_NAMES.has(queue);
}

function overflowRecord(
  record: InferenceLakehouseRecord,
  pointer: ReturnType<typeof InferenceLakehousePointerSchema.parse>,
): InferenceLakehouseRecord {
  const queryable = { ...record };
  delete queryable.request;
  delete queryable.response;
  return {
    ...queryable,
    payload_object_key: pointer.objectKey,
    payload_sha256: pointer.payloadSha256,
    payload_bytes: pointer.payloadBytes,
    metadata: {
      ...record.metadata,
      overflow: {
        reason: "pipeline_message_limit",
        maximumBytes: PIPELINE_MESSAGE_BYTES,
        fullRecordAvailableInRegionalR2: true,
      },
    },
  };
}

export class RetiredMeetingInference extends Error {
  constructor() { super("meeting_notes_retired"); }
}

export function retiredMeetingInferenceKey(eventId: string): string {
  return `retired-meeting-inference/${eventId}`;
}

export async function deliverInferenceLakehousePointer(
  env: Pick<Env, "AVALON_REGION" | "PAYLOADS" | "INFERENCE_LAKEHOUSE">,
  body: unknown,
): Promise<{ overflow: boolean; record: InferenceLakehouseRecord }> {
  const pointer = InferenceLakehousePointerSchema.parse(body);
  if (pointer.region !== env.AVALON_REGION) {
    throw new Error(`inference_lakehouse_pointer_misrouted:${pointer.region}:${env.AVALON_REGION}`);
  }
  if (!env.INFERENCE_LAKEHOUSE) throw new Error("inference_lakehouse_pipeline_binding_missing");
  const object = await env.PAYLOADS.get(pointer.objectKey);
  if (!object) {
    // Only a replay of an erased meeting-note record reaches here with a
    // tombstone. The tombstone is read on this miss alone: read before every
    // delivery, it missed on each ordinary one and Workers Observability logged
    // every miss as an `r2_head` error, the account's loudest error line.
    if (await env.PAYLOADS.head(retiredMeetingInferenceKey(pointer.eventId))) throw new RetiredMeetingInference();
    throw new Error(`inference_lakehouse_payload_object_missing:${pointer.objectKey}`);
  }
  const serialized = await object.text();
  const actualBytes = new TextEncoder().encode(serialized).byteLength;
  const actualSha256 = await sha256(serialized);
  if (actualBytes !== pointer.payloadBytes || actualSha256 !== pointer.payloadSha256) {
    throw new Error(`inference_lakehouse_payload_integrity_failed:${pointer.eventId}`);
  }
  const record = InferenceLakehouseRecordSchema.parse(JSON.parse(serialized) as unknown);
  if (record.event_id !== pointer.eventId || record.region !== pointer.region) {
    throw new Error(`inference_lakehouse_payload_identity_failed:${pointer.eventId}`);
  }

  if (record.source === "meeting_notes") {
    // Persist the content-free receipt first so a replay can acknowledge after deletion.
    await env.PAYLOADS.put(retiredMeetingInferenceKey(pointer.eventId), "retired");
    await env.PAYLOADS.delete(pointer.objectKey);
    throw new RetiredMeetingInference();
  }

  // The fallback row keeps queryable metadata in Iceberg and the exact
  // oversized record in Global R2 under its hash.
  const overflow = pointer.payloadBytes > PIPELINE_MESSAGE_BYTES;
  const delivered = overflow ? overflowRecord(record, pointer) : record;
  await env.INFERENCE_LAKEHOUSE.send([delivered]);
  return { overflow, record: delivered };
}

export async function consumeInferenceLakehouseQueue(
  batch: MessageBatch<unknown>,
  env: Env,
): Promise<void> {
  await Promise.all(batch.messages.map(async (message) => {
    const parsed = InferenceLakehousePointerSchema.safeParse(message.body);
    if (!parsed.success) {
      logStructuredEvent(env, "error", "inference_lakehouse_pointer_invalid", {
        queue: batch.queue,
        errors: parsed.error.issues.slice(0, 4).map((issue) =>
          `${issue.path.map(String).join(".") || "(root)"}: ${issue.code}`),
      });
      message.ack();
      return;
    }
    if (parsed.data.region !== env.AVALON_REGION) {
      logStructuredEvent(env, "error", "inference_lakehouse_pointer_misrouted", {
        queue: batch.queue,
        event_id: parsed.data.eventId,
        expected_region: env.AVALON_REGION,
        actual_region: parsed.data.region,
      });
      message.ack();
      return;
    }
    try {
      const result = await deliverInferenceLakehousePointer(env, parsed.data);
      logStructuredEvent(env, "info", "inference_lakehouse_delivered", {
        queue: batch.queue,
        event_id: result.record.event_id,
        event_type: result.record.event_type,
        inference_request_id: result.record.inference_request_id,
        workspace_id: result.record.workspace_id,
        workstream_id: result.record.workstream_id,
        substream_id: result.record.substream_id,
        source: result.record.source,
        overflow: result.overflow,
      });
      message.ack();
    } catch (error) {
      if (error instanceof RetiredMeetingInference) {
        message.ack();
        return;
      }
      logStructuredEvent(env, "warn", "inference_lakehouse_delivery_failed", {
        queue: batch.queue,
        event_id: parsed.data.eventId,
        object_key: parsed.data.objectKey,
        error_name: error instanceof Error ? error.name : "UnknownError",
        error_message: error instanceof Error ? error.message : String(error),
        queue_attempts: message.attempts,
      });
      message.retry({ delaySeconds: queueRetryDelaySeconds(message.attempts) });
    }
  }));
}

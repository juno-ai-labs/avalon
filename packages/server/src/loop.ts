import type { Item } from "@rally/contracts";
import type { Upstream, UpstreamEvent, UpstreamUsage } from "./upstream";
import { addUsage, emptyUsage, readModelCall } from "./upstream";

/** One function call the model made in a step. */
export interface LoopCall {
  callId: string;
  name: string;
  arguments: string;
  item: Record<string, unknown>;
}

/**
 * What became of one call.
 *
 * - `visible`: items the caller sees in place of the raw call (a `function_call`
 *   to run, a `rally:refused_call`, an `mcp_call`, a `rally:code_call`).
 * - `output`: the tool output the model reads next step, when the call was
 *   answered inside this request.
 * - `pending`: calls the developer must run. Any pending call ends the request.
 */
export interface CallResult {
  visible: Item[];
  output?: string;
  pending?: Item[];
}

export interface LoopHooks {
  /** Decides every call of one step together, so Code Mode can see them at once. */
  dispose(calls: LoopCall[], signal: AbortSignal): Promise<CallResult[]>;
  onItemAdded(item: Item): Promise<void>;
  onTextDelta(itemId: string, contentIndex: number, delta: string): Promise<void>;
  onItemDone(item: Item): Promise<void>;
  /**
   * After each model call the upstream reported a final response for, whether
   * it completed, was incomplete or failed: the one place a call is metered.
   * `stop` ends the loop (a budget or zero credit).
   */
  afterModelCall(usage: UpstreamUsage & { model: string }): Promise<"continue" | "stop">;
  /** When a model call's first event arrives: the upstream accepted the call. */
  onModelCallStarted?(): void;
  /** Before each model call after the first: a cancel, or steer messages to add. */
  beforeStep?(): Promise<{ stop?: boolean; input?: Record<string, unknown>[] }>;
}

export interface LoopInput {
  upstream: Upstream;
  /** The request body without `input`: model, instructions, tools and any passed-through field. */
  body: Record<string, unknown>;
  input: Record<string, unknown>[];
  hooks: LoopHooks;
  signal: AbortSignal;
}

export type LoopStatus = "completed" | "requires_action" | "stopped" | "incomplete";

export interface LoopResult {
  status: LoopStatus;
  /** Everything the caller sees, in order. */
  output: Item[];
  pending: Item[];
  usage: UpstreamUsage;
  incompleteReason?: string;
}

/**
 * The agent loop, inside one request: call the model, settle its tool calls,
 * and call it again until it answers, a call must go to the developer, or the
 * turn is stopped. Nothing here survives the request.
 *
 * Every model call is read to its end and metered, even when the caller has
 * gone (`signal` aborted) or a hook failed part way: the upstream charged for
 * it either way. From that moment no hook but `afterModelCall` runs, and once
 * the call is metered the loop throws instead of starting another.
 */
export async function runLoop(input: LoopInput): Promise<LoopResult> {
  const upstreamInput = [...input.input];
  const output: Item[] = [];
  const usage = emptyUsage();
  for (let step = 0; ; step += 1) {
    input.signal.throwIfAborted();
    if (step > 0 && input.hooks.beforeStep) {
      const before = await input.hooks.beforeStep();
      if (before.stop) return { status: "stopped", output, pending: [], usage };
      if (before.input) upstreamInput.push(...before.input);
    }
    const calls: LoopCall[] = [];
    const read = { started: false, failure: null as { error: unknown } | null };
    const onEvent = async (event: UpstreamEvent): Promise<void> => {
      if (!read.started) {
        read.started = true;
        input.hooks.onModelCallStarted?.();
      }
      // The caller is gone or a hook failed: read on for the usage, send nothing.
      if (read.failure || input.signal.aborted) return;
      try {
        await deliver(event, calls, output, input.hooks);
      } catch (error) {
        read.failure = { error };
      }
    };
    const call = await readModelCall(input.upstream.responses({ ...input.body, input: upstreamInput }), {
      model: String(input.body.model),
      onEvent,
    });
    const verdict = call.response === null ? "continue" : await input.hooks.afterModelCall({ ...call.usage, model: call.model });
    addUsage(usage, call.usage);
    if (read.failure) throw read.failure.error;
    input.signal.throwIfAborted();
    if (call.error) throw call.error;
    const final = call.response!;
    const finalOutput = Array.isArray(final.output) ? (final.output as Record<string, unknown>[]) : [];
    upstreamInput.push(...finalOutput);

    if (verdict === "stop") {
      return { status: "incomplete", output, pending: [], usage, incompleteReason: "insufficient_credits" };
    }
    if (calls.length === 0) {
      if (call.status === "incomplete") {
        const details = final.incomplete_details as { reason?: unknown } | undefined;
        return { status: "incomplete", output, pending: [], usage, incompleteReason: String(details?.reason ?? "incomplete") };
      }
      return { status: "completed", output, pending: [], usage };
    }

    const results = await input.hooks.dispose(calls, input.signal);
    const pending: Item[] = [];
    results.forEach((result, index) => {
      const call = calls[index]!;
      output.push(...result.visible);
      if (result.output !== undefined) {
        upstreamInput.push({ type: "function_call_output", call_id: call.callId, output: result.output });
      }
      if (result.pending) pending.push(...result.pending);
    });
    for (const result of results) {
      for (const item of result.visible) {
        await input.hooks.onItemAdded(item);
        await input.hooks.onItemDone(item);
      }
    }
    if (pending.length > 0) return { status: "requires_action", output, pending, usage };
  }
}

/** One upstream event, handed to the hooks; a finished function call is kept for `dispose`. */
async function deliver(event: UpstreamEvent, calls: LoopCall[], output: Item[], hooks: LoopHooks): Promise<void> {
  switch (event.type) {
    case "response.output_item.added": {
      const item = event.item as Item | undefined;
      if (item?.type === "message") await hooks.onItemAdded(item);
      return;
    }
    case "response.output_text.delta": {
      if (typeof event.item_id === "string" && typeof event.delta === "string") {
        await hooks.onTextDelta(event.item_id, typeof event.content_index === "number" ? event.content_index : 0, event.delta);
      }
      return;
    }
    case "response.output_item.done": {
      const item = event.item as Item | undefined;
      if (!item) return;
      if (item.type === "function_call") {
        calls.push({
          callId: String(item.call_id ?? item.id),
          name: String(item.name),
          arguments: typeof item.arguments === "string" ? item.arguments : "{}",
          item,
        });
        return;
      }
      if (item.type !== "message") await hooks.onItemAdded(item);
      output.push(item);
      await hooks.onItemDone(item);
      return;
    }
    default:
  }
}

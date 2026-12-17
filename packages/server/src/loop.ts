import type { Item } from "@rally/contracts";
import { UpstreamError } from "./errors";
import type { Upstream, UpstreamUsage } from "./upstream";
import { readUsage } from "./upstream";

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
  /** After each model call. `stop` ends the loop (a budget or zero credit). */
  afterModelCall(usage: UpstreamUsage & { model: string }): Promise<"continue" | "stop">;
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
 */
export async function runLoop(input: LoopInput): Promise<LoopResult> {
  const upstreamInput = [...input.input];
  const output: Item[] = [];
  const usage: UpstreamUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost: 0 };
  for (let step = 0; ; step += 1) {
    if (step > 0 && input.hooks.beforeStep) {
      const before = await input.hooks.beforeStep();
      if (before.stop) return { status: "stopped", output, pending: [], usage };
      if (before.input) upstreamInput.push(...before.input);
    }
    const calls: LoopCall[] = [];
    let final: Record<string, unknown> | null = null;
    let incomplete = false;
    for await (const event of input.upstream.responses({ ...input.body, input: upstreamInput }, input.signal)) {
      switch (event.type) {
        case "response.output_item.added": {
          const item = event.item as Item | undefined;
          if (item?.type === "message") await input.hooks.onItemAdded(item);
          break;
        }
        case "response.output_text.delta": {
          if (typeof event.item_id === "string" && typeof event.delta === "string") {
            await input.hooks.onTextDelta(event.item_id, typeof event.content_index === "number" ? event.content_index : 0, event.delta);
          }
          break;
        }
        case "response.output_item.done": {
          const item = event.item as Item | undefined;
          if (!item) break;
          if (item.type === "function_call") {
            calls.push({
              callId: String(item.call_id ?? item.id),
              name: String(item.name),
              arguments: typeof item.arguments === "string" ? item.arguments : "{}",
              item,
            });
          } else {
            if (item.type !== "message") await input.hooks.onItemAdded(item);
            output.push(item);
            await input.hooks.onItemDone(item);
          }
          break;
        }
        case "response.completed":
          final = (event.response ?? {}) as Record<string, unknown>;
          break;
        case "response.incomplete":
          final = (event.response ?? {}) as Record<string, unknown>;
          incomplete = true;
          break;
        case "response.failed": {
          const response = (event.response ?? {}) as { error?: { code?: unknown; message?: unknown } };
          throw new UpstreamError(
            502,
            String(response.error?.code ?? "response_failed"),
            String(response.error?.message ?? "The upstream response failed."),
          );
        }
        case "error":
          throw new UpstreamError(502, String(event.code ?? "stream_error"), String(event.message ?? "The upstream stream failed."));
        default:
          break;
      }
    }
    if (final === null) throw new UpstreamError(502, "stream_ended", "The upstream stream ended before the response completed.");

    const stepUsage = readUsage(final.usage);
    usage.input_tokens += stepUsage.input_tokens;
    usage.output_tokens += stepUsage.output_tokens;
    usage.total_tokens += stepUsage.total_tokens;
    usage.cost += stepUsage.cost;
    const model = typeof final.model === "string" ? final.model : String(input.body.model);
    const finalOutput = Array.isArray(final.output) ? (final.output as Record<string, unknown>[]) : [];
    upstreamInput.push(...finalOutput);

    const verdict = await input.hooks.afterModelCall({ ...stepUsage, model });
    if (verdict === "stop") {
      return { status: "incomplete", output, pending: [], usage, incompleteReason: "insufficient_credits" };
    }
    if (calls.length === 0) {
      if (incomplete) {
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

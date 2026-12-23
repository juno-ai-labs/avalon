import { UpstreamError, upstreamError } from "./errors";
import { readSse } from "./sse";

export interface UpstreamConfig {
  /** OpenRouter's API base, for example `https://openrouter.ai/api/v1`. */
  baseUrl: string;
  apiKey: string;
  /** The decision model when a request names none. */
  decisionModel?: string;
}

/** The decision model used when neither the request nor the deployment names one. */
export const DEFAULT_DECISION_MODEL = "typesafe/jev-1.14";

export interface UpstreamUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  /** Input tokens the provider served from its prompt cache. */
  cached_tokens: number;
  /** Output tokens the model spent reasoning. */
  reasoning_tokens: number;
  /** Provider cost in US dollars, as the upstream reported it; zero when it reported none. */
  cost: number;
  /**
   * True when the upstream reported no cost for the call, so `cost` is a
   * zero Rally did not measure. OpenRouter includes the cost in every
   * response, so this is a failure to notice, never a free call.
   */
  cost_missing: boolean;
}

export function emptyUsage(): UpstreamUsage {
  return { input_tokens: 0, output_tokens: 0, total_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, cost: 0, cost_missing: false };
}

/** Adds one model call's usage to a running total. */
export function addUsage(total: UpstreamUsage, step: UpstreamUsage): void {
  total.input_tokens += step.input_tokens;
  total.output_tokens += step.output_tokens;
  total.total_tokens += step.total_tokens;
  total.cached_tokens += step.cached_tokens;
  total.reasoning_tokens += step.reasoning_tokens;
  total.cost += step.cost;
  total.cost_missing ||= step.cost_missing;
}

export type UpstreamEvent = { type: string } & Record<string, unknown>;

/** Why `contextLength` has no number: each is logged as `rally_compaction_skipped`, and the session does not compact. */
export type ContextLengthSkip = "model_list_unreachable" | "model_list_failed" | "model_not_listed" | "context_length_missing";

export class Upstream {
  constructor(private readonly config: UpstreamConfig) {}

  get decisionModel(): string {
    return this.config.decisionModel ?? DEFAULT_DECISION_MODEL;
  }

  /**
   * One streamed Responses call. Rally always streams from the upstream, so the
   * same code serves a caller that streams and one that does not.
   *
   * It takes no abort signal on purpose. The upstream charges for a call it
   * has started whether or not anyone reads it, and only a call read to its
   * end reports what it cost, so a caller going away never cuts one short
   * (`readModelCall`). The request's own `max_output_tokens` bounds it.
   *
   * `onOpen` runs once the upstream has accepted the call (a 2xx with a
   * body), before its first event: the status is known at its headers, and
   * a streamed request answers 200 then rather than at the first event.
   */
  async *responses(body: Record<string, unknown>, options: { onOpen?: () => void } = {}): AsyncGenerator<UpstreamEvent> {
    const response = await this.post("/responses", { ...body, stream: true }, "text/event-stream");
    if (!response.body) throw new UpstreamError(502, "empty_body", "The upstream returned no body.");
    options.onOpen?.();
    for await (const event of readSse(response.body)) {
      if (event.data === "[DONE]") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        throw new UpstreamError(502, "invalid_event", "The upstream sent an event that is not JSON.");
      }
      if (typeof parsed !== "object" || parsed === null || typeof (parsed as { type?: unknown }).type !== "string") {
        throw new UpstreamError(502, "invalid_event", "The upstream sent an event with no type.");
      }
      yield parsed as UpstreamEvent;
    }
  }

  /** One OpenRouter Decisions call. Like `responses`, a caller going away does not cut it short. */
  async decisions(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.post("/decisions", body, "application/json");
    const decoded: unknown = await response.json().catch(() => null);
    if (typeof decoded !== "object" || decoded === null) {
      throw new UpstreamError(502, "invalid_json", "The decision model returned a body that is not JSON.");
    }
    return decoded as Record<string, unknown>;
  }

  /**
   * The model's context window in tokens, from OpenRouter's catalog entry for
   * it (`GET /model/{author}/{slug}`, its `context_length`). A routing variant
   * such as `:nitro` is looked up as its base model, which is what the catalog
   * lists. Only session compaction reads it: a turn starts the lookup beside
   * its first model call and reads it after the turn is released, so it is
   * never on the path to the first byte or to the turn's end, and it is not
   * cached: one small request per turn. Reports why there is no number rather than throwing,
   * so a caller skips compaction and the turn is unchanged.
   */
  async contextLength(model: string): Promise<{ tokens: number } | { skipped: ContextLengthSkip; status?: number }> {
    const base = model.split(":")[0]!;
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl.replace(/\/$/u, "")}/model/${base.split("/").map(encodeURIComponent).join("/")}`, {
        headers: { authorization: `Bearer ${this.config.apiKey}`, accept: "application/json" },
      });
    } catch {
      return { skipped: "model_list_unreachable" };
    }
    const decoded: unknown = await response.json().catch(() => null);
    if (response.status === 404) return { skipped: "model_not_listed" };
    if (!response.ok) return { skipped: "model_list_failed", status: response.status };
    const tokens = (decoded as { data?: { context_length?: unknown } } | null)?.data?.context_length;
    if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return { skipped: "context_length_missing" };
    return { tokens };
  }

  private async post(path: string, body: unknown, accept: string): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl.replace(/\/$/u, "")}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
          accept,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new UpstreamError(502, "unreachable", "The upstream could not be reached.");
    }
    if (!response.ok) throw await upstreamFailure(response);
    return response;
  }
}

async function upstreamFailure(response: Response): Promise<UpstreamError> {
  const text = await response.text().catch(() => "");
  let code: unknown = null;
  let message: string | null = null;
  try {
    const decoded = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } } | null;
    if (decoded?.error) {
      code = decoded.error.code;
      if (typeof decoded.error.message === "string") message = decoded.error.message;
    }
  } catch {
    // Not JSON: keep the status.
  }
  return upstreamError(response.status, code, `http_${response.status}`, message);
}

/** How one model call ended, read to its end. */
export interface ModelCall {
  /**
   * `completed` or `incomplete` as the upstream said; `failed` for a
   * `response.failed` or an `error` event; `ended` when the stream stopped
   * without a final response.
   */
  status: "completed" | "incomplete" | "failed" | "ended";
  /** The upstream's final response object, when it sent one. */
  response: Record<string, unknown> | null;
  /** What the call cost, from the final response; zero when there was none. */
  usage: UpstreamUsage;
  /**
   * The call is one to meter: it ended with a final response, and a failed
   * one served output or reported a cost or a token. A `response.failed`
   * with none of those (OpenRouter sends one when the provider failed before
   * serving) charged nothing, so it is not metered and is not logged as a
   * missing cost.
   */
  metered: boolean;
  /** The model the upstream reported, or the one asked for. */
  model: string;
  /** Why the call did not complete; null when it completed or was incomplete. */
  error: UpstreamError | null;
}

/**
 * Reads one model call to its end, handing each event to `onEvent`, and
 * reports how it ended with its usage. A failed response still carries the
 * usage the upstream charged for, so a caller can meter it before it throws.
 */
export async function readModelCall(
  events: AsyncIterable<UpstreamEvent>,
  input: { model: string; onEvent?: (event: UpstreamEvent) => Promise<void> },
): Promise<ModelCall> {
  let status: ModelCall["status"] = "ended";
  let response: Record<string, unknown> | null = null;
  let error: UpstreamError | null = null;
  let served = false;
  for await (const event of events) {
    switch (event.type) {
      case "response.completed":
      case "response.incomplete":
        response = (event.response ?? {}) as Record<string, unknown>;
        status = event.type === "response.completed" ? "completed" : "incomplete";
        break;
      case "response.failed": {
        response = (event.response ?? {}) as Record<string, unknown>;
        status = "failed";
        const failure = (response.error ?? {}) as { code?: unknown; message?: unknown };
        error ??= upstreamError(502, failure.code, "response_failed", typeof failure.message === "string" ? failure.message : null);
        break;
      }
      case "error":
        status = "failed";
        error ??= upstreamError(502, event.code, "stream_error", typeof event.message === "string" ? event.message : null);
        break;
      default:
        if (event.type.startsWith("response.output_") || event.type.startsWith("response.function_call_arguments")) served = true;
        if (input.onEvent) await input.onEvent(event);
    }
  }
  if (status === "ended") error = new UpstreamError(502, "stream_ended", "The upstream stream ended before the response completed.");
  if (status === "completed" || status === "incomplete") error = null;
  const usage = readUsage(response?.usage);
  const charged = served || usage.cost > 0 || usage.input_tokens + usage.output_tokens > 0;
  return {
    status,
    response,
    usage,
    metered: response !== null && (status !== "failed" || charged),
    model: typeof response?.model === "string" ? response.model : input.model,
    error,
  };
}

/**
 * The usage an upstream response reported. A cost it did not report reads as
 * zero with `cost_missing` set, so the call is metered as unmeasured rather
 * than as free; for a BYOK call that includes the provider's share.
 */
export function readUsage(value: unknown): UpstreamUsage {
  const usage = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const input = numberOr(usage.input_tokens, 0);
  const output = numberOr(usage.output_tokens, 0);
  // When the OpenRouter key routes a provider through its own provider key,
  // `cost` is only OpenRouter's share and the provider bills the rest to the
  // key's owner, reported in `upstream_inference_cost`. The call cost the
  // deployment both, and that is what a platform meters.
  const details = (typeof usage.cost_details === "object" && usage.cost_details !== null ? usage.cost_details : {}) as Record<string, unknown>;
  const byok = usage.is_byok === true;
  const providerShare = byok ? numberOr(details.upstream_inference_cost, 0) : 0;
  const reported = (amount: unknown) => typeof amount === "number" && Number.isFinite(amount);
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: numberOr(usage.total_tokens, input + output),
    cached_tokens: numberOr(field(usage.input_tokens_details, "cached_tokens"), 0),
    reasoning_tokens: numberOr(field(usage.output_tokens_details, "reasoning_tokens"), 0),
    cost: numberOr(usage.cost, 0) + providerShare,
    cost_missing: !reported(usage.cost) || (byok && !reported(details.upstream_inference_cost)),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

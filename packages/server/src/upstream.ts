import { UpstreamError } from "./errors";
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
  cost: number;
}

export function emptyUsage(): UpstreamUsage {
  return { input_tokens: 0, output_tokens: 0, total_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, cost: 0 };
}

/** Adds one model call's usage to a running total. */
export function addUsage(total: UpstreamUsage, step: UpstreamUsage): void {
  total.input_tokens += step.input_tokens;
  total.output_tokens += step.output_tokens;
  total.total_tokens += step.total_tokens;
  total.cached_tokens += step.cached_tokens;
  total.reasoning_tokens += step.reasoning_tokens;
  total.cost += step.cost;
}

export type UpstreamEvent = { type: string } & Record<string, unknown>;

export class Upstream {
  constructor(private readonly config: UpstreamConfig) {}

  get decisionModel(): string {
    return this.config.decisionModel ?? DEFAULT_DECISION_MODEL;
  }

  /**
   * One streamed Responses call. Rally always streams from the upstream, so the
   * same code serves a caller that streams and one that does not.
   */
  async *responses(body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<UpstreamEvent> {
    const response = await this.post("/responses", { ...body, stream: true }, signal, "text/event-stream");
    if (!response.body) throw new UpstreamError(502, "empty_body", "The upstream returned no body.");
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

  /** One OpenRouter Decisions call. */
  async decisions(body: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.post("/decisions", body, signal, "application/json");
    const decoded: unknown = await response.json().catch(() => null);
    if (typeof decoded !== "object" || decoded === null) {
      throw new UpstreamError(502, "invalid_json", "The decision model returned a body that is not JSON.");
    }
    return decoded as Record<string, unknown>;
  }

  private async post(path: string, body: unknown, signal: AbortSignal, accept: string): Promise<Response> {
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
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new UpstreamError(502, "unreachable", "The upstream could not be reached.");
    }
    if (!response.ok) throw await upstreamFailure(response);
    return response;
  }
}

async function upstreamFailure(response: Response): Promise<UpstreamError> {
  const text = await response.text().catch(() => "");
  let code = `http_${response.status}`;
  let message = `HTTP ${response.status}`;
  try {
    const decoded = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    if (decoded.error) {
      if (typeof decoded.error.code === "string" || typeof decoded.error.code === "number") {
        code = String(decoded.error.code);
      }
      if (typeof decoded.error.message === "string") message = decoded.error.message;
    }
  } catch {
    // Not JSON: keep the status.
  }
  return new UpstreamError(response.status, code, message);
}

/** The usage an upstream response reported, with cost defaulting to zero when it reports none. */
export function readUsage(value: unknown): UpstreamUsage {
  const usage = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const input = numberOr(usage.input_tokens, 0);
  const output = numberOr(usage.output_tokens, 0);
  // When the OpenRouter key routes a provider through its own provider key,
  // `cost` is only OpenRouter's share and the provider bills the rest to the
  // key's owner, reported in `upstream_inference_cost`. The call cost the
  // deployment both, and that is what a platform meters.
  const details = (typeof usage.cost_details === "object" && usage.cost_details !== null ? usage.cost_details : {}) as Record<string, unknown>;
  const providerShare = usage.is_byok === true ? numberOr(details.upstream_inference_cost, 0) : 0;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: numberOr(usage.total_tokens, input + output),
    cached_tokens: numberOr(field(usage.input_tokens_details, "cached_tokens"), 0),
    reasoning_tokens: numberOr(field(usage.output_tokens_details, "reasoning_tokens"), 0),
    cost: numberOr(usage.cost, 0) + providerShare,
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

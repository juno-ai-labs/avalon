import type { Caller, Env, RallyServerConfig, UsageEvent, UsagePort } from "./config";
import { RallyError, logIfUnexpected } from "./errors";
import { mintId } from "./ids";
import type { Upstream } from "./upstream";

/** What every route handler receives for one request. */
export interface RequestContext {
  caller: Caller;
  env: Env;
  config: RallyServerConfig;
  upstream: Upstream;
  usage: UsagePort;
  /** Aborts when the caller goes away. */
  signal: AbortSignal;
  /**
   * Keeps work alive after the response is returned: on Workers, the
   * request's `ctx.waitUntil`, so a model call a departed caller started is
   * still read to its end and metered. On Node the process keeps it alive.
   * `createRallyServer` already hands each route's own promise here, so a
   * route registers only work that outlives that promise: a stream's tail.
   */
  waitUntil(work: Promise<unknown>): void;
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new RallyError(400, "invalid_json", "The request body is not valid JSON.");
  }
}

/** The default usage sink: one structured log line per model call. */
export const logUsage: UsagePort = {
  record(event) {
    console.log(JSON.stringify({ event: "rally_usage", ...event }));
  },
};

/**
 * Sends one model call's cost to the `usage` port. Returns `stop` when the port
 * refuses, which ends the turn the way a budget does.
 */
export async function recordUsage(
  context: RequestContext,
  event: Omit<UsageEvent, "accountId" | "keyId" | "id">,
): Promise<"continue" | "stop"> {
  const full: UsageEvent = { ...event, id: mintId("use"), accountId: context.caller.accountId, keyId: context.caller.keyId };
  // A call the upstream charged for but reported no cost for would otherwise
  // pass as free: no ledger debit, no budget spent. Ids, model and token
  // counts only; nothing the model or the provider wrote.
  if (full.costMissing) {
    console.error(JSON.stringify({
      event: "rally_cost_missing",
      usage_id: full.id,
      kind: full.kind,
      model: full.model,
      account_id: full.accountId,
      ...(full.sessionId ? { session_id: full.sessionId } : {}),
      ...(full.turnId ? { turn_id: full.turnId } : {}),
      ...(full.responseId ? { response_id: full.responseId } : {}),
      input_tokens: full.inputTokens,
      output_tokens: full.outputTokens,
    }));
  }
  const result = await context.usage.record(full, context.env);
  return result && "refuse" in result ? "stop" : "continue";
}

/**
 * Sends a call's cost to the `usage` port after the answer, under
 * `waitUntil`, for a call whose verdict can no longer change the answer: it
 * is complete (founder decision, 2026-12-17: the final debit after done). It
 * is still sent once; a port that fails is logged by name, since nobody is
 * left to answer. The promise is the verdict, for a request that goes on to
 * another turn; it never rejects.
 */
export function recordUsageLater(context: RequestContext, event: Omit<UsageEvent, "accountId" | "keyId" | "id">): Promise<"continue" | "stop"> {
  const verdict = recordUsage(context, event).catch((error: unknown) => {
    logIfUnexpected(error);
    return "continue" as const;
  });
  context.waitUntil(verdict);
  return verdict;
}

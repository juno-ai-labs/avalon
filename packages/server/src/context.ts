import type { Caller, Env, RallyServerConfig, UsageEvent, UsagePort } from "./config";
import { RallyError } from "./errors";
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
  const result = await context.usage.record(
    { ...event, id: mintId("use"), accountId: context.caller.accountId, keyId: context.caller.keyId },
    context.env,
  );
  return result && "refuse" in result ? "stop" : "continue";
}

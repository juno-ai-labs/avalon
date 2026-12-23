import type { SessionStore } from "./store/types";
import type { UpstreamConfig } from "./upstream";

/** The caller a request was authenticated as. */
export interface Caller {
  accountId: string;
  keyId: string;
}

/** A refusal `authenticate` may return for a key it knows, sent as given before any work. */
export interface AuthRefusal {
  refuse: { status: number; code: string; message?: string };
}

export type Env = Record<string, unknown>;

/** One model call's cost, sent to the `usage` port after the call finishes. */
export interface UsageEvent {
  kind: "inference" | "decision" | "compaction";
  accountId: string;
  keyId: string;
  /** Unique per model call, so a ledger can record each one once. */
  id: string;
  model: string;
  /**
   * Provider cost in US dollars, as the upstream reported it, unrounded. A
   * ledger converts it with `costToMicro`, the conversion a session's usage
   * uses, so the two agree to the micro-dollar.
   */
  cost: number;
  /**
   * The upstream reported no cost for this call, so `cost` is a zero Rally
   * did not measure, not a free call. Rally logs `rally_cost_missing` for it;
   * what to charge is the port's decision.
   */
  costMissing: boolean;
  inputTokens: number;
  outputTokens: number;
  participant: string | null;
  responseId?: string;
  sessionId?: string;
  turnId?: string;
}

export interface UsagePort {
  /**
   * Records a model call. Returning `{refuse: "insufficient_credits"}` stops
   * the turn the way a budget does. The call that finished an answer (no tool
   * calls) is recorded after the answer was sent, under `waitUntil`, so its
   * refusal stops nothing: the answer reads completed (founder decision,
   * 2026-12-17). Every metered call (`ModelCall.metered`) is still recorded
   * once; a call the provider failed before serving charged nothing and is not.
   */
  record(event: UsageEvent, env: Env): void | Promise<void | { refuse: "insufficient_credits" }>;
}

/** A tool call about to run or be handed back, as `beforeToolCall` sees it. */
export interface ToolCallCheck {
  accountId: string;
  name: string;
  /** The tool's kind: a function the developer runs, or an MCP call Rally makes. */
  kind: "function" | "mcp";
  arguments: string;
  onBehalfOf: string | null;
  sessionId?: string;
  serverLabel?: string;
}

export type ToolCallDecision =
  | void
  | undefined
  | { arguments: string }
  | { refuse: { code: string; message: string } };

/**
 * The Worker Loader binding Code Mode runs programs in. Typed loosely here so
 * the server compiles without Cloudflare's types; see `code-mode/`.
 */
export interface WorkerLoaderLike {
  get(id: string, factory: () => unknown): { getEntrypoint(name?: string): unknown };
}

export interface RallyServerConfig {
  /** Who may call. `null` is a 401; a refusal is sent as given. */
  authenticate: (request: Request, env: Env) => Promise<Caller | AuthRefusal | null> | Caller | AuthRefusal | null;
  /** Where models are. */
  upstream: (env: Env) => UpstreamConfig;
  /** Where sessions are kept. Without it the session routes answer 404 `sessions_not_configured`. */
  store?: (env: Env) => SessionStore;
  /**
   * Opens what one request's ports share, once per request and before
   * `authenticate`, and returns the `env` every port receives for that
   * request. `close` runs once the response and all work the request handed
   * to `waitUntil` (a stream's tail, a debit after the answer) have settled;
   * the response never waits for it. `postgresRequestScope` opens one
   * database connection here on Workers, shared by the key check, the store
   * and metering (founder decision, 2026-12-17).
   */
  requestScope?: (env: Env) => { env: Env; close(): Promise<void> | void };
  /** Where usage goes. Defaults to one structured log line per model call. */
  usage?: UsagePort;
  /**
   * A policy check before a tool call. It can rewrite arguments or refuse.
   * The calls of one model step are checked concurrently: a session runs a
   * step's MCP and function calls together, so this may be called again
   * before an earlier call's check has returned. It must not depend on the
   * order of calls within a step.
   */
  beforeToolCall?: (call: ToolCallCheck, env: Env) => Promise<ToolCallDecision> | ToolCallDecision;
  /**
   * The key that encrypts MCP tokens above the store: 32 bytes, base64. Required
   * when sessions carry MCP tokens.
   */
  credentialKey?: (env: Env) => string | undefined;
  /** The Worker Loader binding. Without it `rally:code` is refused with `code_mode_unavailable`. */
  codeLoader?: (env: Env) => WorkerLoaderLike | undefined;
  /**
   * Whether MCP servers may be on private addresses. The hosted platform leaves
   * this false; a self-hoster running beside their own servers sets it.
   */
  allowPrivateMcpAddresses?: boolean;
  /**
   * How Rally reaches MCP servers. Default: the runtime's `fetch`. Workers
   * cannot reach a private address at all, so it needs nothing else. On Node,
   * `publicAddressFetch()` from `@rally/server/node` refuses a connection
   * whose resolved address is private, checked on the address it connects
   * to, so a public-looking name that resolves inward is refused too.
   */
  fetchMcp?: typeof fetch;
  /**
   * How often a running turn renews its lease, in milliseconds. Default 5
   * seconds (founder decision, PRD open question 2). The lease's own length
   * is the store's.
   */
  turnLeaseRenewMs?: number;
  /**
   * When a session compacts: the share of the model's context window, above
   * 0 and at most 1. When a turn that answered made a last model call whose
   * input and output tokens together exceed this share of the window, the
   * session's transcript is summarized after the turn is released, under
   * `waitUntil`. Unset, nothing compacts. The number is the team's to set (a
   * defensive limit, docs/adding-security-defensive-and-other-limits.md);
   * `createRallyServer` refuses a value outside (0, 1].
   */
  compactAt?: number;
  /**
   * How long one MCP request may take, in milliseconds. Default
   * `MCP_TIMEOUT_MS`, 30 seconds, by founder decision; a test sets a short
   * one to reach the timeout.
   */
  mcpTimeoutMs?: number;
}

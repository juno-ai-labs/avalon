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
  /** Provider cost in US dollars, as the upstream reported it. */
  cost: number;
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
   * the turn the way a budget does.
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
  /** Where usage goes. Defaults to one structured log line per model call. */
  usage?: UsagePort;
  /** A policy check before a tool call. It can rewrite arguments or refuse. */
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
   * How often a running turn renews its lease, in milliseconds. Proposed 5
   * seconds, not yet confirmed (PRD open question 2). The lease's own length
   * is the store's.
   */
  turnLeaseRenewMs?: number;
}

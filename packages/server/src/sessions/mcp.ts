import { readSse } from "../sse";

/**
 * A small MCP client over Streamable HTTP: `initialize`, `tools/list` and
 * `tools/call`, with JSON or event-stream replies. Hand-written so the server
 * runs anywhere `fetch` runs, with no SDK and no Node APIs.
 */

const PROTOCOL_VERSION = "2025-06-18";

/**
 * How long one MCP request may take, sending and reading its answer
 * together: 30 seconds, by founder decision (2026-12-17). A server that
 * never answers would otherwise hold the turn, and the session with it,
 * until the lease lapsed or Workers cut the request off. Its only caller is
 * a developer's MCP server, which nothing else bounds. A request that runs
 * past it fails as the transport would (`unreachable` before a call is
 * sent, `unknown` once it is), so a listing leaves that server out of the
 * turn and a call is refused `mcp_server_unreachable` or
 * `mcp_call_outcome_unknown`. Each is logged: a listing as
 * `rally_mcp_list_failed` with `timed_out: true`, a call as `rally_mcp_timeout`.
 */
export const MCP_TIMEOUT_MS = 30_000;

/**
 * Why a request to an MCP server failed, in the terms the refusal table uses:
 * `unreachable` before anything was sent, `unknown` after a call was sent and
 * no answer came, `rejected` for a 401 or 403.
 */
export class McpFailure extends Error {
  constructor(
    readonly kind: "unreachable" | "unknown" | "rejected" | "protocol",
    message: string,
    /** The request ran past `MCP_TIMEOUT_MS`. */
    readonly timedOut = false,
    /** Set when the connection was refused because the server's address is private. */
    readonly reason?: "private_address",
  ) {
    super(message);
    this.name = "McpFailure";
  }
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpCallResult {
  /** The text the model reads. */
  output: string;
  isError: boolean;
}

export class McpClient {
  private sessionId: string | null = null;
  private initialized: Promise<void> | null = null;
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly signal?: AbortSignal,
    private readonly timeoutMs: number = MCP_TIMEOUT_MS,
    private readonly fetcher?: typeof fetch,
  ) {}

  async listTools(): Promise<McpToolDefinition[]> {
    await this.ready();
    const tools: McpToolDefinition[] = [];
    let cursor: string | undefined;
    do {
      const result = await this.request("tools/list", cursor ? { cursor } : {}, "unreachable") as { tools?: McpToolDefinition[]; nextCursor?: string };
      tools.push(...(result.tools ?? []));
      cursor = result.nextCursor;
    } while (cursor);
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    await this.ready();
    const result = await this.request("tools/call", { name, arguments: args }, "unknown") as {
      content?: { type?: string; text?: string }[];
      structuredContent?: unknown;
      isError?: boolean;
    };
    const text = (result.content ?? [])
      .map((part) => (part.type === "text" ? part.text ?? "" : JSON.stringify(part)))
      .join("\n");
    const output = text.length > 0 || result.structuredContent === undefined ? text : JSON.stringify(result.structuredContent);
    return { output, isError: result.isError === true };
  }

  /**
   * The MCP handshake, `initialize` then `notifications/initialized`, once per
   * client: concurrent callers share it, and every request waits for both
   * steps. A handshake that failed is forgotten, so the next call tries again.
   */
  ready(): Promise<void> {
    if (this.initialized) return this.initialized;
    const handshake = (async () => {
      await this.request(
        "initialize",
        { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "rally", version: "2.0.0" } },
        "unreachable",
      );
      const notified = this.deadline();
      await (await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, "unreachable", notified)).body?.cancel();
    })();
    this.initialized = handshake;
    handshake.catch(() => {
      if (this.initialized === handshake) this.initialized = null;
    });
    return handshake;
  }

  /** The signal one request runs under: the caller's, and `timeoutMs`. */
  private deadline(): AbortSignal {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return this.signal ? AbortSignal.any([this.signal, timeout]) : timeout;
  }

  /** One JSON-RPC request. A transport failure, or running past the deadline, is reported as `onTransportFailure`. */
  private async request(method: string, params: unknown, onTransportFailure: "unreachable" | "unknown"): Promise<unknown> {
    const id = this.nextId++;
    const signal = this.deadline();
    const response = await this.post({ jsonrpc: "2.0", id, method, params }, onTransportFailure, signal);
    const message = await this.readReply(response, id, onTransportFailure, signal);
    if (message.error) {
      throw new McpFailure("protocol", `The server answered ${method} with error ${String(message.error.code ?? "")}: ${String(message.error.message ?? "")}`);
    }
    return message.result ?? {};
  }

  /** A failure under `signal`: the caller's own abort as it is, a deadline as `kind` with `timedOut`, anything else as `kind`. */
  private transportFailure(error: unknown, signal: AbortSignal, kind: "unreachable" | "unknown", message: string): unknown {
    if (this.signal?.aborted) return error;
    if (signal.aborted) return new McpFailure(kind, "The server did not answer in time.", true);
    return new McpFailure(kind, message);
  }

  private async post(body: unknown, onTransportFailure: "unreachable" | "unknown", signal: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      // Called unbound: Workers refuses a `fetch` called on another object.
      const send = this.fetcher ?? fetch;
      response = await send(this.url, {
        method: "POST",
        headers: {
          ...this.headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": PROTOCOL_VERSION,
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
        },
        body: JSON.stringify(body),
        // A redirect is not followed: its target was never checked against
        // `isPrivateAddress`, and the credential's binding names this URL only.
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (refusedAsPrivate(error)) throw new McpFailure("unreachable", "The server's address is private, and this deployment reaches only public addresses.", false, "private_address");
      throw this.transportFailure(error, signal, onTransportFailure, "The connection to the server failed.");
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new McpFailure("rejected", `The server refused the credential (${response.status}).`);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new McpFailure(
        "protocol",
        `The server answered with a redirect (${response.status}), which Rally does not follow. Set server_url to the address it redirects to.`,
      );
    }
    if (response.status >= 500) {
      await response.body?.cancel();
      throw new McpFailure(onTransportFailure, `The server failed (${response.status}).`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new McpFailure("protocol", `The server answered ${response.status}.`);
    }
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    return response;
  }

  private async readReply(
    response: Response,
    id: number,
    onTransportFailure: "unreachable" | "unknown",
    signal: AbortSignal,
  ): Promise<{ result?: unknown; error?: { code?: unknown; message?: unknown } }> {
    const type = response.headers.get("content-type") ?? "";
    try {
      if (type.includes("text/event-stream") && response.body) {
        for await (const event of readSse(response.body)) {
          const message = JSON.parse(event.data) as { id?: unknown };
          if (message.id === id) return message as { result?: unknown };
        }
        throw new McpFailure(onTransportFailure, "The server's stream ended without an answer.");
      }
      const message = (await response.json()) as { id?: unknown } | { id?: unknown }[];
      const found = Array.isArray(message) ? message.find((entry) => entry.id === id) : message;
      if (!found) throw new McpFailure("protocol", "The server's answer did not match the request.");
      return found as { result?: unknown };
    } catch (error) {
      if (error instanceof McpFailure) throw error;
      throw this.transportFailure(error, signal, onTransportFailure, "The server's answer could not be read.");
    }
  }
}

/** A tool's name as the model sees it: the server's label as a namespace, in the characters function names allow. */
export function mcpFunctionName(label: string, tool: string): string {
  return `${label}__${tool.replace(/[^A-Za-z0-9_-]/gu, "_")}`;
}

const PRIVATE_V4 = [
  [10, 0, 8],
  [127, 0, 8],
  [0, 0, 8],
  [169, 254, 16],
  [172, 16, 12],
  [192, 168, 16],
  [100, 64, 10],
] as const;

/** The `code` a `fetchMcp` puts on the error that refuses a private address. */
export const PRIVATE_ADDRESS_REFUSED = "RALLY_PRIVATE_ADDRESS";

/** Whether a failed `fetch` was refused for a private address, anywhere in its causes. */
function refusedAsPrivate(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === PRIVATE_ADDRESS_REFUSED) return true;
  }
  return false;
}

/**
 * Whether a server URL names a host that is not public, by its literal: a
 * loopback, private or link-local address, or a local name, in any spelling
 * the URL parser keeps (a trailing dot, an IPv4 address inside an IPv6 one).
 * A name that only resolves to such an address is caught by the runtime on
 * Workers, which cannot reach private addresses at all, and on Node by
 * `publicAddressFetch`, which checks the address it connects to.
 */
export function isPrivateAddress(serverUrl: string): boolean {
  let host: string;
  try {
    host = new URL(serverUrl).hostname.toLowerCase().replace(/\.+$/u, "");
  } catch {
    return true;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(host);
  if (v4) {
    const value = v4.slice(1).reduce((total, part) => total * 256 + Number(part), 0);
    return PRIVATE_V4.some(([a, b, bits]) => {
      const base = (a * 256 + b) * 65_536;
      const size = 2 ** (32 - bits);
      return value >= base && value < base + size;
    });
  }
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    // `::`-prefixed covers loopback, unspecified, IPv4-mapped and IPv4-compatible
    // forms; `64:ff9b:` is NAT64, which carries an IPv4 address too.
    return v6.startsWith("::") || /^f[cd]/u.test(v6) || /^fe[89ab]/u.test(v6) || v6.startsWith("64:ff9b:");
  }
  return false;
}

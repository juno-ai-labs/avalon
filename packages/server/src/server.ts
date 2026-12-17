import { handleCompact } from "./compact";
import type { Caller, Env, RallyServerConfig } from "./config";
import type { RequestContext } from "./context";
import { logUsage } from "./context";
import { RallyError, toErrorResponse } from "./errors";
import { sha256Hex } from "./hash";
import { handleResponses } from "./responses";
import { handleSessionRoute } from "./sessions/routes";
import { Upstream } from "./upstream";

export interface RallyServer {
  fetch(request: Request, env?: Env, ctx?: unknown): Promise<Response>;
}

/**
 * The Rally API as one `fetch` handler. Everything a self-hoster can change is
 * a function or object passed here; there is no class to extend
 * (PRD key design decision 13).
 */
export function createRallyServer(config: RallyServerConfig): RallyServer {
  return {
    async fetch(request, env = {}, ctx) {
      try {
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/u, "");
        if (request.method === "GET" && (path === "" || path === "/health")) {
          return new Response("ok", { headers: { "content-type": "text/plain" } });
        }
        if (!path.startsWith("/v1/")) throw new RallyError(404, "not_found", `${request.method} ${path || "/"} is not a Rally route.`);

        const caller = await authenticate(config, request, env);
        const context: RequestContext = {
          caller,
          env,
          config,
          upstream: new Upstream(config.upstream(env)),
          usage: config.usage ?? logUsage,
          signal: request.signal,
          waitUntil: keepAlive(ctx),
        };
        if (path === "/v1/responses" && request.method === "POST") return await handleResponses(request, context);
        if (path === "/v1/responses/compact" && request.method === "POST") return await handleCompact(request, context);
        if (path === "/v1/sessions" || path.startsWith("/v1/sessions/")) {
          return await handleSessionRoute(request, path, url, context);
        }
        throw new RallyError(404, "not_found", `${request.method} ${path} is not a Rally route.`);
      } catch (error) {
        return toErrorResponse(error);
      }
    },
  };
}

/** The runtime's `waitUntil` when it has one (Workers); a no-op where none is needed (Node). */
function keepAlive(ctx: unknown): (work: Promise<unknown>) => void {
  const runtime = ctx as { waitUntil?: (work: Promise<unknown>) => void } | undefined;
  return typeof runtime?.waitUntil === "function" ? (work) => runtime.waitUntil!(work) : () => {};
}

async function authenticate(config: RallyServerConfig, request: Request, env: Env): Promise<Caller> {
  const result = await config.authenticate(request, env);
  if (result === null) {
    throw new RallyError(401, "invalid_api_key", "The API key is missing or not valid. Send it as Authorization: Bearer <key>.");
  }
  if ("refuse" in result) {
    const { status, code, message } = result.refuse;
    throw new RallyError(status, code, message ?? (code === "insufficient_credits"
      ? "This account has no credit left. Buy credits to continue."
      : `The request was refused (${code}).`));
  }
  return result;
}

/** The bearer token on a request, or null. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() ?? null;
}

/**
 * An `authenticate` port over a fixed list of keys, read from a secret as a
 * comma-separated list. Every key belongs to one account, `self`. The key id is
 * the first 12 hex characters of the key's SHA-256, so logs never hold a key.
 */
export function staticKeys(keys: (env: Env) => unknown): RallyServerConfig["authenticate"] {
  return async (request, env) => {
    const presented = bearerToken(request);
    if (!presented) return null;
    const configured = String(keys(env) ?? "").split(",").map((key) => key.trim()).filter((key) => key.length > 0);
    const presentedHash = await sha256Hex(presented);
    for (const key of configured) {
      if ((await sha256Hex(key)) === presentedHash) return { accountId: "self", keyId: presentedHash.slice(0, 12) };
    }
    return null;
  };
}

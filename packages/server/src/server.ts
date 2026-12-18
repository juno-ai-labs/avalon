import { buildOpenApi, RALLY_API_VERSION } from "@rally/contracts";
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

/** Where Rally's documentation lives, for every deployment: the server is the same code. */
const DOCS_URL = "https://github.com/juno-ai-labs/avalon/tree/main/docs";

/**
 * The deployment's API catalog (RFC 9727): its one API, with the OpenAPI
 * document, the docs and the health check, so an agent can find the API from
 * the host alone. A HEAD answers with the Link header the RFC asks for.
 */
function apiCatalog(origin: string, method: string): Response {
  const headers = {
    "content-type": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    link: '</.well-known/api-catalog>; rel="api-catalog"',
    "access-control-allow-origin": "*",
  };
  if (method === "HEAD") return new Response(null, { headers });
  const catalog = {
    linkset: [
      {
        anchor: `${origin}/v1`,
        "service-desc": [{ href: `${origin}/openapi.json`, type: "application/openapi+json" }],
        "service-doc": [{ href: DOCS_URL, type: "text/html" }],
        status: [{ href: `${origin}/health`, type: "text/plain" }],
      },
    ],
  };
  return new Response(JSON.stringify(catalog), { headers });
}

/** The OpenAPI document, built once per isolate on first request: it depends only on the schemas. */
let openApi: string | undefined;

/**
 * The Rally API as one `fetch` handler. Everything a self-hoster can change is
 * a function or object passed here; there is no class to extend
 * (PRD key design decision 13).
 */
export function createRallyServer(config: RallyServerConfig): RallyServer {
  // NaN fails both comparisons, so a value that did not parse is refused too.
  if (config.compactAt !== undefined && !(config.compactAt > 0 && config.compactAt <= 1)) {
    throw new RangeError("compactAt must be a share of the model's context window, above 0 and at most 1.");
  }
  const server: RallyServer = {
    async fetch(request, env = {}, ctx) {
      try {
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/u, "");
        if (request.method === "GET" && (path === "" || path === "/health")) {
          return new Response("ok", { headers: { "content-type": "text/plain" } });
        }
        if ((request.method === "GET" || request.method === "HEAD") && path === "/.well-known/api-catalog") {
          return apiCatalog(url.origin, request.method);
        }
        if (request.method === "GET" && path === "/openapi.json") {
          // Public, so a person or an agent can read the API before holding a key.
          openApi ??= JSON.stringify(buildOpenApi(RALLY_API_VERSION));
          const document = `{"servers":[{"url":${JSON.stringify(url.origin)}}],${openApi.slice(1)}`;
          return new Response(document, { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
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
        // The route's whole promise goes to the runtime's `waitUntil`, not only
        // a stream's tail. On Workers, work tied to a request may be cancelled
        // once its caller disconnects, and a JSON route whose caller left is
        // still reading a model call it will be charged for, or running a
        // turn a removed participant handed over. Awaiting it here keeps the
        // response what the route returned; a rejection is answered below,
        // so the copy given to `waitUntil` swallows it.
        const handled = route(request, path, url, context);
        context.waitUntil(handled.catch(() => undefined));
        return await handled;
      } catch (error) {
        return toErrorResponse(error);
      }
    },
  };
  return config.requestScope ? scoped(server, config.requestScope) : server;
}

/**
 * Runs each request in a scope `open` makes: its ports receive the scope's
 * `env`, and `close` runs once the request's response and every piece of
 * work it handed to `waitUntil` have settled (the route's whole promise, a
 * stream's tail, and work handed over from inside those), not before. The
 * response never waits for it.
 */
function scoped(server: RallyServer, open: NonNullable<RallyServerConfig["requestScope"]>): RallyServer {
  return {
    async fetch(request, env = {}, ctx) {
      const runtime = keepAlive(ctx);
      const scope = open(env);
      const work: Promise<unknown>[] = [];
      const tracked = {
        waitUntil(promise: Promise<unknown>) {
          work.push(promise);
          runtime(promise);
        },
      };
      try {
        return await server.fetch(request, scope.env, tracked);
      } finally {
        const closed = (async () => {
          // Work handed over while earlier work ran is waited for too.
          for (let seen = 0; seen < work.length; ) {
            const batch = work.slice(seen);
            seen = work.length;
            await Promise.allSettled(batch);
          }
          await scope.close();
        })().catch(() => undefined);
        runtime(closed);
      }
    },
  };
}

async function route(request: Request, path: string, url: URL, context: RequestContext): Promise<Response> {
  if (path === "/v1/responses" && request.method === "POST") return handleResponses(request, context);
  if (path === "/v1/responses/compact" && request.method === "POST") return handleCompact(request, context);
  if (path === "/v1/sessions" || path.startsWith("/v1/sessions/")) return handleSessionRoute(request, path, url, context);
  throw new RallyError(404, "not_found", `${request.method} ${path} is not a Rally route.`);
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
  // The configured keys' hashes, kept for the value they came from: the secret
  // is the same on every request, so it is hashed once per isolate, and a
  // changed secret is hashed afresh. A failed hash is not kept.
  let hashed: { from: string; hashes: Promise<string[]> } | null = null;
  const configuredHashes = (from: string): Promise<string[]> => {
    if (hashed?.from === from) return hashed.hashes;
    const listed = from.split(",").map((key) => key.trim()).filter((key) => key.length > 0);
    const entry = { from, hashes: Promise.all(listed.map((key) => sha256Hex(key))) };
    hashed = entry;
    entry.hashes.catch(() => {
      if (hashed === entry) hashed = null;
    });
    return entry.hashes;
  };
  return async (request, env) => {
    const presented = bearerToken(request);
    if (!presented) return null;
    const [presentedHash, configured] = await Promise.all([sha256Hex(presented), configuredHashes(String(keys(env) ?? ""))]);
    // Hashes are compared, never the keys, so how long a comparison takes says
    // nothing about a configured key's characters.
    return configured.includes(presentedHash) ? { accountId: "self", keyId: presentedHash.slice(0, 12) } : null;
  };
}

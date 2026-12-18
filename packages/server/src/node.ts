import { lookup as dnsLookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { Agent, setGlobalDispatcher } from "undici";
import { isPrivateAddress, PRIVATE_ADDRESS_REFUSED } from "./sessions/mcp";

/**
 * How long Node's `fetch` keeps an idle connection to the upstream open: 60
 * seconds, by founder decision (2026-12-17). Node's own default is 4 seconds
 * when the server sends no Keep-Alive hint, so a developer who paused longer
 * than that between requests paid a new TCP and TLS handshake to OpenRouter
 * before the model call. Workers keeps its own connections and is unaffected.
 */
export const UPSTREAM_KEEP_ALIVE_MS = 60_000;

/**
 * Makes every `fetch` in this process keep idle connections for
 * `UPSTREAM_KEEP_ALIVE_MS`. Process-wide, so a Node entry calls it once at start.
 */
export function keepUpstreamAlive(): void {
  setGlobalDispatcher(new Agent({ keepAliveTimeout: UPSTREAM_KEEP_ALIVE_MS }));
}

/**
 * A `fetch` for the `fetchMcp` port that refuses to connect to a private
 * address. The check runs on the addresses the name resolved to, inside the
 * connection itself, so what is checked is what is dialed: a name that
 * resolves inward, or resolves differently by the time of the call, is
 * refused. A name with any private address is refused. An address literal is
 * not looked up; `isPrivateAddress` refuses those when the tool is defined.
 * `lookup` is Node's resolver unless one is given.
 */
export function publicAddressFetch(lookup: LookupFunction = dnsLookup as LookupFunction): typeof fetch {
  const checked: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, options, (error, address, family) => {
      if (error) {
        callback(error, address, family);
        return;
      }
      const addresses = Array.isArray(address) ? (address as LookupAddress[]).map((entry) => entry.address) : [address];
      if (addresses.some((ip) => isPrivateAddress(`http://${ip.includes(":") ? `[${ip}]` : ip}/`))) {
        callback(Object.assign(new Error(`${hostname} resolves to a private address.`), { code: PRIVATE_ADDRESS_REFUSED }), address, family);
        return;
      }
      callback(null, address, family);
    });
  };
  const dispatcher = new Agent({ connect: { lookup: checked } });
  return (input, init) => fetch(input, { ...init, dispatcher } as RequestInit);
}

/** What Workers passes as `ctx`: work handed to `waitUntil` outlives the response. */
export interface NodeContext {
  waitUntil(work: Promise<unknown>): void;
}

export type FetchHandler = (request: Request, ctx: NodeContext) => Promise<Response> | Response;

/** Each server's responses and `waitUntil` work not yet settled, for `drainNode`. */
const unsettled = new WeakMap<Server, Set<Promise<unknown>>>();

/**
 * Serves a `fetch` handler with Node's HTTP server, so the same Rally server
 * runs on Node as on Workers. The request's signal aborts when the client
 * goes away, which is how a running turn notices a dropped connection. Pass
 * `ctx` on to the Rally server: its `waitUntil` is what `drainNode` waits for.
 */
export function serveNode(handler: FetchHandler, options: { port: number; hostname?: string }): Promise<Server> {
  const work = new Set<Promise<unknown>>();
  const track = (promise: Promise<unknown>) => {
    const settled = promise.then(() => undefined, () => undefined);
    work.add(settled);
    void settled.then(() => work.delete(settled));
  };
  const ctx: NodeContext = { waitUntil: track };
  const server = createServer((incoming, outgoing) => {
    track(respond(handler, ctx, incoming, outgoing));
  });
  unsettled.set(server, work);
  return new Promise((resolve) => {
    server.listen(options.port, options.hostname ?? "0.0.0.0", () => resolve(server));
  });
}

/**
 * Stops a `serveNode` server the way a host's redeploy asks (SIGTERM): it
 * takes no new connection, closes idle ones, and resolves once every response
 * has ended and every piece of work handed to `waitUntil` has settled, so a
 * running turn finishes and is released rather than left to be reported
 * interrupted. It waits as long as that takes; the host's own grace period,
 * after which it kills the process, is the bound.
 */
export async function drainNode(server: Server): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeIdleConnections();
  const work = unsettled.get(server) ?? new Set();
  while (work.size > 0) await Promise.all(work);
  // A keep-alive connection that served a response since is idle now.
  server.closeIdleConnections();
  await closed;
}

async function respond(handler: FetchHandler, ctx: NodeContext, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const controller = new AbortController();
  outgoing.on("close", () => {
    if (!outgoing.writableFinished) controller.abort();
  });
  const host = incoming.headers.host ?? "localhost";
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const entry of value) headers.append(name, entry);
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  let request: Request;
  try {
    request = new Request(`http://${host}${incoming.url ?? "/"}`, {
      method: incoming.method ?? "GET",
      headers,
      signal: controller.signal,
      ...(hasBody ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
    } as RequestInit);
  } catch {
    // A Host header or target that makes no URL. Answer it, or the socket
    // stays open with nothing to end it.
    outgoing.statusCode = 400;
    outgoing.end();
    return;
  }
  let response: Response;
  try {
    response = await handler(request, ctx);
  } catch {
    outgoing.statusCode = 500;
    outgoing.end();
    return;
  }
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => outgoing.setHeader(name, value));
  outgoing.flushHeaders();
  if (!response.body) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!outgoing.write(value)) await new Promise((resolve) => outgoing.once("drain", resolve));
    }
  } catch {
    // The client went away mid-stream.
  } finally {
    outgoing.end();
  }
}

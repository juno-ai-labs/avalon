import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { Agent, setGlobalDispatcher } from "undici";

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

export type FetchHandler = (request: Request) => Promise<Response> | Response;

/**
 * Serves a `fetch` handler with Node's HTTP server, so the same Rally server
 * runs on Node as on Workers. The request's signal aborts when the client
 * goes away, which is how a running turn notices a dropped connection.
 */
export function serveNode(handler: FetchHandler, options: { port: number; hostname?: string }): Promise<Server> {
  const server = createServer((incoming, outgoing) => {
    void respond(handler, incoming, outgoing);
  });
  return new Promise((resolve) => {
    server.listen(options.port, options.hostname ?? "0.0.0.0", () => resolve(server));
  });
}

async function respond(handler: FetchHandler, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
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
  const request = new Request(`http://${host}${incoming.url ?? "/"}`, {
    method: incoming.method ?? "GET",
    headers,
    signal: controller.signal,
    ...(hasBody ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
  } as RequestInit);
  let response: Response;
  try {
    response = await handler(request);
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

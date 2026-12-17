import type { Server } from "node:http";
import { inject } from "vitest";
import type { RallyServerConfig } from "../../src/config";
import { drainNode, serveNode } from "../../src/node";
import { postgresStore } from "../../src/store/postgres";
import type { PostgresStoreOptions } from "../../src/store/postgres";
import type { SessionStore } from "../../src/store/types";
import { createRallyServer, staticKeys } from "../../src/server";
import type { FakeUpstream } from "./upstream";

export const API_KEY = "rk_test_key";
/** A fixed 32-byte test key, base64. Not a secret: it encrypts test tokens only. */
export const CREDENTIAL_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

export interface RunningRally {
  url: string;
  store: SessionStore;
  request(path: string, init?: { method?: string; body?: unknown; key?: string; stream?: boolean }): Promise<Response>;
  json<T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown; key?: string }): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
  /** Stops the server as a SIGTERM does on Node: see `drainNode`. */
  drain(): Promise<void>;
}

export function testStore(options: PostgresStoreOptions = {}): SessionStore {
  return postgresStore(inject("databaseUrl"), options);
}

/** The Rally server on Node, over the test database and a fake upstream. */
export async function startRally(input: {
  upstream: FakeUpstream;
  store?: SessionStore;
  config?: Partial<RallyServerConfig>;
}): Promise<RunningRally> {
  const store = input.store ?? testStore();
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: input.upstream.url, apiKey: "or-test" }),
    store: () => store,
    credentialKey: () => CREDENTIAL_KEY,
    allowPrivateMcpAddresses: true,
    usage: { record: () => undefined },
    ...input.config,
  });
  const server: Server = await serveNode((request, ctx) => rally.fetch(request, {}, ctx), { port: 0, hostname: "127.0.0.1" });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const request = (path: string, init: { method?: string; body?: unknown; key?: string; stream?: boolean } = {}) =>
    fetch(`${url}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${init.key ?? API_KEY}`,
        "content-type": "application/json",
        ...(init.stream ? { accept: "text/event-stream" } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return {
    url,
    store,
    request,
    async json<T>(path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
      const response = await request(path, init);
      return { status: response.status, body: (await response.json()) as T };
    },
    drain: () => drainNode(server),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Reads a server-sent event stream into its events. */
export async function readEvents(response: Response): Promise<{ event: string; data: Record<string, unknown> }[]> {
  const text = await response.text();
  return text
    .split(/\n\n/u)
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const event = /^event: (.*)$/mu.exec(block)?.[1] ?? "";
      const data = /^data: (.*)$/mu.exec(block)?.[1] ?? "{}";
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
}

import type { Server } from "node:http";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { RallyServerConfig, UsageEvent } from "../src/config";
import { serveNode } from "../src/node";
import { createRallyServer, staticKeys } from "../src/server";
import type { SessionStore } from "../src/store/types";
import { EchoMcpServer } from "./helpers/mcp";
import { API_KEY, CREDENTIAL_KEY, readEvents, testStore } from "./helpers/rally";
import { latch, pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// What a turn waits for on its way to the answer, counted rather than timed
// (docs/testing.md): which MCP requests are open together, which store calls
// a call makes, and what is sent before the work that follows it. Each
// server records what it hands to `waitUntil`, and `settled` waits for it.

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };
type Recorded = UsageEvent & { held: boolean };

const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const never = new Promise<never>(() => undefined);

const running: { stop(): Promise<void> }[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  warn.mockRestore();
  for (const thing of running.splice(0).reverse()) await thing.stop();
});

const logged = (event: string) =>
  warn.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>).filter((line) => line.event === event);

interface StoreCall {
  method: string;
  args: unknown[];
}

/** The store, with every call it is asked to make recorded in order. */
function counted(inner: SessionStore, calls: StoreCall[]): SessionStore {
  // Over an empty object: a proxy may not replace a read-only own property, as `pauseStore` defines.
  return new Proxy({} as SessionStore, {
    get(_target, property) {
      const value = Reflect.get(inner, property) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push({ method: String(property), args });
        return (value as (...args: unknown[]) => unknown).apply(inner, args);
      };
    },
  });
}

async function setUp(options: { config?: Partial<RallyServerConfig>; wrap?: (store: SessionStore) => SessionStore; usage?: (event: UsageEvent) => Promise<unknown> | void } = {}) {
  const upstream = await new FakeUpstream().start();
  const mcp = await new EchoMcpServer().start();
  const calls: StoreCall[] = [];
  const store = counted((options.wrap ?? ((inner) => inner))(testStore()), calls);
  const recorded: Recorded[] = [];
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    store: () => store,
    credentialKey: () => CREDENTIAL_KEY,
    allowPrivateMcpAddresses: true,
    usage: {
      record: async (event) => {
        const entry = { ...event, held: true };
        recorded.push(entry);
        calls.push({ method: "usage.record", args: [event] });
        const verdict = await options.usage?.(event);
        entry.held = false;
        return verdict as void;
      },
    },
    ...options.config,
  });
  const kept: Promise<unknown>[] = [];
  /** Waits for every piece of work the server handed to `waitUntil`, including work added meanwhile. */
  const settled = async () => {
    for (let done = 0; done < kept.length;) {
      const batch = kept.slice(done);
      done = kept.length;
      await Promise.allSettled(batch);
    }
  };
  const server: Server = await serveNode((request) => rally.fetch(request, {}, { waitUntil: (work: Promise<unknown>) => void kept.push(work) }), { port: 0, hostname: "127.0.0.1" });
  running.push({ stop: () => upstream.stop() }, { stop: () => mcp.stop() }, {
    stop: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const request = (path: string, init: { method?: string; body?: unknown; stream?: boolean } = {}) =>
    fetch(`${url}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json", ...(init.stream ? { accept: "text/event-stream" } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const json = async <T = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await request(path, init);
    return { status: response.status, body: (await response.json()) as T };
  };
  const create = async (participants: Record<string, unknown>[], agent: Record<string, unknown> = {}) => {
    const created = await json<{ id: string }>("/v1/sessions", { body: { agent: { model: MODEL, ...agent }, participants } });
    expect(created.status).toBe(200);
    return created.body.id;
  };
  const post = async (id: string, events: Record<string, unknown>[]) => {
    const response = await json<{ data: Event[] }>(`/v1/sessions/${id}/events`, { body: { events } });
    expect(response.status).toBe(200);
    return response.body.data;
  };
  return { upstream, mcp, store, calls, recorded, settled, request, json, create, post };
}

/** A participant with a personal MCP server at `url`, labelled `label`. */
const withServer = (id: string, name: string, label: string, url: string) => ({
  id, name, tools: [{ type: "mcp", server_label: label, server_url: url, authorization: `${id}-token` }],
});
const say = (author: string, content: string, reply?: string) => ({ type: "session.input.message", author, content, ...(reply ? { reply } : {}) });
const methods = (calls: StoreCall[]) => calls.map((call) => call.method);
/** The items of every event an append was asked to write, by append. */
const appendedItems = (calls: StoreCall[]) =>
  calls.filter((call) => call.method === "append").map((call) =>
    ((call.args[2] as { entries: { events: Event[] }[] }).entries.flatMap((entry) => entry.events)).map((event) => event.item).filter((item) => item !== undefined),
  );

/** The session's MCP receipts' statuses, read from the table: a load reads only the running turn's. */
async function receiptStatuses(sessionId: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: inject("databaseUrl") });
  await client.connect();
  try {
    const { rows } = await client.query<{ status: string }>(`SELECT status FROM rally_tool_receipts WHERE session_id = $1 ORDER BY created_at, key`, [sessionId]);
    return rows.map((row) => row.status);
  } finally {
    await client.end();
  }
}

/** A server-sent event stream read as it arrives. */
function reading(response: Response) {
  const events: Event[] = [];
  const done = (async () => {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) return;
      buffer += value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const data = /^data: (.*)$/mu.exec(block)?.[1];
        if (data) events.push(JSON.parse(data) as Event);
      }
    }
  })();
  return { events, done };
}

describe("MCP tools on a turn's way to its answer", () => {
  it("lists every participant's uncached server at once, while the decision on the message is still open", async () => {
    const { upstream, mcp, settled, create, post } = await setUp();
    // The listings started when the session was created fail, so the turn lists them itself.
    mcp.failWith = 503;
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url), withServer("p_theo", "Theo", "crm", mcp.url), withServer("p_ana", "Ana", "wiki", mcp.url)]);
    await settled();
    expect(logged("rally_mcp_list_failed").map((line) => line.server_label).sort()).toEqual(["crm", "docs", "wiki"]);
    mcp.failWith = null;

    const listed = latch();
    const decided = latch();
    mcp.hold["tools/list"] = listed.promise;
    upstream.decisionHold = decided.promise;
    upstream.queue({ text: "Here." });
    const answered = post(id, [say("p_maya", "Atlas, what do we have?")]);
    await until(() => mcp.open["tools/list"] === 3, "the three servers are listed together");
    expect(upstream.decisions).toHaveLength(1);
    expect(upstream.responses).toHaveLength(0);
    decided.open();
    listed.open();
    expect((await answered).map((event) => event.type)).toContain("session.turn.completed");

    // The tools are in the catalog's order (participants by id), whatever order the listings ended in.
    const tools = (upstream.responses[0]!.tools as { name: string }[]).map((tool) => tool.name);
    expect(tools).toEqual(["wiki__whoami", "wiki__add", "docs__whoami", "docs__add", "crm__whoami", "crm__add"]);
  });

  it("lists a server when its participant joins, so the next turn lists none", async () => {
    const { upstream, mcp, settled, json, create, post } = await setUp();
    const crm = await new EchoMcpServer().start();
    running.push({ stop: () => crm.stop() });
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url)]);
    await settled();
    expect(mcp.requests.filter((method) => method === "tools/list")).toHaveLength(1);

    const joined = await json(`/v1/sessions/${id}/participants/p_theo`, { method: "PUT", body: withServer("p_theo", "Theo", "crm", crm.url) });
    expect(joined.status).toBe(200);
    await settled();
    expect(crm.requests).toEqual(["initialize", "notifications/initialized", "tools/list"]);

    upstream.queue({ text: "Here." });
    await post(id, [say("p_theo", "Atlas, what do we have?", "always")]);
    expect(mcp.requests.filter((method) => method === "tools/list")).toHaveLength(1);
    expect(crm.requests.filter((method) => method === "tools/list")).toHaveLength(1);
    expect((upstream.responses[0]!.tools as { name: string }[]).map((tool) => tool.name)).toEqual(["docs__whoami", "docs__add", "crm__whoami", "crm__add"]);
  });

  it("leaves a server that never answers its listing out of the turn, and logs it", async () => {
    const { upstream, mcp, settled, create, post } = await setUp({ config: { mcpTimeoutMs: 200 } });
    const crm = await new EchoMcpServer().start();
    running.push({ stop: () => crm.stop() });
    mcp.hold["tools/list"] = never;
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url), withServer("p_theo", "Theo", "crm", crm.url)]);
    await settled();

    upstream.queue({ text: "Here." });
    const events = await post(id, [say("p_maya", "Atlas, what do we have?", "always")]);
    expect(events.map((event) => event.type)).toContain("session.turn.completed");
    expect((upstream.responses[0]!.tools as { name: string }[]).map((tool) => tool.name)).toEqual(["crm__whoami", "crm__add"]);
    // Once when the session was created, once by the turn.
    expect(logged("rally_mcp_list_failed")).toEqual([
      expect.objectContaining({ server_label: "docs", timed_out: true }),
      expect.objectContaining({ server_label: "docs", timed_out: true }),
    ]);
  });

  it("answers a call whose server never answers as an unknown outcome, and logs it", async () => {
    const { upstream, mcp, settled, create, post } = await setUp({ config: { mcpTimeoutMs: 200 } });
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url)]);
    await settled();
    mcp.hold["tools/call"] = never;
    upstream.queue({ calls: [{ name: "docs__add", arguments: { a: 1, b: 2 } }] }, { text: "It did not answer." });

    const events = await post(id, [say("p_maya", "Atlas, add them.", "always")]);
    const item = events.find((event) => event.type === "session.item.done" && event.item?.type === "mcp_call")!.item!;
    expect(JSON.parse(String(item.error))).toMatchObject({ error: { code: "mcp_call_outcome_unknown" } });
    expect(logged("rally_mcp_timeout")).toEqual([{ event: "rally_mcp_timeout", server_label: "docs", phase: "call", kind: "unknown" }]);
    expect(await receiptStatuses(id)).toEqual(["unknown"]);
  });

  it("makes a step's three MCP calls at once, shows each live once, and stores them in one append in call order with their receipts settled", async () => {
    const { upstream, mcp, calls, settled, request, create } = await setUp();
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url)]);
    await settled();
    const answered = latch();
    mcp.hold["tools/call"] = answered.promise;
    upstream.queue(
      { calls: [{ name: "docs__add", arguments: { a: 1, b: 2 } }, { name: "docs__add", arguments: { a: 3, b: 4 } }, { name: "docs__whoami" }] },
      { text: "Three and seven." },
    );
    calls.length = 0;

    const stream = reading(await request(`/v1/sessions/${id}/events`, { body: { events: [say("p_maya", "Atlas, add them.", "always")] }, stream: true }));
    await until(() => mcp.open["tools/call"] === 3, "the three calls are open together");
    // Each is shown as it starts, before any of them is answered.
    await until(() => stream.events.filter((event) => event.type === "session.item.added" && event.item?.type === "mcp_call").length === 3, "the three calls are shown");
    expect(stream.events.filter((event) => event.type === "session.item.added" && event.item?.type === "mcp_call").map((event) => event.item!.status)).toEqual(["in_progress", "in_progress", "in_progress"]);
    answered.open();
    await stream.done;

    const done = stream.events.filter((event) => event.type === "session.item.done" && event.item?.type === "mcp_call").map((event) => event.item!);
    expect(done.map((item) => item.output)).toEqual(["3", "7", "Bearer p_maya-token"]);
    expect(stream.events.filter((event) => event.type === "session.item.added" && event.item?.type === "mcp_call")).toHaveLength(3);
    const written = appendedItems(calls).filter((items) => items.some((item) => item!.type === "mcp_call"));
    expect(written).toHaveLength(1);
    expect(written[0]!.map((item) => item!.call_id)).toEqual(done.map((item) => item.call_id));
    expect(methods(calls).filter((method) => method === "settleReceipt")).toEqual([]);
    expect(await receiptStatuses(id)).toEqual(["succeeded", "succeeded", "succeeded"]);
  });

  it("starts a call's receipt while its credential is still being read", async () => {
    let paused = false;
    let reading: ReturnType<typeof pauseStore<"getCredential">> | null = null;
    const { upstream, mcp, calls, settled, create, post } = await setUp({
      wrap: (inner) => (reading = pauseStore(inner, "getCredential", { when: () => paused })).store,
    });
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url)]);
    await settled();
    paused = true;
    upstream.queue({ calls: [{ name: "docs__whoami" }] }, { text: "Yours." });

    const events = post(id, [say("p_maya", "Atlas, whose is it?", "always")]);
    await until(() => methods(calls).includes("startReceipt"), "the receipt is started");
    expect(reading!.arrived()).toBeGreaterThan(0);
    reading!.open();
    expect((await events).find((event) => event.item?.type === "mcp_call")!.item).toMatchObject({ output: "Bearer p_maya-token" });
  });

  it("opens the MCP session while the model is still streaming the step that calls it", async () => {
    const { upstream, mcp, settled, create, post } = await setUp();
    const id = await create([withServer("p_maya", "Maya", "docs", mcp.url)]);
    await settled();
    const from = mcp.requests.length;
    const streaming = latch();
    upstream.queue({ calls: [{ name: "docs__whoami" }], hold: streaming.promise }, { text: "Yours." });

    const events = post(id, [say("p_maya", "Atlas, whose is it?", "always")]);
    await until(() => mcp.requests.slice(from).includes("notifications/initialized"), "the session is opened");
    expect(upstream.responses).toHaveLength(1);
    streaming.open();
    await events;
    // The call follows the handshake; it is never sent beside it.
    expect(mcp.requests.slice(from)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
  });
});

describe("what a turn sends before the work that follows it", () => {
  it("stores a turn's answer with its release, in no append of its own", async () => {
    const { upstream, calls, create, post } = await setUp();
    const id = await create([{ id: "p_maya", name: "Maya" }]);
    upstream.queue({ text: "Hello, Maya." });
    calls.length = 0;

    await post(id, [say("p_maya", "Atlas, hello.", "always")]);
    expect(methods(calls).filter((method) => method === "append" || method === "releaseTurn")).toEqual(["append", "releaseTurn"]);
    const released = calls.find((call) => call.method === "releaseTurn")!.args[3] as { events: Event[] };
    expect(released.events.map((event) => [event.type, event.item?.type])).toEqual([
      ["session.item.done", "message"],
      ["session.turn.completed", undefined],
    ]);
  });

  it("sends a session turn's end and releases the session before its last model call is recorded, and a refusal then changes nothing", async () => {
    const recording = latch();
    const { upstream, store, calls, recorded, settled, create, post } = await setUp({
      usage: async (event) => {
        await recording.promise;
        return event.kind === "inference" ? { refuse: "insufficient_credits" } : undefined;
      },
    });
    const id = await create([{ id: "p_maya", name: "Maya" }]);
    upstream.queue({ text: "Hello, Maya.", cost: 0.002 }, { text: "Hello again.", cost: 0.003 });
    calls.length = 0;

    const first = await post(id, [say("p_maya", "Atlas, hello.", "always")]);
    expect(first.map((event) => event.type)).toContain("session.turn.completed");
    expect(recorded.map((event) => [event.kind, event.held])).toEqual([["inference", true]]);
    // Sent once the release is: on a request's one connection, the release does not wait behind the ledger.
    expect(methods(calls).filter((method) => method === "releaseTurn" || method === "usage.record")).toEqual(["releaseTurn", "usage.record"]);
    // The session is free: the next turn runs while the first call's record is still held.
    const second = await post(id, [say("p_maya", "Atlas, again.", "always")]);
    expect(second.map((event) => event.type)).toContain("session.turn.completed");
    recording.open();
    await settled();
    expect(recorded.map((event) => [event.cost, event.held])).toEqual([[0.002, false], [0.003, false]]);
    expect((await store.load("self", id))!.session.usageCostMicro).toBe(5000);
  });

  it("sends a stateless response's completion before its last model call is recorded, and a refusal then changes nothing", async () => {
    const recording = latch();
    const { upstream, recorded, settled, json, request } = await setUp({
      usage: async () => {
        await recording.promise;
        return { refuse: "insufficient_credits" };
      },
    });
    const body = { model: MODEL, input: [{ role: "user", content: "Atlas, hello." }] };
    upstream.queue({ text: "Hello." }, { text: "Hello, streamed." });

    const answered = await json<{ status: string }>("/v1/responses", { body });
    expect(answered).toMatchObject({ status: 200, body: { status: "completed" } });
    const streamed = await readEvents(await request("/v1/responses", { body: { ...body, stream: true }, stream: true }));
    expect(streamed.at(-1)).toMatchObject({ event: "response.completed", data: { response: { status: "completed" } } });
    expect(recorded.map((event) => event.held)).toEqual([true, true]);
    recording.open();
    await settled();
    expect(recorded.map((event) => event.held)).toEqual([false, false]);
  });

  it("answers a compaction before its call is recorded", async () => {
    const recording = latch();
    const { upstream, recorded, settled, json } = await setUp({ usage: () => recording.promise });
    upstream.queue({ text: "Maya said hello." });

    const compacted = await json<{ output: Record<string, unknown>[] }>("/v1/responses/compact", {
      body: { model: MODEL, input: [{ role: "user", content: "Atlas, hello." }, { role: "user", content: "Atlas, still there?" }] },
    });
    expect(compacted.status).toBe(200);
    expect(recorded.map((event) => [event.kind, event.held])).toEqual([["compaction", true]]);
    recording.open();
    await settled();
    expect(recorded.map((event) => event.held)).toEqual([false]);
  });

  it("answers a stateless stream with 200 once the upstream accepts the call, and ends it with response.failed when its first event is an error", async () => {
    const { upstream, request } = await setUp();
    upstream.queue({ errorEvent: { code: "server_error", message: "Overloaded." } });

    const response = await request("/v1/responses", { body: { model: MODEL, input: [{ role: "user", content: "Atlas, hello." }], stream: true }, stream: true });
    expect(response.status).toBe(200);
    const events = await readEvents(response);
    expect(events.at(-1)).toMatchObject({ event: "response.failed", data: { response: { status: "failed", error: { code: "upstream_error", message: "The upstream failed (server_error)." } } } });
  });

  it("fails a session turn whose model call's first event is an error, with the session's failure events", async () => {
    const { upstream, create, post } = await setUp();
    const id = await create([{ id: "p_maya", name: "Maya" }]);
    upstream.queue({ errorEvent: { code: "server_error", message: "Overloaded." } });

    const events = await post(id, [say("p_maya", "Atlas, hello.", "always")]);
    expect(events.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (server_error)." } });
  });
});

import type { Server } from "node:http";
import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageEvent } from "../src/config";
import { serveNode } from "../src/node";
import { API_KEY, CREDENTIAL_KEY, readEvents, testStore } from "./helpers/rally";
import { createRallyServer, staticKeys } from "../src/server";
import type { RallyServer } from "../src/server";
import { FakeUpstream } from "./helpers/upstream";

// Every model call the upstream charged for reaches the usage port once,
// including a call that failed and one the caller walked away from.
//
// These tests run on Node, where nothing cancels work a request left behind.
// So they prove that Rally hands that work to the runtime's `waitUntil` (each
// server here records what it is given, and a test awaits it), not that
// Workers then keeps the request alive after the caller disconnects. That, and
// its 30-second limit, only workerd could show.
//
// Every wait in this file is on work Rally registered, never on a pause, so the
// file's one deadline is Vitest's default test timeout.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

interface Metered {
  upstream: FakeUpstream;
  rally: RallyServer;
  recorded: UsageEvent[];
  /** Resolves once every piece of work the server handed to `waitUntil` has settled, including work added meanwhile. */
  settled(): Promise<void>;
  /** The handler's `ctx`, recording what it is given. */
  ctx: { waitUntil(work: Promise<unknown>): void };
}

async function setUp(record: (event: UsageEvent) => void | { refuse: "insufficient_credits" } = () => undefined): Promise<Metered> {
  const upstream = await new FakeUpstream().start();
  running.push({ stop: () => upstream.stop() });
  const recorded: UsageEvent[] = [];
  const store = testStore();
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    store: () => store,
    credentialKey: () => CREDENTIAL_KEY,
    usage: { record: async (event) => { recorded.push(event); return record(event); } },
  });
  const kept: Promise<unknown>[] = [];
  const settled = async () => {
    for (let done = 0; done < kept.length;) {
      const batch = kept.slice(done);
      done = kept.length;
      await Promise.allSettled(batch);
    }
  };
  return { upstream, rally, recorded, settled, ctx: { waitUntil: (work) => void kept.push(work) } };
}

/** Serves the server on Node with the recording `ctx`, as a Worker would be given one. */
async function serve(metered: Metered) {
  const server: Server = await serveNode((request) => metered.rally.fetch(request, {}, metered.ctx), { port: 0, hostname: "127.0.0.1" });
  running.push({
    stop: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const request = (path: string, body?: unknown, init: { method?: string; stream?: boolean; signal?: AbortSignal } = {}) =>
    fetch(`${url}${path}`, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${API_KEY}`,
        "content-type": "application/json",
        ...(init.stream ? { accept: "text/event-stream" } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
  const json = async <T = Record<string, unknown>>(path: string, body?: unknown, method?: string) => {
    const response = await request(path, body, method ? { method } : {});
    return { status: response.status, body: (await response.json()) as T };
  };
  return { request, json };
}

/** A request straight to the handler, as the Workers runtime calls it. */
function direct(metered: Metered, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return metered.rally.fetch(
    new Request(`http://rally.test${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }),
    {},
    metered.ctx,
  );
}

/** A promise the test resolves, for a model call held open until the test has acted. */
function gate(): { hold: Promise<void>; release(): void } {
  let release = () => undefined as void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { hold, release };
}

const participants = [
  { id: "p_maya", name: "Maya" },
  { id: "p_theo", name: "Theo" },
];

/** Starts a streamed request and walks away after the first text delta, having stopped reading for `stallMs`. */
async function abandonAfterFirstDelta(request: Awaited<ReturnType<typeof serve>>["request"], path: string, body: unknown, stallMs = 0): Promise<void> {
  const controller = new AbortController();
  const response = await request(path, body, { stream: true, signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!/output_text\.delta/u.test(text)) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The stream ended before any text.");
    text += decoder.decode(value, { stream: true });
  }
  // Not an ordering: the time for the socket buffers to fill while Rally writes and nobody reads.
  await new Promise((resolve) => setTimeout(resolve, stallMs));
  controller.abort();
}

it("meters a model call that failed after the upstream charged for it", async () => {
  const metered = await setUp();
  const { json } = await serve(metered);
  metered.upstream.queue({ text: "Half an answer", fail: { code: "server_error", message: "The provider fell over." }, cost: 0.003 });

  const response = await json<{ error: { code: string } }>("/v1/responses", { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello" });

  expect(response.status).toBe(502);
  expect(response.body.error.code).toBe("upstream_error");
  expect(metered.recorded.map(({ kind, cost }) => ({ kind, cost }))).toEqual([{ kind: "inference", cost: 0.003 }]);
});

it("meters a stateless model call once when the caller walks away mid-stream, and starts no other", async () => {
  const metered = await setUp();
  const { request } = await serve(metered);
  // Theo's tool on Maya's turn is refused inside the request, which would otherwise call the model again.
  metered.upstream.queue({ text: "Let me check.", delayMs: 300, cost: 0.004, calls: [{ name: "theo_notes" }] });

  await abandonAfterFirstDelta(request, "/v1/responses", {
    model: "deepseek/deepseek-v4.1-flash-1214",
    participants: [participants[0], { ...participants[1], tools: [{ type: "function", name: "theo_notes", parameters: { type: "object", properties: {} } }] }],
    addressing: { mode: "always" },
    input: [{ role: "user", author: "p_maya", content: "Atlas, read Theo's notes." }],
    stream: true,
  });
  // The request's whole run has ended: anything it would have started, it has.
  await metered.settled();

  expect(metered.recorded).toHaveLength(1);
  expect(metered.recorded[0]).toMatchObject({ kind: "inference", cost: 0.004, participant: "p_maya" });
  expect(metered.upstream.responses).toHaveLength(1);
});

it("meters the call when the caller stopped reading before walking away", async () => {
  const metered = await setUp();
  const { request } = await serve(metered);
  // More than the sockets buffer, so Rally's next write is waiting for the caller when it leaves.
  metered.upstream.queue({ text: "x".repeat(6_000_000), cost: 0.006 });

  await abandonAfterFirstDelta(request, "/v1/responses", { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }, 1500);
  await metered.settled();

  expect(metered.recorded).toMatchObject([{ kind: "inference", cost: 0.006 }]);
});

it("meters a session turn's model call when the caller walks away mid-stream", async () => {
  const metered = await setUp();
  const { request, json } = await serve(metered);
  const created = await json<{ id: string }>("/v1/sessions", { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants });
  metered.upstream.queue({ text: "A long answer that takes a while.", delayMs: 300, cost: 0.005 });

  await abandonAfterFirstDelta(request, `/v1/sessions/${created.body.id}/events`, {
    events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, summarize.", reply: "always" }],
  });
  await metered.settled();

  expect(metered.recorded).toMatchObject([{ kind: "inference", cost: 0.005, participant: "p_maya" }]);
  // The session's own usage, which its budget reads, counts the call too.
  const session = await json<{ usage: { cost: number } }>(`/v1/sessions/${created.body.id}`);
  expect(session.body.usage.cost).toBe(0.005);
});

it("stops before the conversation model when the addressing decision spends the last credit", async () => {
  const metered = await setUp((event) => (event.kind === "decision" ? { refuse: "insufficient_credits" } : undefined));
  const { request, json } = await serve(metered);
  const body = { model: "deepseek/deepseek-v4.1-flash-1214", participants, input: [{ role: "user", author: "p_maya", content: "Atlas, what is the plan?" }] };

  const answered = await json("/v1/responses", body);
  const streamed = await readEvents(await request("/v1/responses", { ...body, stream: true }, { stream: true }));

  expect(answered.status).toBe(200);
  expect(answered.body).toMatchObject({ status: "incomplete", incomplete_details: { reason: "insufficient_credits" }, output: [], addressing: { decision: "agent" } });
  expect(streamed.map(({ event }) => event)).toEqual(["response.created", "response.in_progress", "response.incomplete"]);
  expect(streamed.at(-1)?.data).toMatchObject({ response: { incomplete_details: { reason: "insufficient_credits" } } });
  expect(metered.recorded.map(({ kind }) => kind)).toEqual(["decision", "decision"]);
  expect(metered.upstream.responses).toHaveLength(0);
});

it("hands a streamed call to the runtime's waitUntil, so on Workers it is metered after the caller leaves", async () => {
  const metered = await setUp();
  metered.upstream.queue({ text: "A long answer that takes a while.", delayMs: 300, cost: 0.004 });
  const controller = new AbortController();

  const response = await direct(metered, "/v1/responses", { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }, controller.signal);
  controller.abort();
  await response.body?.cancel();
  await metered.settled();

  expect(metered.recorded).toMatchObject([{ kind: "inference", cost: 0.004 }]);
});

it("hands a non-streamed request's call to waitUntil, so on Workers it is metered after the caller leaves", async () => {
  const metered = await setUp();
  const { hold, release } = gate();
  metered.upstream.queue({ text: "A long answer.", hold, cost: 0.004 });
  const controller = new AbortController();

  const answered = direct(metered, "/v1/responses", { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello" }, controller.signal);
  await vi.waitFor(() => expect(metered.upstream.responses).toHaveLength(1));
  controller.abort();
  release();
  await metered.settled();

  expect(metered.recorded).toMatchObject([{ kind: "inference", cost: 0.004 }]);
  expect((await answered).status).toBe(499);
});

it("hands a JSON-mode session turn to waitUntil, so on Workers its call is metered after the caller leaves", async () => {
  const metered = await setUp();
  const { json } = await serve(metered);
  const created = await json<{ id: string }>("/v1/sessions", { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants });
  const { hold, release } = gate();
  metered.upstream.queue({ text: "A long answer.", hold, cost: 0.005 });
  const controller = new AbortController();

  const answered = direct(metered, `/v1/sessions/${created.body.id}/events`, {
    events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, summarize.", reply: "always" }],
  }, controller.signal);
  await vi.waitFor(() => expect(metered.upstream.responses).toHaveLength(1));
  controller.abort();
  release();
  await metered.settled();

  expect(metered.recorded).toMatchObject([{ kind: "inference", cost: 0.005, participant: "p_maya" }]);
  await answered;
});

describe("the log of a usage port's failure", () => {
  // Set and restored in hooks, so a failing assertion cannot leak the spies into the next test.
  let error: MockInstance<typeof console.error>;
  let warn: MockInstance<typeof console.warn>;
  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    error.mockRestore();
    warn.mockRestore();
  });

  it("logs a usage port's unexpected failure by name, not message, on a JSON-mode session turn whose caller left", async () => {
    const metered = await setUp(() => {
      throw new TypeError("ledger write failed for postgres://ledger:hunter2@db");
    });
    const { json } = await serve(metered);
    const created = await json<{ id: string }>("/v1/sessions", { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants });
    const { hold, release } = gate();
    metered.upstream.queue({ text: "A long answer.", hold, cost: 0.005 });
    const controller = new AbortController();

    const answered = direct(metered, `/v1/sessions/${created.body.id}/events`, {
      events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, summarize.", reply: "always" }],
    }, controller.signal);
    await vi.waitFor(() => expect(metered.upstream.responses).toHaveLength(1));
    controller.abort();
    release();
    await metered.settled();
    await answered;

    const lines = error.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
    expect(lines.filter((line) => line.event === "rally_unhandled_error")).toMatchObject([{ event: "rally_unhandled_error", name: "TypeError" }]);
    expect([...error.mock.calls, ...warn.mock.calls].flat().map(String).join("\n")).not.toContain("hunter2");
  });
});

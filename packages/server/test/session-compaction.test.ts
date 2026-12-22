import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { RallyServerConfig, UsageEvent } from "../src/config";
import { serveNode } from "../src/node";
import { createRallyServer, staticKeys } from "../src/server";
import { API_KEY, CREDENTIAL_KEY, startRally, testStore } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import type { Step } from "./helpers/upstream";
import { FakeUpstream } from "./helpers/upstream";

// A session compacts once a turn that answered made a last model call past
// `compactAt` of the model's context window (design, "Sessions compact").
// The window is OpenRouter's catalog entry, which FakeUpstream serves. It
// compacts after the turn's release, under `waitUntil`: each server here
// records what it is given, and `settled` waits for it.

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const maya = {
  id: "p_maya",
  name: "Maya",
  tools: [{ type: "function", name: "run_sql", description: "Runs SQL on Maya's warehouse.", parameters: { type: "object", properties: { query: { type: "string" } } } }],
};

const running: { stop(): Promise<void> }[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  warn.mockRestore();
  for (const thing of running.splice(0)) await thing.stop();
});

interface Served {
  request(path: string, init?: { body?: unknown; stream?: boolean }): Promise<Response>;
  json<T = Record<string, unknown>>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
}

async function setUp(config: Partial<RallyServerConfig>, session: Record<string, unknown> = {}) {
  const upstream = await new FakeUpstream().start();
  upstream.contextLengths = { [MODEL]: 1000 };
  // A summary is answered by `summaries`, whenever it is asked for: it runs beside the next turn.
  const summaries: Step[] = [];
  upstream.intercept = (body) => (isSummary(body) ? summaries.shift() ?? { text: "A summary." } : undefined);
  const recorded: UsageEvent[] = [];
  const store = testStore();
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    store: () => store,
    credentialKey: () => CREDENTIAL_KEY,
    usage: { record: (event) => void recorded.push(event) },
    ...config,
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
  running.push({ stop: () => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }) }, { stop: () => upstream.stop() });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const served: Served = {
    request: (path, init = {}) => fetch(`${url}${path}`, {
      method: init.body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json", ...(init.stream ? { accept: "text/event-stream" } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    async json<T>(path: string, body?: unknown) {
      const response = await served.request(path, body === undefined ? {} : { body });
      return { status: response.status, body: (await response.json()) as T };
    },
  };
  const created = await served.json<{ id: string }>("/v1/sessions", {
    agent: { model: MODEL, instructions: "You help a team plan." }, participants: [maya, { id: "p_theo", name: "Theo" }], ...session,
  });
  expect(created.status).toBe(200);
  return { upstream, rally: served, store, recorded, summaries, settled, id: created.body.id };
}

async function post(rally: Served, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { events });
  expect(response.status).toBe(200);
  return response.body.data;
}

const isSummary = (body: Record<string, unknown>) => String(body.instructions ?? "").startsWith("You summarize a conversation");

const say = (author: string, content: string) => ({ type: "session.input.message", author, content, reply: "always" });
const logged = (event: string) => warn.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>).filter((line) => line.event === event);

describe("session compaction", () => {
  it("summarizes once past the share after the turn is released, and a later turn reads the summary and the owed tail, never the developer", async () => {
    const { upstream, rally, store, recorded, summaries, settled, id } = await setUp({ compactAt: 0.5 });
    // Under the share: 10 + 5 tokens of a 1,000-token window.
    upstream.queue({ text: "Plan A: ship Friday." });
    await post(rally, id, [say("p_maya", "Atlas, plan the launch.")]);
    await settled();
    expect(upstream.responses).toHaveLength(1);

    // Maya's next turn calls her tool and waits; Theo asks meanwhile, so his
    // turn is queued and his message sits between her call and its result.
    upstream.queue({ calls: [{ name: "run_sql" }] });
    const asked = await post(rally, id, [say("p_maya", "Atlas, and the budget?")]);
    const callId = String(asked.find((event) => event.type === "session.item.done" && event.item?.type === "function_call")!.item!.call_id);
    const queued = await post(rally, id, [say("p_theo", "Atlas, what did we decide?")]);
    expect(queued.map((event) => event.type)).toContain("session.turn.queued");
    // Her turn resumes and answers past the share: 600 + 5 tokens of 1,000.
    // Its release hands the session to Theo's turn, which runs while the
    // summary is written.
    summaries.push({ text: "Maya (p_maya) asked for a launch plan; the agent proposed shipping Friday.", cost: 0.002 });
    upstream.queue({ text: "Budget B: two thousand.", usage: { input_tokens: 600 } }, { text: "Theo, we ship Friday on budget B." });
    const carried = await post(rally, id, [{ type: "session.input.tool_result", call_id: callId, output: "budget: 2000" }]);
    expect(carried.filter((event) => event.type === "session.turn.completed")).toHaveLength(2);
    await settled();

    // Exactly one summary call. It covers what came before her call: Theo's
    // message is owed, and her call stays with its result.
    const summaryCalls = upstream.responses.filter(isSummary);
    expect(summaryCalls).toHaveLength(1);
    const summaryCall = JSON.stringify(summaryCalls[0]);
    expect(summaryCall).toContain("Atlas, plan the launch.");
    expect(summaryCall).not.toContain("what did we decide");
    expect(summaryCall).not.toContain("run_sql");
    expect((await store.load("self", id))!.items[0]).toMatchObject({ type: "compaction" });

    // The next turn reads the summary and the tail: Maya's call, Theo's message, its result and her answer.
    upstream.queue({ text: "Friday, on budget B." });
    await post(rally, id, [say("p_theo", "Atlas, recap?")]);
    const next = upstream.responses.at(-1)!;
    expect(String(next.instructions)).toContain("Maya (p_maya) asked for a launch plan; the agent proposed shipping Friday.");
    const input = JSON.stringify(next.input);
    expect(input).toContain("Atlas, what did we decide?");
    expect(input).toContain("Budget B: two thousand.");
    expect(input).toContain("budget: 2000");
    expect(input).toContain(`"call_id":"${callId}"`);
    expect(input).not.toContain("Atlas, plan the launch.");
    expect(input).not.toContain("Plan A: ship Friday.");

    // The developer never sees it: not in the turn's events, the event list, or the session.
    const seen = JSON.stringify(carried);
    expect(seen).not.toContain("compaction");
    const listed = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`);
    expect(JSON.stringify(listed.body.data)).not.toContain("compaction");
    expect(JSON.stringify(listed.body.data)).not.toContain("asked for a launch plan");
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(JSON.stringify(read.body)).not.toContain("compaction");

    // Metered once as a compaction, and counted in the session's usage: 0.001 for each of five calls, 0.002 for the summary.
    expect(recorded.filter((event) => event.kind === "compaction").map((event) => [event.cost, event.participant, event.sessionId])).toEqual([[0.002, "p_maya", id]]);
    expect(read.body.usage.cost).toBe(0.007);
  });

  it("sends the turn's end before the summary is answered", async () => {
    const { upstream, rally, store, summaries, settled, id } = await setUp({ compactAt: 0.5 });
    const summary = latch();
    summaries.push({ text: "Maya asked for one thing.", hold: summary.promise });
    upstream.queue({ text: "One.", usage: { input_tokens: 900 } });

    const response = await rally.request(`/v1/sessions/${id}/events`, { body: { events: [say("p_maya", "Atlas, one.")] }, stream: true });
    let received = "";
    const reading = (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) received += decoder.decode(chunk.value, { stream: true });
    })();
    await until(() => upstream.responses.some(isSummary), "the summary was asked for");
    await until(() => received.includes("event: session.turn.completed"), "the turn's end was sent");
    await reading;
    expect((await store.load("self", id))!.items[0]).not.toMatchObject({ type: "compaction" });

    summary.open();
    await settled();
    expect((await store.load("self", id))!.items[0]).toMatchObject({ type: "compaction" });
  });

  it("looks nothing up and writes no summary while compactAt is unset", async () => {
    const { upstream, rally, recorded, id } = await setUp({});
    upstream.queue({ text: "One.", usage: { input_tokens: 990 } }, { text: "Two.", usage: { input_tokens: 990 } });
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    await post(rally, id, [say("p_maya", "Atlas, two.")]);
    expect(upstream.responses).toHaveLength(2);
    expect(upstream.modelLookups).toEqual([]);
    expect(recorded.map((event) => event.kind)).toEqual(["inference", "inference"]);
    expect(JSON.stringify(upstream.responses[1]!.input)).toContain("Atlas, one.");
  });

  it("does not compact a turn that reached the session's budget", async () => {
    const { upstream, rally, recorded, settled, id } = await setUp({ compactAt: 0.5 }, { budget: { limit: 0.001 } });
    upstream.queue({ text: "One.", usage: { input_tokens: 900 } });
    const spent = await post(rally, id, [say("p_maya", "Atlas, one.")]);
    expect(spent.map((event) => event.type)).toContain("session.budget_reached");
    await settled();
    // The window was looked up beside the turn's call; no summary followed.
    expect(upstream.responses).toHaveLength(1);
    expect(recorded.map((event) => event.kind)).toEqual(["inference"]);
  });

  it("meters and logs a failed summary, and leaves the turn and the transcript as they were", async () => {
    const { upstream, rally, recorded, summaries, settled, id } = await setUp({ compactAt: 0.5 });
    summaries.push({ fail: { code: "overloaded", message: "The provider is overloaded." }, cost: 0.002 });
    upstream.queue({ text: "One." }, { text: "Two.", usage: { input_tokens: 900 } }, { text: "Three." });
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    const second = await post(rally, id, [say("p_maya", "Atlas, two.")]);
    await settled();
    const ended = second.map((event) => event.type);
    expect(ended).toContain("session.turn.completed");
    expect(ended).not.toContain("session.turn.failed");
    expect(logged("rally_compaction_failed")).toEqual([{ event: "rally_compaction_failed", code: "overloaded" }]);
    expect(recorded.filter((event) => event.kind === "compaction").map((event) => event.cost)).toEqual([0.002]);
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(read.body.usage.cost).toBe(0.004);

    await post(rally, id, [say("p_maya", "Atlas, three.")]);
    const third = upstream.responses[3]!;
    expect(JSON.stringify(third.input)).toContain("Atlas, one.");
    expect(String(third.instructions)).not.toContain("rally_summary");
  });

  it("skips with a logged reason when the catalog does not list the model", async () => {
    const { upstream, rally, settled, id } = await setUp({ compactAt: 0.5 });
    upstream.contextLengths = {};
    upstream.queue({ text: "One.", usage: { input_tokens: 990 } });
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    await settled();
    expect(upstream.modelLookups).toEqual([MODEL]);
    expect(upstream.responses).toHaveLength(1);
    expect(logged("rally_compaction_skipped")).toEqual([{ event: "rally_compaction_skipped", reason: "model_not_listed" }]);
  });

  it("refuses a share outside (0, 1] when the server is built, naming the option", async () => {
    const upstream = await new FakeUpstream().start();
    running.push({ stop: () => upstream.stop() });
    for (const compactAt of [0, 1.5, Number.NaN]) {
      await expect(startRally({ upstream, config: { compactAt } })).rejects.toThrow(/^compactAt must be/u);
    }
  });
});

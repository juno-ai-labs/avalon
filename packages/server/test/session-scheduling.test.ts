import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageEvent } from "../src/config";
import type { SessionStore } from "../src/store/types";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { latch, pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

const maya = {
  id: "p_maya",
  name: "Maya",
  tools: [{ type: "function", name: "run_sql", description: "Runs SQL on Maya's warehouse.", parameters: { type: "object", properties: {} } }],
};
const theo = { id: "p_theo", name: "Theo" };

type Verdict = { refuse: "insufficient_credits" } | undefined;

async function setUp(options: { store?: SessionStore; usage?: (event: UsageEvent) => Verdict; upstreamUrl?: (url: string) => string } = {}) {
  const usage = options.usage;
  const upstream = await new FakeUpstream().start();
  const baseUrl = options.upstreamUrl?.(upstream.url) ?? upstream.url;
  const rally = await startRally({
    upstream,
    ...(options.store ? { store: options.store } : {}),
    config: {
      upstream: () => ({ baseUrl, apiKey: "or-test" }),
      ...(usage ? { usage: { record: async (event: UsageEvent) => usage(event) } } : {}),
    },
  });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

async function createSession(rally: RunningRally, body: Record<string, unknown> = {}): Promise<string> {
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214", addressing: { agent_name: "Atlas" } }, participants: [maya, theo], ...body },
  });
  expect(created.status).toBe(200);
  return created.body.id;
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const types = (events: Event[]) => events.map((event) => event.type);
const modelInput = (upstream: FakeUpstream, index: number) => JSON.stringify(upstream.responses[index]!.input);

/**
 * A pass-through to the fake upstream that holds each decision call until the
 * test opens it, so a second request can write while the first is between its
 * load and its write.
 */
async function gatedDecisions(target: () => string): Promise<{ url: string; arrived: () => number; open: () => void }> {
  let arrived = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const server: Server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      if (request.url === "/decisions") {
        arrived += 1;
        await gate;
      }
      const forwarded = await fetch(`${target()}${request.url}`, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(forwarded.status, { "content-type": forwarded.headers.get("content-type") ?? "application/json" });
      response.end(Buffer.from(await forwarded.arrayBuffer()));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  running.push({ stop: () => new Promise<void>((resolve) => {
    open();
    server.closeAllConnections();
    server.close(() => resolve());
  }) });
  const address = server.address();
  return { url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, arrived: () => arrived, open };
}

describe("a retried client event", () => {
  it("starts no second turn when a respond is retried with its id", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Notes for later.", reply: "never" }]);
    const first = await post(rally, id, [{ id: "respond-1", type: "session.input.respond" }]);
    expect(types(first)).toContain("session.turn.completed");
    const retried = await post(rally, id, [{ id: "respond-1", type: "session.input.respond" }]);
    expect(retried).toEqual([]);
    expect(upstream.responses).toHaveLength(1);
  });

  it("does not cancel the next turn when a cancel is retried with its id", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    upstream.queue({ calls: [{ name: "run_sql" }] }, { calls: [{ name: "run_sql" }] });
    await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3.", reply: "always" }]);
    const cancelled = await post(rally, id, [{ id: "cancel-1", type: "session.input.cancel" }]);
    expect(types(cancelled)).toEqual(["session.item.done", "session.turn.cancelled", "session.idle"]);

    const next = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q4.", reply: "always" }]);
    expect(types(next).at(-1)).toBe("session.requires_action");
    const retried = await post(rally, id, [{ id: "cancel-1", type: "session.input.cancel" }]);
    expect(retried).toEqual([]);
    const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
    expect(read.body.status).toBe("requires_action");
  });
});

describe("a request whose load another request outdated", () => {
  it("runs its turn with a message another request stored between its load and its write", async () => {
    let upstreamUrl = "";
    const gate = await gatedDecisions(() => upstreamUrl);
    const { rally, upstream } = await setUp({ upstreamUrl: (url) => ((upstreamUrl = url), gate.url) });
    const id = await createSession(rally);

    // Maya's message goes to the decision model, which holds it after her request has loaded.
    const asked = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, what did Theo just say?", reply: "auto" }]);
    await until(() => gate.arrived() === 1, "Maya's request reached the decision model");
    await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "The launch moved to Friday.", reply: "never" }]);
    gate.open();
    const carried = await asked;

    const theos = (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events?after=0`)).body.data
      .find((event) => event.item?.content === "The launch moved to Friday.")!;
    const mayas = carried.find((event) => event.item?.content === "Atlas, what did Theo just say?")!;
    expect(theos.sequence).toBeLessThan(mayas.sequence as number);
    expect(upstream.responses).toHaveLength(1);
    expect(modelInput(upstream, 0)).toContain("The launch moved to Friday.");
  });

  it("resumes a turn with every function result when two arrive at once", async () => {
    // Each result's request loads while both calls still wait, and writes only after both have loaded.
    let staging = false;
    const pause = pauseStore(testStore(), "load", { when: () => staging, after: true });
    const { rally, upstream } = await setUp({ store: pause.store });
    const id = await createSession(rally);
    upstream.queue({ calls: [{ name: "run_sql" }, { name: "run_sql" }] }, { text: "Both are in." });
    const asked = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull both.", reply: "always" }]);
    const calls = asked.filter((event) => event.item?.type === "function_call").map((event) => String(event.item!.call_id));
    expect(calls).toHaveLength(2);
    staging = true;
    const answered = calls.map((callId, index) => post(rally, id, [{ type: "session.input.tool_result", call_id: callId, output: `[result ${index}]` }]));
    await until(() => pause.arrived() === 2, "both results' requests loaded");
    staging = false;
    pause.open();
    await Promise.all(answered);

    expect(upstream.responses).toHaveLength(2);
    const input = modelInput(upstream, 1);
    expect(input).toContain("[result 0]");
    expect(input).toContain("[result 1]");
  });
});

describe("a write that frees the session", () => {
  it("starts the next queued turn when the participant whose turn waits leaves", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Theo, here you go." });
    await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3.", reply: "always" }]);
    const queued = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, a haiku please.", reply: "always" }]);
    expect(types(queued)).toEqual(["session.item.done", "session.turn.queued"]);
    const theosTurn = queued[1]!.turn_id;

    const left = await rally.json<{ events: Event[] }>(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" });
    expect(left.status).toBe(200);
    expect(left.body.events.filter((event) => event.type === "session.turn.created").map((event) => event.turn_id)).toEqual([theosTurn]);
    expect(left.body.events.find((event) => event.type === "session.turn.completed")?.turn_id).toBe(theosTurn);
    expect(upstream.responses).toHaveLength(2);
    expect(modelInput(upstream, 1)).toContain("Atlas, a haiku please.");
  });

  it("starts the queued turn the budget held once the budget is raised", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, { budget: { limit: 0.0015 } });
    const answering = latch();
    upstream.queue({ calls: [{ name: "unknown_tool" }], cost: 0.002, hold: answering.promise }, { text: "Theo, here you go." });
    const spent = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const queued = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, a haiku please.", reply: "always" }]);
    const theosTurn = queued.find((event) => event.type === "session.turn.queued")!.turn_id;
    answering.open();
    expect(types(await spent).at(-1)).toBe("session.budget_reached");
    expect(upstream.responses).toHaveLength(1);

    // The update answers with the session and the events of the turn it started, as a removal does.
    const raised = await rally.json<{ status: string; events: Event[] }>(`/v1/sessions/${id}`, { body: { budget: { limit: 1 } } });
    expect(raised.status).toBe(200);
    expect(raised.body.status).toBe("idle");
    expect(upstream.responses).toHaveLength(2);
    expect(raised.body.events.filter((event) => event.type.startsWith("session.turn.")).map((event) => [event.type, event.turn_id])).toEqual([
      ["session.turn.created", theosTurn],
      ["session.turn.completed", theosTurn],
    ]);
    expect(raised.body.events.at(-1)!.type).toBe("session.idle");
  });
});

describe("an account out of credit", () => {
  it("leaves the queue waiting when a turn's model call spends the last credit, and starts it on the next message", async () => {
    let refuse = true;
    const { rally, upstream } = await setUp({ usage: () => (refuse ? { refuse: "insufficient_credits" } : undefined) });
    const id = await createSession(rally);
    const answering = latch();
    // A call that calls a tool, so another step would follow: the port's
    // verdict on it is read before that step. An answer's own debit runs
    // after the turn is released (founder decision, 2026-12-17), so a
    // finished answer that spends the last credit reads completed.
    upstream.queue({ calls: [{ name: "unknown_tool" }], hold: answering.promise }, { text: "Two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const queued = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, two.", reply: "always" }]);
    const theosTurn = queued.find((event) => event.type === "session.turn.queued")!.turn_id;
    answering.open();

    const stopped = await first;
    expect(stopped.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "insufficient_credits" } });
    expect(types(stopped).at(-1)).toBe("session.idle");
    expect(upstream.responses).toHaveLength(1);

    refuse = false;
    const resumed = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Topped up.", reply: "never" }]);
    expect(resumed.filter((event) => event.type === "session.turn.created").map((event) => event.turn_id)).toEqual([theosTurn]);
    expect(upstream.responses).toHaveLength(2);
  });

  it("runs one more queued turn after an answer spends the last credit, then leaves the queue waiting", async () => {
    let refuse = true;
    const { rally, upstream } = await setUp({ usage: () => (refuse ? { refuse: "insufficient_credits" } : undefined) });
    const id = await createSession(rally);
    const ask = (author: string, content: string) => post(rally, id, [{ type: "session.input.message", author, content, reply: "always" }]);
    const answering = latch();
    upstream.queue({ text: "One.", hold: answering.promise }, { text: "Two." }, { text: "Three." });
    const first = ask("p_maya", "Atlas, one.");
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    await ask("p_theo", "Atlas, two.");
    const third = (await ask("p_maya", "Atlas, three.")).find((event) => event.type === "session.turn.queued")!.turn_id;
    answering.open();

    const carried = await first;
    expect(carried.filter((event) => event.type === "session.turn.completed")).toHaveLength(2);
    expect(types(carried).at(-1)).toBe("session.idle");
    expect(upstream.responses).toHaveLength(2);

    refuse = false;
    const resumed = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Topped up.", reply: "never" }]);
    expect(resumed.filter((event) => event.type === "session.turn.completed").map((event) => event.turn_id)).toEqual([third]);
  });

  it("starts no turn when the addressing decision spends the last credit", async () => {
    const { rally, upstream } = await setUp({ usage: (event) => (event.kind === "decision" ? { refuse: "insufficient_credits" } : undefined) });
    const id = await createSession(rally);
    const events = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, are you there?" }]);
    expect(events.map((event) => [event.type, event.item?.type, event.item?.reason])).toEqual([
      ["session.item.done", "message", undefined],
      ["session.item.done", "rally:no_reply", "insufficient_credits"],
    ]);
    expect(upstream.decisions).toHaveLength(1);
    expect(upstream.responses).toHaveLength(0);
  });
});

describe("the session routes", () => {
  it("answers a path with malformed percent-encoding as an unknown route", async () => {
    const { rally } = await setUp();
    const response = await rally.json<{ error: { code: string } }>("/v1/sessions/sess_%E0%A4%A");
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("not_found");
  });

  it("answers a JSON request that failed after its write with the events it stored and the error", async () => {
    const inner = testStore();
    // The database goes away after the request's write, when the turn ends.
    const store: SessionStore = Object.create(inner, {
      releaseTurn: { value: () => Promise.reject(new Error("connection terminated")) },
    });
    const { rally, upstream } = await setUp({ store });
    const id = await createSession(rally);
    upstream.queue({ text: "Never stored." });
    const events = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, hi.", reply: "always" }]);
    expect(events[0]!.item).toMatchObject({ type: "message", content: "Atlas, hi." });
    expect(types(events)).toContain("session.turn.created");
    expect(events.at(-1)).toEqual({ type: "error", error: { code: "internal_error", message: "Rally failed while running this request." } });
  });
});

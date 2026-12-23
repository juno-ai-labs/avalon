import { afterEach, describe, expect, it, vi } from "vitest";
import type { RallyServerConfig, UsageEvent } from "../src/config";
import { EchoMcpServer } from "./helpers/mcp";
import type { RunningRally } from "./helpers/rally";
import { API_KEY, startRally, testStore } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";
import type { SessionStore } from "../src/store/types";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Partial<RallyServerConfig> = {}, { tools, ...session }: Record<string, unknown> = {}, store: SessionStore = testStore()) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config, store });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { ...session, agent: { model: "deepseek/deepseek-v4.1-flash-1214", ...(tools ? { tools } : {}) }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

describe("a steer or a cancel during a turn's last step", () => {
  it("answers a steer that arrived while a one-step turn was answering, without showing the model its delivery", async () => {
    const { rally, upstream, id } = await setUp();
    const answering = latch();
    upstream.queue({ text: "Here is one.", hold: answering.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    expect(steered.map((event) => event.type)).toEqual(["session.item.done"]);
    answering.open();

    const carried = await first;
    expect(upstream.responses).toHaveLength(2);
    const steer = (upstream.responses[1]!.input as Record<string, unknown>[]).find((item) => String(item.content).endsWith("Make it two."));
    expect(steer).toEqual({
      type: "message",
      role: "user",
      id: expect.any(String),
      status: "completed",
      content: '<rally_author>{"participant_id":"p_maya","name":"Maya"}</rally_author>\n\nMake it two.',
    });
    const replies = carried.filter((event) => event.item?.role === "assistant").map((event) => (event.item!.content as { text: string }[])[0]!.text);
    expect(replies).toEqual(["Here is one.", "Here are two."]);
    expect(carried.filter((event) => event.type.startsWith("session.turn.") && event.type !== "session.turn.created").map((event) => event.type)).toEqual([
      "session.turn.completed",
    ]);
  });

  it("settles a one-step turn as cancelled when the cancel arrived while it was answering", async () => {
    const { rally, upstream, id } = await setUp();
    const answering = latch();
    upstream.queue({ text: "A long answer.", hold: answering.promise });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    answering.open();

    const carried = await first;
    const ended = carried.filter((event) => ["session.turn.completed", "session.turn.cancelled", "session.turn.failed"].includes(event.type));
    expect(ended.map((event) => event.type)).toEqual(["session.turn.cancelled"]);
    expect(carried.at(-1)!.type).toBe("session.idle");
  });
});

/** A streamed request whose events are read as they come, so a test can wait for one. */
async function stream(rally: RunningRally, id: string, events: Record<string, unknown>[]) {
  const leaving = new AbortController();
  const response = await fetch(`${rally.url}/v1/sessions/${id}/events`, {
    method: "POST",
    headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ events }),
    signal: leaving.signal,
  });
  const seen = { text: "", ended: false };
  void (async () => {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) seen.text += chunk.value;
    seen.ended = true;
  })().catch(() => undefined);
  return { leave: () => leaving.abort(), get text() { return seen.text; }, get ended() { return seen.ended; }, sees: (type: string) => until(() => seen.text.includes(`event: ${type}\n`), `the stream carried ${type}`) };
}

const ask = (author: string, content: string) => ({ type: "session.input.message", author, content, reply: "always" });
const CANCEL = { type: "session.input.cancel" };

type Verdict = { refuse: "insufficient_credits" } | void;

/** A room with 20 ms lease renewals, what its usage port was told, and what its turns read of the store. */
async function meteredRoom(session: Record<string, unknown> = {}, verdict: () => Verdict = () => undefined) {
  const recorded: UsageEvent[] = [];
  let skew = 0;
  const inner = testStore({ clock: () => Date.now() + skew });
  /** The renewals each turn has had since it read its cancel, by turn, in the order the cancels were read. */
  const cancelled = new Map<string, number>();
  const renewTurn: SessionStore["renewTurn"] = async (...args) => {
    const renewal = await inner.renewTurn(...args);
    if (renewal.held && renewal.cancelRequested) cancelled.set(args[2].turnId, (cancelled.get(args[2].turnId) ?? 0) + 1);
    return renewal;
  };
  const store = Object.create(inner, { renewTurn: { value: renewTurn } }) as SessionStore;
  const record = (event: UsageEvent) => {
    recorded.push(event);
    return Promise.resolve(verdict());
  };
  const room = await setUp({ turnLeaseRenewMs: 20, usage: { record } }, session, store);
  const cancelsRead = (count: number) => until(() => cancelled.size === count, `${count} turns read their cancel`);
  /** The last cancelled turn still renews its lease: two more renewals, so one of them began after this call. */
  const staysHeld = async () => {
    const [turnId, before] = [...cancelled].at(-1)!;
    await until(() => cancelled.get(turnId)! >= before + 2, "the cancelled turn renewed its lease");
  };
  const advance = (ms: number) => { skew += ms; };
  const log = async () => (await room.rally.json<{ data: Event[] }>(`/v1/sessions/${room.id}/events`)).body.data;
  const spent = async () => (await room.rally.json<{ usage: { cost: number } }>(`/v1/sessions/${room.id}`)).body.usage.cost;
  return { ...room, recorded, log, spent, cancelsRead, staysHeld, advance };
}

describe("a cancel while the model is writing", () => {
  it("ends the turn with the text so far, answers the next message, and still meters the call once when the upstream finishes", async () => {
    const { rally, upstream, id, recorded, log, spent } = await meteredRoom();
    const rest = latch();
    upstream.queue({ reasoning: "Think of rivers.", text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 }, { text: "42.", cost: 0.5 });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [CANCEL]);

    // The upstream is still writing: the turn has ended all the same, with what
    // Maya saw and without the reasoning, whose message never finished.
    await maya.sees("session.idle");
    const events = await log();
    expect(events.filter((event) => event.type === "session.item.done").map((event) => [event.item!.role, event.item!.status, event.item!.content])).toEqual([
      ["user", "completed", "Atlas, on rivers."],
      ["assistant", "incomplete", [{ type: "output_text", text: "Rivers start sma", annotations: [] }]],
    ]);
    expect(events.map((event) => event.type).slice(-2)).toEqual(["session.turn.cancelled", "session.idle"]);
    expect(recorded).toEqual([]);

    const next = await post(rally, id, [ask("p_theo", "Atlas, 6 times 7?")]);
    expect(next.map((event) => event.type)).toContain("session.turn.completed");

    // Maya's response ends once the cut call is metered, and sends none of the rest.
    expect(maya.ended).toBe(false);
    rest.open();
    await until(() => maya.ended, "Maya's response ended");
    expect(maya.text).not.toContain("then widen");
    const cancelled = events.find((event) => event.type === "session.turn.cancelled")!.turn_id;
    expect(recorded).toHaveLength(2);
    expect(recorded.find((event) => event.cost === 0.25)).toMatchObject({ kind: "inference", participant: "p_maya", sessionId: id, turnId: cancelled });
    expect(await spent()).toBe(0.75);
  });

  it("answers a caller who did not stream once the cut call is metered", async () => {
    const { rally, upstream, id, recorded, log } = await meteredRoom();
    const rest = latch();
    upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 });
    let answered = false;
    const maya = post(rally, id, [ask("p_maya", "Atlas, on rivers.")]).finally(() => { answered = true; });
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    await post(rally, id, [CANCEL]);
    let types: string[] = [];
    while (!types.includes("session.turn.cancelled")) types = (await log()).map((event) => event.type);
    expect(answered).toBe(false);
    rest.open();
    expect((await maya).map((event) => event.type).slice(-2)).toEqual(["session.turn.cancelled", "session.idle"]);
    expect(recorded.map((event) => event.cost)).toEqual([0.25]);
  });

  it("stores a finished message once, and hands out no call, when the cancel comes before the model call ends", async () => {
    const { rally, upstream, id, log } = await meteredRoom({ tools: [{ type: "function", name: "look_up", parameters: { type: "object", properties: {} } }] });
    const rest = latch();
    upstream.queue({ text: "Let me look.", calls: [{ name: "look_up" }], hold: rest.promise });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, look it up.")]);
    await until(() => maya.text.includes("look."), "the whole message was sent");
    await post(rally, id, [CANCEL]);
    await maya.sees("session.idle");
    rest.open();
    await until(() => maya.ended, "Maya's response ended");
    expect((await log()).filter((event) => event.type === "session.item.done" && event.turn_id).map((event) => [event.item!.type, event.item!.status, event.item!.content])).toEqual([
      ["message", "completed", [{ type: "output_text", text: "Let me look.", annotations: [] }]],
    ]);
  });

  it("starts no queued turn under a budget until the cut call is counted against it", async () => {
    const { rally, upstream, id, recorded, log, spent, cancelsRead, staysHeld } = await meteredRoom({ budget: { limit: 1 } });
    const rest = latch();
    upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 1.5 });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [ask("p_theo", "Atlas, 6 times 7?")]);
    await post(rally, id, [CANCEL]);
    await cancelsRead(1);
    await staysHeld();
    expect((await log()).map((event) => event.type)).not.toContain("session.turn.cancelled");
    expect(upstream.responses).toHaveLength(1);
    rest.open();
    await until(() => maya.ended, "Maya's response ended");
    expect(maya.text).not.toContain("then widen");
    expect(maya.text).toContain("event: session.budget_reached\n");
    expect(upstream.responses).toHaveLength(1);
    expect(recorded.map((event) => [event.cost, event.participant])).toEqual([[1.5, "p_maya"]]);
    expect((await log()).find((event) => event.type === "session.turn.cancelled")!.usage).toMatchObject({ cost: 1.5 });
    expect(await spent()).toBe(1.5);
  });

  it("keeps the session past the lease's length while a cut call is counted against a budget", async () => {
    const { rally, upstream, id, log, cancelsRead, staysHeld, advance } = await meteredRoom({ budget: { limit: 1 } });
    const rest = latch();
    upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [CANCEL]);
    await cancelsRead(1);
    // Two steps of 20 seconds, past a lease of 30. The next write would report a lapsed turn interrupted.
    for (let step = 0; step < 2; step += 1) {
      advance(20_000);
      await staysHeld();
    }
    await post(rally, id, [{ ...ask("p_theo", "Maya, lunch?"), reply: "never" }]);
    expect((await log()).map((event) => event.type).filter((type) => type.startsWith("session.turn."))).toEqual(["session.turn.created"]);
    rest.open();
    await until(() => maya.ended, "Maya's response ended");
    expect((await log()).filter((event) => event.type.startsWith("session.turn.")).map((event) => event.type)).toEqual(["session.turn.created", "session.turn.cancelled"]);
  });

  it("leaves one cut call per request to finish behind the next turn: a second cancel waits for the first to be counted", async () => {
    const { rally, upstream, id, recorded, log, spent, cancelsRead, staysHeld } = await meteredRoom();
    const [first, second] = [latch(), latch()];
    upstream.queue(
      { text: "Rivers start small, then widen.", holdText: first.promise, cost: 0.25 },
      { text: "Lakes stay where they are.", holdText: second.promise, cost: 0.5 },
      { text: "42.", cost: 1 },
    );
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [ask("p_theo", "Atlas, on lakes.")]);
    await post(rally, id, [CANCEL]);
    await until(() => maya.text.includes("Lakes"), "Theo's turn began to answer");
    await post(rally, id, [ask("p_maya", "Atlas, 6 times 7?")]);
    await post(rally, id, [CANCEL]);
    await cancelsRead(2);
    await staysHeld();
    expect(upstream.responses).toHaveLength(2);
    expect((await log()).filter((event) => event.type === "session.turn.cancelled")).toHaveLength(1);

    // The second cut call goes on behind the third turn.
    first.open();
    await until(() => maya.text.includes("42."), "the third turn answered");
    expect(recorded.map((event) => event.cost)).not.toContain(0.5);
    second.open();
    await until(() => maya.ended, "Maya's response ended");
    expect(maya.text).not.toContain("where they are");
    expect(recorded.map((event) => event.cost).sort()).toEqual([0.25, 0.5, 1]);
    expect(await spent()).toBe(1.75);
  });

  it("holds the queue at the next release once a cut call has spent the last credit", async () => {
    const { rally, upstream, id, log, cancelsRead } = await meteredRoom({}, () => ({ refuse: "insufficient_credits" }));
    const [first, second] = [latch(), latch()];
    upstream.queue({ text: "Rivers start small, then widen.", holdText: first.promise, cost: 0.25 }, { text: "Lakes stay where they are.", holdText: second.promise, cost: 0.5 });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [ask("p_theo", "Atlas, on lakes.")]);
    await post(rally, id, [CANCEL]);
    await until(() => maya.text.includes("Lakes"), "Theo's turn began to answer");
    await post(rally, id, [ask("p_maya", "Atlas, 6 times 7?")]);
    await post(rally, id, [CANCEL]);
    await cancelsRead(2);
    first.open();
    second.open();
    await until(() => maya.ended, "Maya's response ended");
    expect(upstream.responses).toHaveLength(2);
    expect((await log()).at(-1)!.type).toBe("session.idle");
  });

  it("hands the next turn's function call out at once, streamed or not, while the cut call goes on", async () => {
    for (const streamed of [true, false]) {
      const { rally, upstream, id, recorded } = await meteredRoom({ tools: [{ type: "function", name: "look_up", parameters: { type: "object", properties: {} } }] });
      const rest = latch();
      upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 }, { calls: [{ name: "look_up" }], cost: 0.5 });
      const mayas = [ask("p_maya", "Atlas, on rivers.")];
      let ended = false;
      if (streamed) void stream(rally, id, mayas).then(async (maya) => { await until(() => maya.ended, "the stream ended"); ended = true; });
      else void post(rally, id, mayas).then(() => { ended = true; });
      await until(() => upstream.responses.length === 1, "Maya's turn called the model");
      await post(rally, id, [ask("p_theo", "Atlas, look it up.")]);
      await post(rally, id, [CANCEL]);
      await until(() => ended, "the response with Theo's call ended");
      expect(recorded.map((event) => event.cost)).toEqual([0.5]);
      rest.open();
      await until(() => recorded.length === 2, "the cut call was metered");
    }
  });

  it("meters the cut call when its caller has left since", async () => {
    const { rally, upstream, id, recorded } = await meteredRoom();
    const rest = latch();
    upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 });
    const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
    await maya.sees("session.turn.output_text.delta");
    await post(rally, id, [CANCEL]);
    await maya.sees("session.idle");
    maya.leave();
    rest.open();
    await until(() => recorded.length === 1, "the cut call was metered");
    expect(recorded[0]).toMatchObject({ cost: 0.25, participant: "p_maya" });
  });

  it("logs a cut call the upstream never reported usage for", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { rally, upstream, id, recorded, log } = await meteredRoom();
      const rest = latch();
      upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cutOff: true });
      const maya = await stream(rally, id, [ask("p_maya", "Atlas, on rivers.")]);
      await maya.sees("session.turn.output_text.delta");
      await post(rally, id, [CANCEL]);
      await maya.sees("session.idle");
      rest.open();
      await until(() => maya.ended, "Maya's response ended");
      const turnId = (await log()).find((event) => event.type === "session.turn.cancelled")!.turn_id;
      expect(error.mock.calls.map((call) => JSON.parse(String(call[0])) as unknown)).toEqual([
        { event: "rally_usage_missing", model: "deepseek/deepseek-v4.1-flash-1214", session_id: id, turn_id: turnId },
      ]);
      expect(recorded).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });
});

it("calls no model for a turn cancelled while its tools are listed", async () => {
  const mcp = await new EchoMcpServer().start();
  running.push({ stop: () => mcp.stop() });
  const listing = latch();
  mcp.hold = { "tools/list": listing.promise };
  const { rally, upstream, id, log, cancelsRead } = await meteredRoom({ tools: [{ type: "mcp", server_label: "docs", server_url: mcp.url, authorization: "tok_docs" }] });
  const maya = post(rally, id, [ask("p_maya", "Atlas, search.")]);
  await until(() => (mcp.open["tools/list"] ?? 0) > 0, "a tool listing is open");
  let types: string[] = [];
  while (!types.includes("session.turn.created")) types = (await log()).map((event) => event.type);
  await post(rally, id, [CANCEL]);
  await cancelsRead(1);
  listing.open();
  expect((await maya).map((event) => event.type).slice(-2)).toEqual(["session.turn.cancelled", "session.idle"]);
  expect(upstream.responses).toHaveLength(0);
});

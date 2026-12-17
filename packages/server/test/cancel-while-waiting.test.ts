import { afterEach, describe, expect, it } from "vitest";
import type { SessionStore } from "../src/store/types";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A turn cancelled while it waits on the developer handed out calls that
// will never be answered. Every top-level function call is sent to the model
// on every later turn, and an upstream refuses a call with no output
// (FakeUpstream refuses it as OpenAI does), so each cancelled call must be
// answered in the cancelling write, or the session can never answer again.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

const runSql = { type: "function", name: "run_sql", parameters: { type: "object", properties: {} } };

async function setUp(store?: SessionStore) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, ...(store ? { store } : {}) });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
      participants: [{ id: "p_maya", name: "Maya", tools: [runSql] }, { id: "p_theo", name: "Theo" }],
    },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const ask = (author: string, content: string) => ({ type: "session.input.message", author, content, reply: "always" });

const cancelledOutput = {
  error: {
    code: "turn_cancelled",
    message: "The turn that made this call was cancelled before its result arrived. It may or may not have run. Do not call it again unless someone asks again.",
  },
};

/** The output the next model call read for the call, by call id. */
function outputFor(body: Record<string, unknown>, callId: string): unknown {
  const output = (body.input as Record<string, unknown>[]).find((item) => item.type === "function_call_output" && item.call_id === callId);
  return output ? JSON.parse(String(output.output)) : undefined;
}

describe("a turn cancelled while it waits on the developer", () => {
  it("answers its call when a cancel ends it, so the next turn can call the model", async () => {
    const { rally, upstream, id } = await setUp();
    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Hello, Theo." });
    const asked = await post(rally, id, [ask("p_maya", "Atlas, pull Q3.")]);
    const call = asked.find((event) => event.item?.type === "function_call")!.item!;
    expect(asked.at(-1)!.type).toBe("session.requires_action");

    const cancelled = await post(rally, id, [{ type: "session.input.cancel" }]);
    expect(cancelled.map((event) => [event.type, event.item?.type])).toEqual([
      ["session.item.done", "function_call_output"],
      ["session.turn.cancelled", undefined],
      ["session.idle", undefined],
    ]);

    const next = await post(rally, id, [ask("p_theo", "Atlas, say hello.")]);
    expect(next.find((event) => event.type === "session.turn.completed")).toBeDefined();
    expect(outputFor(upstream.responses[1]!, String(call.call_id))).toEqual(cancelledOutput);
  });

  it("answers its call when its author leaves, so the next turn can call the model", async () => {
    const { rally, upstream, id } = await setUp();
    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Hello, Theo." });
    const asked = await post(rally, id, [ask("p_maya", "Atlas, pull Q3.")]);
    const call = asked.find((event) => event.item?.type === "function_call")!.item!;

    const removed = await rally.request(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" });
    expect(removed.status).toBe(200);

    const next = await post(rally, id, [ask("p_theo", "Atlas, say hello.")]);
    expect(next.find((event) => event.type === "session.turn.completed")).toBeDefined();
    expect(outputFor(upstream.responses[1]!, String(call.call_id))).toEqual(cancelledOutput);
  });

  it("answers its call when the cancel arrived while the turn was handing it out", async () => {
    // The release that hands the call out waits until the cancel is stored: the store settles the turn cancelled instead.
    const paused = pauseStore(testStore(), "releaseTurn", { when: (_account, _session, _lease, input) => input.status === "requires_action" });
    const { rally, upstream, id } = await setUp(paused.store);
    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Hello, Theo." });
    const asked = post(rally, id, [ask("p_maya", "Atlas, pull Q3.")]);
    await until(() => paused.arrived() === 1, "Maya's turn is releasing to wait on her call");
    expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    paused.open();
    const settled = await asked;
    expect(settled.filter((event) => event.type.startsWith("session.turn.") && event.type !== "session.turn.created").map((event) => event.type)).toEqual([
      "session.turn.cancelled",
    ]);
    const call = settled.find((event) => event.item?.type === "function_call")!.item!;

    const next = await post(rally, id, [ask("p_theo", "Atlas, say hello.")]);
    expect(next.find((event) => event.type === "session.turn.completed")).toBeDefined();
    expect(outputFor(upstream.responses[1]!, String(call.call_id))).toEqual(cancelledOutput);
  });
});

import { afterEach, describe, expect, it } from "vitest";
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

async function setUp(store: SessionStore) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, store });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const replies = (events: Event[]) =>
  events.filter((event) => event.item?.role === "assistant").map((event) => (event.item!.content as { text: string }[])[0]!.text);

describe("a steer the running turn can no longer read", () => {
  it("answers a steer whose author's turn ended between the steer's load and its write", async () => {
    // The steer's request loads while Maya's turn runs, and writes only after it ended.
    const pause = pauseStore(testStore(), "append", { when: (_account, _session, input) => input.entries.some((entry) => entry.steer) });
    const { rally, upstream, id } = await setUp(pause.store);
    const answering = latch();
    upstream.queue({ text: "Here is one.", hold: answering.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    await until(() => pause.arrived() === 1, "the steer's request loaded the running turn");
    answering.open();
    expect(replies(await first)).toEqual(["Here is one."]);
    pause.open();

    const events = await steered;
    const message = events.find((event) => event.item?.content === "Make it two.")!;
    expect(message.item!.delivery).toBeUndefined();
    const requeued = events.find((event) => event.type === "session.message.requeued")!;
    expect(requeued.message_id).toBe(message.item!.id);
    expect(events.filter((event) => event.type === "session.turn.completed").map((event) => event.turn_id)).toEqual([requeued.turn_id]);
    expect(replies(events)).toEqual(["Here are two."]);
    expect(JSON.stringify(upstream.responses[1]!.input)).toContain("Make it two.");
  });

  it("answers a steer stored after the turn's last read with a turn queued at its release", async () => {
    // Maya's turn has read the log for the last time and is about to release.
    const pause = pauseStore(testStore(), "releaseTurn");
    const { rally, upstream, id } = await setUp(pause.store);
    upstream.queue({ text: "Here is one." }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => pause.arrived() === 1, "Maya's turn reached its release");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    expect(steered.map((event) => [event.type, event.item?.delivery])).toEqual([["session.item.done", "steer"]]);
    pause.open();

    const carried = await first;
    const requeued = carried.find((event) => event.type === "session.message.requeued")!;
    expect(requeued.message_id).toBe(steered[0]!.item!.id);
    expect(carried.filter((event) => event.type === "session.turn.completed")).toHaveLength(2);
    expect(carried.filter((event) => event.type === "session.turn.completed").at(-1)!.turn_id).toBe(requeued.turn_id);
    expect(replies(carried)).toEqual(["Here is one.", "Here are two."]);
    expect(JSON.stringify(upstream.responses[1]!.input)).toContain("Make it two.");
    expect(carried.at(-1)!.type).toBe("session.idle");
  });
});

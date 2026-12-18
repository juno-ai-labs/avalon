import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp() {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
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
    const steer = (upstream.responses[1]!.input as Record<string, unknown>[]).find((item) => String(item.content).startsWith("Make it two."));
    expect(steer).toEqual({
      type: "message",
      role: "user",
      id: expect.any(String),
      status: "completed",
      content: 'Make it two.\n\n<rally_author>{"participant_id":"p_maya","name":"Maya"}</rally_author>',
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

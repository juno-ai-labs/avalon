import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A turn reads a steer at its last renewal, but a turn that ends incomplete
// takes no further step, so the steer never reaches the model. The turn tells
// the store it read only up to the steer (`readThrough`), and the store
// queues the steer as its own turn.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

describe("a steer the turn read but never gave the model", () => {
  it("is queued as its own turn when the turn ends incomplete", async () => {
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
    });
    const id = created.body.id;

    const answering = latch();
    upstream.queue({ text: "Here is", incomplete: { reason: "max_output_tokens" }, hold: answering.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    const steer = steered.find((event) => event.item?.delivery === "steer")!.item!;
    answering.open();

    const carried = await first;
    expect(carried.find((event) => event.type === "session.message.requeued")).toMatchObject({ message_id: steer.id });
    const completed = carried.filter((event) => event.type === "session.turn.completed");
    expect(completed.map((event) => event.incomplete_details ?? null)).toEqual([{ reason: "max_output_tokens" }, null]);
    expect(upstream.responses).toHaveLength(2);
    const input = upstream.responses[1]!.input as Record<string, unknown>[];
    expect(input.some((item) => item.role === "user" && String(item.content).startsWith("Make it two."))).toBe(true);
  });
});

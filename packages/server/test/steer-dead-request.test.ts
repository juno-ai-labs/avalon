import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A steer joins its author's running turn while that turn's lease is live,
// even when the request running it is already gone. The turn never reads it.
// When the next request finds the lease expired and interrupts the turn, it
// queues the steer as its own turn, as a release does.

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

describe("a steer that joined a turn whose request is gone", () => {
  it("is queued as its own turn when the turn is interrupted, and answered", async () => {
    let skew = 0;
    const upstream = await new FakeUpstream().start();
    // No renewal in the test's time: the stalled request stands for one whose process died.
    const rally = await startRally({ upstream, store: testStore({ clock: () => Date.now() + skew }), config: { turnLeaseRenewMs: 600_000 } });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "openai/gpt-4o-mini" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
    });
    const id = created.body.id;

    const stalled = latch();
    upstream.queue({ text: "Here is one.", hold: stalled.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    expect(steered.map((event) => event.type)).toEqual(["session.item.done"]);
    const steer = steered[0]!.item!;

    skew = 3_600_000;
    const next = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Is Atlas stuck?", reply: "never" }]);
    expect(next.find((event) => event.type === "session.message.requeued")).toMatchObject({ message_id: steer.id });
    expect(next.find((event) => event.type === "session.turn.created")).toMatchObject({ on_behalf_of: "p_maya", message_id: steer.id });
    expect(next.filter((event) => event.type.startsWith("session.turn.") && !["session.turn.created", "session.turn.output_text.delta"].includes(event.type)).map((event) => event.type)).toEqual([
      "session.turn.interrupted",
      "session.turn.completed",
    ]);
    const input = upstream.responses[1]!.input as Record<string, unknown>[];
    expect(input.some((item) => item.role === "user" && String(item.content).startsWith("Make it two."))).toBe(true);

    stalled.open();
    await first;
  });
});

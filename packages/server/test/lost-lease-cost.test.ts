import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A model call read to its end is owed whether or not the turn still holds
// the session. A turn whose release finds its lease gone adds the cost
// without a lease, and the session's status follows the budget it reached.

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

describe("a turn whose release finds its lease lost", () => {
  it("adds what its last call cost, and the session is marked at the budget it reached", async () => {
    let skew = 0;
    const paused = pauseStore(testStore({ clock: () => Date.now() + skew }), "releaseTurn");
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream, store: paused.store, config: { turnLeaseRenewMs: 600_000 } });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }], budget: { limit: 0.2 } },
    });
    const id = created.body.id;

    upstream.queue({ text: "Here it is.", cost: 0.2 });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    await until(() => paused.arrived() === 1, "Maya's turn is releasing");
    // Past the lease: the next request finds the turn's process gone and interrupts it.
    skew = 3_600_000;
    const interrupted = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Is it stuck?", reply: "never" }]);
    expect(interrupted.map((event) => event.type)).toContain("session.turn.interrupted");
    paused.open();
    await first;

    const read = await rally.json<{ status: string; usage: { cost: number; by_participant: Record<string, number> } }>(`/v1/sessions/${id}`);
    expect(read.body.usage).toEqual({ cost: 0.2, by_participant: { p_maya: 0.2 } });
    expect(read.body.status).toBe("budget_reached");
  });
});

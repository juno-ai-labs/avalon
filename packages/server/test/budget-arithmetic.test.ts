import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A session's usage and budget are whole micro-dollars, added and compared as
// integers, and a running turn checks against the budget as the store last
// gave it, so an update mid-turn counts from the turn's next write or renewal.

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown>; error?: { code: string } };
type SessionView = { status: string; budget: { limit: number; used: number } | null; usage: { cost: number; by_participant: Record<string, number> } };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(budget: number, store = testStore()) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, store });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }], budget: { limit: budget } },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const ask = (content: string) => ({ type: "session.input.message", author: "p_maya", content, reply: "always" });

describe("budget arithmetic", () => {
  it("stops at a budget the calls' exact sum reaches, where adding their dollars falls short", async () => {
    // In floating point 0.7 + 0.1 is 0.7999999999999999, under a budget of 0.8.
    const { rally, upstream, id } = await setUp(0.8);
    upstream.queue({ text: "One.", cost: 0.7 }, { text: "Two.", cost: 0.1 });

    const first = await post(rally, id, [ask("Atlas, one.")]);
    expect(first.map((event) => event.type)).toContain("session.turn.completed");
    const second = await post(rally, id, [ask("Atlas, two.")]);
    expect(second.find((event) => event.type === "session.turn.failed")?.error?.code).toBe("budget_reached");
    expect(second.at(-1)!.type).toBe("session.budget_reached");

    const read = await rally.json<SessionView>(`/v1/sessions/${id}`);
    expect(read.body).toMatchObject({ status: "budget_reached", budget: { limit: 0.8, used: 0.8 }, usage: { cost: 0.8, by_participant: { p_maya: 0.8 } } });
    const third = await post(rally, id, [ask("Atlas, three.")]);
    expect(third.map((event) => [event.type, event.item?.type, event.item?.reason])).toContainEqual(["session.item.done", "rally:no_reply", "budget_reached"]);
    expect(upstream.responses).toHaveLength(2);
  });

  it("completes the turn and leaves the session free when the budget is raised above the spend during the call that reached the old one", async () => {
    // The model call is held until the raise has landed: after the turn's
    // last write, which gave it the old limit, and before its check. The
    // turn's last renewal reads the raised limit. (An answer is stored by
    // the release, so the turn writes nothing between.)
    const { rally, upstream, id } = await setUp(0.5);
    const answering = latch();
    upstream.queue({ text: "Done.", cost: 0.5, hold: answering.promise });

    const turn = post(rally, id, [ask("Atlas, go.")]);
    await until(() => upstream.responses.length === 1, "the turn called the model");
    const raised = await rally.json(`/v1/sessions/${id}`, { body: { budget: { limit: 2 } } });
    expect(raised.status).toBe(200);
    answering.open();
    const events = await turn;
    expect(events.map((event) => event.type)).not.toContain("session.budget_reached");
    expect(events.filter((event) => event.type.startsWith("session.turn.")).map((event) => event.type)).toEqual(["session.turn.created", "session.turn.completed"]);

    const read = await rally.json<SessionView>(`/v1/sessions/${id}`);
    expect(read.body).toMatchObject({ status: "idle", budget: { limit: 2, used: 0.5 } });
    upstream.queue({ text: "Again.", cost: 0.1 });
    expect((await post(rally, id, [ask("Atlas, again.")])).map((event) => event.type)).toContain("session.turn.completed");
    expect(upstream.responses).toHaveLength(2);
  });

  it("makes no further model call once a budget lowered mid-turn is reached", async () => {
    // The model call is held until the budget is lowered and a steer is
    // waiting, which would take the turn a step further. The turn reads both
    // in its last renewal, after the call.
    const { rally, upstream, id } = await setUp(10);
    const answering = latch();
    upstream.queue({ text: "One.", cost: 0.5, hold: answering.promise }, { text: "Two.", cost: 0.5 });

    const turn = post(rally, id, [ask("Atlas, go.")]);
    await until(() => upstream.responses.length === 1, "the turn called the model");
    const lowered = await rally.json(`/v1/sessions/${id}`, { body: { budget: { limit: 0.5 } } });
    expect(lowered.status).toBe(200);
    await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "And another.", delivery: "steer" }]);
    answering.open();
    const events = await turn;

    expect(events.find((event) => event.type === "session.turn.failed")?.error?.code).toBe("budget_reached");
    expect(upstream.responses).toHaveLength(1);
    const read = await rally.json<SessionView>(`/v1/sessions/${id}`);
    expect(read.body).toMatchObject({ status: "budget_reached", budget: { limit: 0.5, used: 0.5 } });
  });
});

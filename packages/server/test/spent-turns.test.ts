import { afterEach, describe, expect, it } from "vitest";
import type { UsageEvent } from "../src/config";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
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

async function setUp(usage?: (event: UsageEvent) => { refuse: "insufficient_credits" } | undefined) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, ...(usage ? { config: { usage: { record: async (event: UsageEvent) => usage(event) } } } : {}) });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

async function createSession(rally: RunningRally, budget: number | null = null): Promise<string> {
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [maya, { id: "p_theo", name: "Theo" }], ...(budget === null ? {} : { budget: { limit: budget } }) },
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

describe("a turn that spends the last of the credit or the budget", () => {
  it("leaves the queue held when a model call that failed spent the last credit", async () => {
    const { rally, upstream } = await setUp((event) => (event.kind === "inference" ? { refuse: "insufficient_credits" } : undefined));
    const id = await createSession(rally);
    const answering = latch();
    upstream.queue({ text: "Partly.", fail: { code: "server_error", message: "The model failed." }, hold: answering.promise });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const queued = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, two.", reply: "always" }]);
    expect(types(queued)).toContain("session.turn.queued");
    answering.open();

    const stopped = await first;
    expect(types(stopped).filter((type) => type.startsWith("session.turn.") && type !== "session.turn.created")).toEqual(["session.turn.failed"]);
    expect(types(stopped).at(-1)).toBe("session.idle");
    expect(upstream.responses).toHaveLength(1);
    const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
    expect(read.body.status).toBe("idle");
  });

  it("stops a turn resumed at the budget before it calls the model", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, 1);
    upstream.queue({ calls: [{ name: "run_sql" }], cost: 0.25 });
    const asked = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3.", reply: "always" }]);
    const call = asked.find((event) => event.item?.type === "function_call")!.item!;
    expect(types(asked).at(-1)).toBe("session.requires_action");
    // Lowered to what the turn has spent while it waits on Maya's result.
    expect((await rally.json(`/v1/sessions/${id}`, { body: { budget: { limit: 0.25 } } })).status).toBe(200);

    const resumed = await post(rally, id, [{ type: "session.input.tool_result", call_id: call.call_id, output: "[rows]" }]);
    expect(resumed.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "budget_reached" } });
    expect(types(resumed).at(-1)).toBe("session.budget_reached");
    expect(upstream.responses).toHaveLength(1);
  });
});

describe("addressing in a session at its budget", () => {
  it("pays for no decision on a message between people once the session is at its budget", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, 0.0005);
    const spent = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    expect(types(spent).at(-1)).toBe("session.budget_reached");

    const chat = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Lunch at noon?" }]);
    expect(chat.map((event) => [event.item?.type, event.item?.reason])).toEqual([["message", undefined], ["rally:no_reply", "budget_reached"]]);
    // Nobody judged it, so it carries no addressing: not a forced "agent" it never was.
    expect(chat[0]!.addressing).toBeUndefined();
    expect(upstream.decisions).toHaveLength(0);
  });

  it("starts no turn when the decision's own cost brings the session to its budget", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, 0.00015);
    upstream.decisionUsage = { input_tokens: 50, output_tokens: 2, cost: 0.0002 };
    const events = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, are you there?" }]);
    expect(events.map((event) => [event.type, event.item?.type, event.item?.reason])).toEqual([
      ["session.item.done", "message", undefined],
      ["session.item.done", "rally:no_reply", "budget_reached"],
      ["session.budget_reached", undefined, undefined],
    ]);
    expect(upstream.decisions).toHaveLength(1);
    expect(upstream.responses).toHaveLength(0);
    const read = await rally.json<{ status: string; usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(read.body.usage.cost).toBe(0.0002);
    expect(read.body.status).toBe("budget_reached");
  });
});

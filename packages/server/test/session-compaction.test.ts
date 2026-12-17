import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { RallyServerConfig, UsageEvent } from "../src/config";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A session compacts once a turn that answered made a last model call past
// `compactAt` of the model's context window (design, "Sessions compact").
// The window is OpenRouter's catalog entry, which FakeUpstream serves.

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const MODEL = "openai/gpt-4o-mini";
const maya = {
  id: "p_maya",
  name: "Maya",
  tools: [{ type: "function", name: "run_sql", description: "Runs SQL on Maya's warehouse.", parameters: { type: "object", properties: { query: { type: "string" } } } }],
};

const running: { stop(): Promise<void> }[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  warn.mockRestore();
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Partial<RallyServerConfig>, session: Record<string, unknown> = {}) {
  const upstream = await new FakeUpstream().start();
  upstream.contextLengths = { [MODEL]: 1000 };
  const recorded: UsageEvent[] = [];
  const rally = await startRally({ upstream, config: { usage: { record: (event) => void recorded.push(event) }, ...config } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: MODEL, instructions: "You help a team plan." }, participants: [maya, { id: "p_theo", name: "Theo" }], ...session },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, recorded, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const say = (author: string, content: string) => ({ type: "session.input.message", author, content, reply: "always" });
const logged = (event: string) => warn.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>).filter((line) => line.event === event);

describe("session compaction", () => {
  it("summarizes once past the share, and the next turn reads the summary and the owed tail, never the developer", async () => {
    const { upstream, rally, recorded, id } = await setUp({ compactAt: 0.5 });
    // Under the share: 10 + 5 tokens of a 1,000-token window.
    upstream.queue({ text: "Plan A: ship Friday." });
    await post(rally, id, [say("p_maya", "Atlas, plan the launch.")]);
    expect(upstream.responses).toHaveLength(1);

    // Maya's next turn calls her tool and waits; Theo asks meanwhile, so his
    // turn is queued and his message sits between her call and its result.
    upstream.queue({ calls: [{ name: "run_sql" }] });
    const asked = await post(rally, id, [say("p_maya", "Atlas, and the budget?")]);
    const callId = String(asked.find((event) => event.item?.type === "function_call")!.item!.call_id);
    const queued = await post(rally, id, [say("p_theo", "Atlas, what did we decide?")]);
    expect(queued.map((event) => event.type)).toContain("session.turn.queued");
    // Her turn resumes and answers past the share: 600 + 5 tokens of 1,000.
    upstream.queue(
      { text: "Budget B: two thousand.", usage: { input_tokens: 600 } },
      { text: "Maya (p_maya) asked for a launch plan; the agent proposed shipping Friday.", cost: 0.002 },
      { text: "Theo, we ship Friday on budget B." },
    );
    const carried = await post(rally, id, [{ type: "session.input.tool_result", call_id: callId, output: "budget: 2000" }]);

    // Exactly one summary call, between Maya's turn and Theo's. It covers what
    // came before her call: Theo's message is owed, and her call stays with
    // its result.
    expect(upstream.responses).toHaveLength(5);
    const summaryCall = JSON.stringify(upstream.responses[3]);
    expect(summaryCall).toContain("You summarize a conversation");
    expect(summaryCall).toContain("Atlas, plan the launch.");
    expect(summaryCall).not.toContain("what did we decide");
    expect(summaryCall).not.toContain("run_sql");

    // Theo's turn reads the summary and the tail: Maya's call, his message, its result and her answer.
    const theos = upstream.responses[4]!;
    expect(String(theos.instructions)).toContain("Maya (p_maya) asked for a launch plan; the agent proposed shipping Friday.");
    const input = JSON.stringify(theos.input);
    expect(input).toContain("Atlas, what did we decide?");
    expect(input).toContain("Budget B: two thousand.");
    expect(input).toContain("budget: 2000");
    expect(input).toContain(`"call_id":"${callId}"`);
    expect(input).not.toContain("Atlas, plan the launch.");
    expect(input).not.toContain("Plan A: ship Friday.");

    // The developer never sees it: not in the turn's events, the event list, or the session.
    const seen = JSON.stringify(carried);
    expect(seen).not.toContain("compaction");
    const listed = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`);
    expect(JSON.stringify(listed.body.data)).not.toContain("compaction");
    expect(JSON.stringify(listed.body.data)).not.toContain("asked for a launch plan");
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(JSON.stringify(read.body)).not.toContain("compaction");

    // Metered once as a compaction, and counted in the session's usage: 0.001 for each of four calls, 0.002 for the summary.
    expect(recorded.filter((event) => event.kind === "compaction").map((event) => [event.cost, event.participant, event.sessionId])).toEqual([[0.002, "p_maya", id]]);
    expect(read.body.usage.cost).toBe(0.006);
  });

  it("looks nothing up and writes no summary while compactAt is unset", async () => {
    const { upstream, rally, recorded, id } = await setUp({});
    upstream.queue({ text: "One.", usage: { input_tokens: 990 } }, { text: "Two.", usage: { input_tokens: 990 } });
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    await post(rally, id, [say("p_maya", "Atlas, two.")]);
    expect(upstream.responses).toHaveLength(2);
    expect(upstream.modelLookups).toEqual([]);
    expect(recorded.map((event) => event.kind)).toEqual(["inference", "inference"]);
    expect(JSON.stringify(upstream.responses[1]!.input)).toContain("Atlas, one.");
  });

  it("does not compact a turn that reached the session's budget", async () => {
    const { upstream, rally, recorded, id } = await setUp({ compactAt: 0.5 }, { budget: { limit: 0.001 } });
    upstream.queue({ text: "One.", usage: { input_tokens: 900 } });
    const spent = await post(rally, id, [say("p_maya", "Atlas, one.")]);
    expect(spent.map((event) => event.type)).toContain("session.budget_reached");
    expect(upstream.responses).toHaveLength(1);
    expect(upstream.modelLookups).toEqual([]);
    expect(recorded.map((event) => event.kind)).toEqual(["inference"]);
  });

  it("meters and logs a failed summary, and leaves the turn and the transcript as they were", async () => {
    const { upstream, rally, recorded, id } = await setUp({ compactAt: 0.5 });
    upstream.queue(
      { text: "One." },
      { text: "Two.", usage: { input_tokens: 900 } },
      { fail: { code: "overloaded", message: "The provider is overloaded." }, cost: 0.002 },
      { text: "Three." },
    );
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    const second = await post(rally, id, [say("p_maya", "Atlas, two.")]);
    const settled = second.map((event) => event.type);
    expect(settled).toContain("session.turn.completed");
    expect(settled).not.toContain("session.turn.failed");
    expect(logged("rally_compaction_failed")).toEqual([{ event: "rally_compaction_failed", code: "overloaded" }]);
    expect(recorded.filter((event) => event.kind === "compaction").map((event) => event.cost)).toEqual([0.002]);
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(read.body.usage.cost).toBe(0.004);

    await post(rally, id, [say("p_maya", "Atlas, three.")]);
    const third = upstream.responses[3]!;
    expect(JSON.stringify(third.input)).toContain("Atlas, one.");
    expect(String(third.instructions)).not.toContain("rally_summary");
  });

  it("skips with a logged reason when the catalog does not list the model", async () => {
    const { upstream, rally, id } = await setUp({ compactAt: 0.5 });
    upstream.contextLengths = {};
    upstream.queue({ text: "One.", usage: { input_tokens: 990 } });
    await post(rally, id, [say("p_maya", "Atlas, one.")]);
    expect(upstream.modelLookups).toEqual([MODEL]);
    expect(upstream.responses).toHaveLength(1);
    expect(logged("rally_compaction_skipped")).toEqual([{ event: "rally_compaction_skipped", reason: "model_not_listed" }]);
  });

  it("refuses a share outside (0, 1] when the server is built, naming the option", async () => {
    const upstream = await new FakeUpstream().start();
    running.push({ stop: () => upstream.stop() });
    for (const compactAt of [0, 1.5, Number.NaN]) {
      await expect(startRally({ upstream, config: { compactAt } })).rejects.toThrow(/^compactAt must be/u);
    }
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { UsageEvent } from "../src/config";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A model call whose usage carries no cost is not free. It reaches the usage
// port flagged `costMissing`, and Rally logs `rally_cost_missing` with ids,
// model and token counts only, never what the model or the provider wrote.

const running: { stop(): Promise<void> }[] = [];
let errors: MockInstance<typeof console.error>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

function costMissingLines(): Record<string, unknown>[] {
  return errors.mock.calls
    .map(([line]) => (typeof line === "string" && line.startsWith("{") ? (JSON.parse(line) as Record<string, unknown>) : null))
    .filter((line): line is Record<string, unknown> => line?.event === "rally_cost_missing");
}

it("reports a session call and a decision the upstream gave no cost for as missing, not free", async () => {
  const upstream = await new FakeUpstream().start();
  const recorded: UsageEvent[] = [];
  const rally = await startRally({ upstream, config: { usage: { record: (event) => void recorded.push(event) } } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  upstream.decisionUsage = { input_tokens: 50, output_tokens: 2 };
  upstream.queue({ text: "A secret answer.", usage: { cost: undefined } }, { text: "Priced.", cost: 0.02 });

  const first = await rally.json<{ data: { type: string; turn_id?: string }[] }>(`/v1/sessions/${created.body.id}/events`, {
    body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, go." }] },
  });
  expect(first.status).toBe(200);
  const turnId = first.body.data.find((event) => event.type === "session.turn.completed")!.turn_id;

  expect(recorded.map((event) => [event.kind, event.cost, event.costMissing])).toEqual([
    ["decision", 0, true],
    ["inference", 0, true],
  ]);
  expect(costMissingLines()).toEqual([
    expect.objectContaining({ kind: "decision", model: "typesafe/jev-1.14", session_id: created.body.id, input_tokens: 50, output_tokens: 2 }),
    expect.objectContaining({ kind: "inference", model: "deepseek/deepseek-v4.1-flash-1214", session_id: created.body.id, turn_id: turnId, input_tokens: 10, output_tokens: 5 }),
  ]);
  expect(JSON.stringify(costMissingLines())).not.toContain("secret");

  // A call that reports its cost is not flagged.
  upstream.decisionUsage = { input_tokens: 50, output_tokens: 2, cost: 0.0001 };
  await rally.json(`/v1/sessions/${created.body.id}/events`, {
    body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, again.", reply: "always" }] },
  });
  expect(recorded.at(-1)).toMatchObject({ kind: "inference", cost: 0.02, costMissing: false });
  expect(costMissingLines()).toHaveLength(2);
});

it("meters nothing and logs no missing cost for a call the upstream failed before serving", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const upstream = await new FakeUpstream().start();
  const recorded: UsageEvent[] = [];
  const rally = await startRally({ upstream, config: { usage: { record: (event) => void recorded.push(event) } } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const fail = { code: "server_error", message: "Provider returned error" };
  // Both shapes an unserved failure may take: no usage at all, and usage with no token and no cost.
  upstream.queue({ fail, failUnmetered: true }, { fail, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost: undefined } });

  const stateless = await rally.request("/v1/responses", {
    body: { model: "google/gemini-2.5-flash-lite", input: "Hello", addressing: { mode: "always" } },
  });
  expect(stateless.status).toBe(502);

  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "google/gemini-2.5-flash-lite" }, participants: [{ id: "p_maya", name: "Maya" }] },
  });
  const turn = await rally.json<{ data: { type: string }[] }>(`/v1/sessions/${created.body.id}/events`, {
    body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }] },
  });
  expect(turn.body.data.map((event) => event.type)).toContain("session.turn.failed");

  expect(upstream.responses).toHaveLength(2);
  expect(recorded.filter((event) => event.kind === "inference")).toEqual([]);
  expect(costMissingLines()).toEqual([]);
});

it("meters a failed call that served output, counted a token or reported part of its cost", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const upstream = await new FakeUpstream().start();
  const recorded: UsageEvent[] = [];
  const rally = await startRally({ upstream, config: { usage: { record: (event) => void recorded.push(event) } } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const fail = { code: "server_error", message: "Provider returned error" };
  const zero = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  upstream.queue(
    // Output streamed, then a failure with no usage.
    { text: "Half an answer", fail, failUnmetered: true },
    // Tokens counted, no cost.
    { fail, usage: { cost: undefined } },
    // A BYOK call: OpenRouter's share reported, the provider's missing.
    { fail, usage: { ...zero, cost: 0.002, is_byok: true } },
  );

  for (let call = 0; call < 3; call += 1) {
    const response = await rally.request("/v1/responses", {
      body: { model: "google/gemini-2.5-flash-lite", input: "Hello", addressing: { mode: "always" } },
    });
    expect(response.status).toBe(502);
  }

  expect(recorded.filter((event) => event.kind === "inference").map(({ cost, costMissing, inputTokens }) => ({ cost, costMissing, inputTokens }))).toEqual([
    { cost: 0, costMissing: true, inputTokens: 0 },
    { cost: 0, costMissing: true, inputTokens: 10 },
    { cost: 0.002, costMissing: true, inputTokens: 0 },
  ]);
  expect(costMissingLines()).toHaveLength(3);
});

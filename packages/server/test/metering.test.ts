import { afterEach, expect, it, vi } from "vitest";
import type { UsageEvent } from "../src/config";
import type { RunningRally } from "./helpers/rally";
import { API_KEY, readEvents, startRally } from "./helpers/rally";
import { createRallyServer, staticKeys } from "../src/server";
import { FakeUpstream } from "./helpers/upstream";

// Every model call the upstream charged for reaches the usage port once,
// including a call that failed and one the caller walked away from.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(record: (event: UsageEvent) => void | { refuse: "insufficient_credits" } = () => undefined) {
  const upstream = await new FakeUpstream().start();
  const recorded: UsageEvent[] = [];
  const rally = await startRally({
    upstream,
    config: { usage: { record: async (event) => { recorded.push(event); return record(event); } } },
  });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally, recorded };
}

const participants = [
  { id: "p_maya", name: "Maya" },
  { id: "p_theo", name: "Theo" },
];

/** Starts a streamed request and walks away after the first text delta, having stopped reading for `stallMs`. */
async function abandonAfterFirstDelta(rally: RunningRally, path: string, body: unknown, stallMs = 0): Promise<void> {
  const controller = new AbortController();
  const response = await fetch(`${rally.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!/output_text\.delta/u.test(text)) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The stream ended before any text.");
    text += decoder.decode(value, { stream: true });
  }
  await new Promise((resolve) => setTimeout(resolve, stallMs));
  controller.abort();
}

it("meters a model call that failed after the upstream charged for it", async () => {
  const { upstream, rally, recorded } = await setUp();
  upstream.queue({ text: "Half an answer", fail: { code: "server_error", message: "The provider fell over." }, cost: 0.003 });

  const response = await rally.json<{ error: { code: string } }>("/v1/responses", { body: { model: "openai/gpt-4o-mini", input: "Hello" } });

  expect(response.status).toBe(502);
  expect(response.body.error.code).toBe("upstream_error");
  expect(recorded.map(({ kind, cost }) => ({ kind, cost }))).toEqual([{ kind: "inference", cost: 0.003 }]);
});

it("meters a stateless model call once when the caller walks away mid-stream, and starts no other", async () => {
  const { upstream, rally, recorded } = await setUp();
  // Theo's tool on Maya's turn is refused inside the request, which would otherwise call the model again.
  upstream.queue({ text: "Let me check.", delayMs: 300, cost: 0.004, calls: [{ name: "theo_notes" }] });

  await abandonAfterFirstDelta(rally, "/v1/responses", {
    model: "openai/gpt-4o-mini",
    participants: [participants[0], { ...participants[1], tools: [{ type: "function", name: "theo_notes", parameters: { type: "object", properties: {} } }] }],
    addressing: { mode: "always" },
    input: [{ role: "user", author: "p_maya", content: "Atlas, read Theo's notes." }],
    stream: true,
  });

  await vi.waitFor(() => expect(recorded).toHaveLength(1), { timeout: 3000 });
  expect(recorded[0]).toMatchObject({ kind: "inference", cost: 0.004, participant: "p_maya" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(recorded).toHaveLength(1);
  expect(upstream.responses).toHaveLength(1);
});

it("meters the call when the caller stopped reading before walking away", async () => {
  const { upstream, rally, recorded } = await setUp();
  // More than the sockets buffer, so Rally's next write is waiting for the caller when it leaves.
  upstream.queue({ text: "x".repeat(6_000_000), cost: 0.006 });

  await abandonAfterFirstDelta(rally, "/v1/responses", { model: "openai/gpt-4o-mini", input: "Hello", stream: true }, 1500);

  await vi.waitFor(() => expect(recorded).toHaveLength(1), { timeout: 5000 });
  expect(recorded[0]).toMatchObject({ kind: "inference", cost: 0.006 });
});

it("meters a session turn's model call when the caller walks away mid-stream", async () => {
  const { upstream, rally, recorded } = await setUp();
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini" }, participants },
  });
  upstream.queue({ text: "A long answer that takes a while.", delayMs: 300, cost: 0.005 });

  await abandonAfterFirstDelta(rally, `/v1/sessions/${created.body.id}/events`, {
    events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, summarize.", reply: "always" }],
  });

  await vi.waitFor(() => expect(recorded).toHaveLength(1), { timeout: 3000 });
  expect(recorded[0]).toMatchObject({ kind: "inference", cost: 0.005, participant: "p_maya" });
  // The session's own usage, which its budget reads, counts the call too.
  await vi.waitFor(async () => {
    const session = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${created.body.id}`, { method: "GET" });
    expect(session.body.usage.cost).toBe(0.005);
  }, { timeout: 3000 });
});

it("stops before the conversation model when the addressing decision spends the last credit", async () => {
  const { upstream, rally, recorded } = await setUp((event) => (event.kind === "decision" ? { refuse: "insufficient_credits" } : undefined));
  const body = { model: "openai/gpt-4o-mini", participants, input: [{ role: "user", author: "p_maya", content: "Atlas, what is the plan?" }] };

  const json = await rally.json<Record<string, unknown>>("/v1/responses", { body });
  const streamed = await readEvents(await rally.request("/v1/responses", { body: { ...body, stream: true }, stream: true }));

  expect(json.status).toBe(200);
  expect(json.body).toMatchObject({ status: "incomplete", incomplete_details: { reason: "insufficient_credits" }, output: [], addressing: { decision: "agent" } });
  expect(streamed.map(({ event }) => event)).toEqual(["response.created", "response.in_progress", "response.incomplete"]);
  expect(streamed.at(-1)?.data).toMatchObject({ response: { incomplete_details: { reason: "insufficient_credits" } } });
  expect(recorded.map(({ kind }) => kind)).toEqual(["decision", "decision"]);
  expect(upstream.responses).toHaveLength(0);
});

it("hands a streamed call to the runtime's waitUntil, so on Workers it is metered after the caller leaves", async () => {
  const upstream = await new FakeUpstream().start();
  running.push({ stop: () => upstream.stop() });
  const recorded: UsageEvent[] = [];
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    usage: { record: (event) => { recorded.push(event); } },
  });
  upstream.queue({ text: "A long answer that takes a while.", delayMs: 300, cost: 0.004 });
  const kept: Promise<unknown>[] = [];
  const controller = new AbortController();

  const response = await rally.fetch(
    new Request("http://rally.test/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-4o-mini", input: "Hello", stream: true }),
      signal: controller.signal,
    }),
    {},
    { waitUntil: (work: Promise<unknown>) => kept.push(work) },
  );
  controller.abort();
  await response.body?.cancel();
  await Promise.all(kept);

  expect(recorded).toMatchObject([{ kind: "inference", cost: 0.004 }]);
});

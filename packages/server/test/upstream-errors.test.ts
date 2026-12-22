import type { MockInstance } from "vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventSink } from "../src/sessions/sink";
import { readEvents, startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// An upstream's own error message is its data: the caller gets the status, a
// code and Rally's words, and the message goes to the server's log only.

const running: { stop(): Promise<void> }[] = [];
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Parameters<typeof startRally>[0]["config"] = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

const UPSTREAM_WORDS = "Provider note for key sk-or-v1-abc: slow down";
const logged = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0])).join("\n");

it("keeps an upstream 429 a 429 on a streamed request, in Rally's words, logging its code but not its prose", async () => {
  const { upstream, rally } = await setUp();
  upstream.queue({ refuse: { status: 429, code: "rate_limit_exceeded", message: UPSTREAM_WORDS } });

  const response = await rally.request("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }, stream: true });
  const text = await response.text();

  expect(response.status).toBe(429);
  expect(JSON.parse(text)).toEqual({
    error: { type: "rate_limit_error", code: "rate_limited", param: null, message: "The upstream is rate limiting (rate_limit_exceeded). Retry after a pause." },
  });
  expect(JSON.parse(logged(warn))).toEqual({ event: "rally_upstream_error", status: 429, code: "rate_limit_exceeded" });
  expect(logged(warn)).not.toContain(UPSTREAM_WORDS);
});

it("answers an upstream's rejection of a streamed request with a 400 naming its status and code, not a stream", async () => {
  const { upstream, rally } = await setUp();
  upstream.queue({ refuse: { status: 400, code: "invalid_model", message: UPSTREAM_WORDS } });

  const response = await rally.request("/v1/responses", { body: { model: "no/such-model", input: "Hello", stream: true }, stream: true });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: {
      type: "invalid_request_error",
      code: "upstream_rejected",
      param: null,
      message: "The upstream rejected the request (HTTP 400, invalid_model). Check the model and the fields sent to it.",
    },
  });
});

it("keeps an upstream 404, 413 and 422 a 400, and its 401, 402, 403 and 5xx a 502, so a client retries only those", async () => {
  const { upstream, rally } = await setUp();
  const statuses = [404, 413, 422, 401, 402, 403, 500, 503];
  for (const status of statuses) upstream.queue({ refuse: { status, code: `code_${status}`, message: UPSTREAM_WORDS } });

  const answered: [number, number, string][] = [];
  for (const status of statuses) {
    const response = await rally.json<{ error: { code: string } }>("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello" } });
    answered.push([status, response.status, response.body.error.code]);
  }

  expect(answered).toEqual([
    [404, 400, "upstream_rejected"],
    [413, 400, "upstream_rejected"],
    [422, 400, "upstream_rejected"],
    [401, 502, "upstream_error"],
    [402, 502, "upstream_error"],
    [403, 502, "upstream_error"],
    [500, 502, "upstream_error"],
    [503, 502, "upstream_error"],
  ]);
});

it("names a provider's code only when it is code-shaped: an object falls back to the HTTP status, an overlong one is cut to a code's length", async () => {
  const { upstream, rally } = await setUp();
  const long = "x".repeat(200);
  upstream.queue(
    { refuse: { status: 400, code: { nested: "sk-or-v1-abc" } as unknown as string, message: UPSTREAM_WORDS } },
    { refuse: { status: 400, code: long, message: UPSTREAM_WORDS } },
    { refuse: { status: 400, code: "Provider note for key sk-or-v1-abc", message: UPSTREAM_WORDS } },
  );

  const messages: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const response = await rally.json<{ error: { message: string } }>("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello" } });
    messages.push(response.body.error.message);
  }

  expect(messages).toEqual([
    "The upstream rejected the request (HTTP 400, http_400). Check the model and the fields sent to it.",
    `The upstream rejected the request (HTTP 400, ${"x".repeat(120)}). Check the model and the fields sent to it.`,
    "The upstream rejected the request (HTTP 400, http_400). Check the model and the fields sent to it.",
  ]);
  expect(logged(warn)).not.toContain("sk-or-v1-abc");
});

it("names a failed stream's object-valued code by Rally's fallback, not as [object Object]", async () => {
  const { upstream, rally } = await setUp();
  upstream.queue({ text: "Half", fail: { code: { kind: "overloaded" } as unknown as string, message: UPSTREAM_WORDS } });

  const response = await rally.json<{ error: { message: string } }>("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello" } });

  expect(response.status).toBe(502);
  expect(response.body.error.message).toBe("The upstream failed (response_failed).");
});

it("fails a started stream with the upstream's code and none of its words", async () => {
  const { upstream, rally } = await setUp();
  upstream.queue({ text: "Half", fail: { code: "server_error", message: UPSTREAM_WORDS } });

  const events = await readEvents(await rally.request("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }, stream: true }));

  expect(events.at(-1)?.event).toBe("response.failed");
  expect((events.at(-1)?.data.response as { error: unknown }).error).toEqual({ code: "upstream_error", message: "The upstream failed (server_error)." });
});

it("keeps the upstream's words out of a session's event log", async () => {
  const { upstream, rally } = await setUp();
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  upstream.queue({ text: "Half", fail: { code: "server_error", message: UPSTREAM_WORDS } });

  await rally.json(`/v1/sessions/${created.body.id}/events`, {
    body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }] },
  });
  const log = await rally.json<{ data: { type: string; error?: unknown }[] }>(`/v1/sessions/${created.body.id}/events?after=0`);

  expect(log.status, JSON.stringify(log.body)).toBe(200);
  expect(log.body.data.find((event) => event.type === "session.turn.failed")?.error).toEqual({
    code: "upstream_error",
    message: "The upstream failed (server_error).",
  });
  expect(JSON.stringify(log.body)).not.toContain("sk-or-v1-abc");
});

it("logs an unexpected failure of a started stream by name, never by its message", async () => {
  const { upstream, rally } = await setUp({
    usage: {
      record: () => {
        throw new TypeError("connection to postgres://ledger:hunter2@db failed");
      },
    },
  });
  // A call that calls a tool: its debit is awaited before the next step, so
  // the port's failure stops the stream. An answer's own debit runs after
  // `response.completed` (founder decision, 2026-12-17).
  upstream.queue({ calls: [{ name: "lookup" }] });

  const events = await readEvents(await rally.request("/v1/responses", { body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }, stream: true }));

  expect((events.at(-1)?.data.response as { error: unknown }).error).toEqual({ code: "internal_error", message: "Rally failed while handling this request." });
  const line = JSON.parse(logged(error)) as Record<string, unknown>;
  expect(line).toMatchObject({ event: "rally_unhandled_error", name: "TypeError", code: null });
  expect(JSON.stringify(line)).not.toContain("hunter2");
});

it("logs an unexpected failure of a session request's event stream by name", async () => {
  const sink = new EventSink(false);

  await sink.failed(new RangeError("row value secret-value out of range"));

  expect(await (await sink.json()).json()).toEqual({ object: "list", data: [{ type: "error", error: { code: "internal_error", message: "Rally failed while running this request." } }] });
  expect(JSON.parse(logged(error))).toMatchObject({ event: "rally_unhandled_error", name: "RangeError" });
  expect(logged(error)).not.toContain("secret-value");
});

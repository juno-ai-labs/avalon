import { afterEach, describe, expect, it, vi } from "vitest";
import type { RetryDelay, RetryPolicy } from "../../src/core";
import { requestJSON } from "../../src/core";
import type { ClientOptions, ResponseStreamEvent } from "../../src/index";
import { Rally, RallyError } from "../../src/index";

/** A request as the fake network saw it. */
interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Answer = Response | Error | ((signal: AbortSignal | undefined) => Promise<Response>);

/** A client whose network answers from a script and records what was sent. */
function scripted(answers: Answer[], options: ClientOptions = {}): { rally: Rally; sent: Sent[] } {
  const sent: Sent[] = [];
  const rally = new Rally({
    apiKey: "rk_unit_test",
    baseURL: "http://rally.test",
    ...options,
    fetch: async (input, init) => {
      sent.push({
        method: init?.method ?? "GET",
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      const answer = answers.shift();
      if (answer === undefined) throw new Error("The script ran out of answers.");
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return answer(init?.signal ?? undefined);
      return answer;
    },
  });
  return { rally, sent };
}

function sse(frames: readonly object[], options: { cutAfter?: number } = {}): Response {
  const text = frames.map((frame) => `event: ${String((frame as { type?: string }).type)}\ndata: ${JSON.stringify(frame)}\n\n`).join("");
  return new Response(text.slice(0, options.cutAfter), { headers: { "content-type": "text/event-stream" } });
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

const created = { type: "response.created", sequence_number: 0, response: { id: "resp_1", status: "in_progress", output: [] } };

describe("sending a request", () => {
  it("sends the body exactly as written, with JSON and bearer headers", async () => {
    const { rally, sent } = scripted([Response.json({ id: "resp_1", object: "response", output: [] })], { defaultHeaders: { "x-team": "growth" } });

    await rally.responses.create({ model: "test/model", input: "hi", reasoning: { effort: "low" } }, { headers: { "x-call": "1" } });

    expect(sent).toEqual([
      {
        method: "POST",
        url: "http://rally.test/v1/responses",
        headers: {
          accept: "application/json",
          authorization: "Bearer rk_unit_test",
          "content-type": "application/json",
          "x-call": "1",
          "x-team": "growth",
        },
        body: { model: "test/model", input: "hi", reasoning: { effort: "low" } },
      },
    ]);
  });

  it("joins the text of every output_text part into output_text", async () => {
    const { rally } = scripted([
      Response.json({
        output: [
          { type: "rally:refused_call", id: "rc_1" },
          { type: "message", content: [{ type: "output_text", text: "Paris is " }, { type: "refusal", refusal: "no" }] },
          { type: "message", content: [{ type: "output_text", text: "sunny." }] },
        ],
      }),
    ]);

    expect((await rally.responses.create({ model: "test/model" })).output_text).toBe("Paris is sunny.");
  });

  it("keeps fields and item types it does not know", async () => {
    const { rally } = scripted([Response.json({ output: [{ type: "reasoning", id: "rs_1", summary: [] }], new_field: { a: 1 } })]);

    const response = await rally.responses.create({ model: "test/model" });
    expect(response).toMatchObject({ output: [{ type: "reasoning", id: "rs_1", summary: [] }], new_field: { a: 1 } });
  });
});

describe("retries", () => {
  it("makes one attempt unless retries are set", async () => {
    const { rally, sent } = scripted([new Response("busy", { status: 503 })]);

    const error = await failure(rally.sessions.retrieve("sess_1"));
    expect(error).toMatchObject({ status: 503, message: "Rally answered 503 without an error body." });
    expect(sent).toHaveLength(1);
  });

  it("sends session events without ids when retries are off", async () => {
    const { rally, sent } = scripted([Response.json({ object: "list", data: [] })]);

    await rally.sessions.events.create("sess_1", { events: [{ type: "session.input.message", content: "hi" }] });
    expect(sent[0]?.body).toEqual({ events: [{ type: "session.input.message", content: "hi" }] });
  });

  it("retries a 503 and a refused connection, resending the same client event ids", async () => {
    const { rally, sent } = scripted(
      [new Response("busy", { status: 503 }), new TypeError("fetch failed"), Response.json({ object: "list", data: [] })],
      { maxRetries: 2 },
    );

    await rally.sessions.events.create("sess_1", {
      events: [
        { type: "session.input.message", content: "hi" },
        { type: "session.input.cancel", id: "mine" },
      ],
    });
    const ids = sent.map((request) => (request.body as { events: { id?: string }[] }).events.map((event) => event.id));
    expect(sent).toHaveLength(3);
    expect(ids[0]?.[0]).toMatch(/^[0-9a-f-]{36}$/u);
    expect(ids[0]?.[1]).toBe("mine");
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[2]).toEqual(ids[0]);
  });

  it("does not retry a 400, and stops after maxRetries", async () => {
    const invalid = scripted([Response.json({ error: { code: "invalid_field", param: "model", message: "model: too_small" } }, { status: 400 })], { maxRetries: 3 });
    expect(await failure(invalid.rally.responses.create({ model: "" }))).toMatchObject({ status: 400, param: "model" });
    expect(invalid.sent).toHaveLength(1);

    const busy = scripted([new Response("", { status: 500 }), new Response("", { status: 502 })], { maxRetries: 1 });
    expect(await failure(busy.rally.sessions.retrieve("sess_1"))).toMatchObject({ status: 502 });
    expect(busy.sent).toHaveLength(2);
  });

  it("lets one call's maxRetries override the client's", async () => {
    const { rally, sent } = scripted([new Response("", { status: 429 }), Response.json({ id: "sess_1" })], { maxRetries: 0 });

    expect(await rally.sessions.retrieve("sess_1", { maxRetries: 1 })).toEqual({ id: "sess_1" });
    expect(sent).toHaveLength(2);
  });

  it("never retries creating a session, since a repeat would create a second one", async () => {
    const { rally, sent } = scripted([new Response("", { status: 503 }), Response.json({ id: "sess_2" })], { maxRetries: 2 });

    const error = await failure(rally.sessions.create({ agent: { model: "test/model" } }, { maxRetries: 2 }));
    expect(error).toMatchObject({ name: "APIStatusError", status: 503 });
    expect(sent).toHaveLength(1);
  });
});

describe("spacing retries", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Runs one GET with `delay` and `policy`, answering from `answers`, and returns when each attempt started. */
  async function attemptTimes(
    answers: (Response | Error)[],
    delay: RetryDelay | undefined,
    policy: RetryPolicy,
    maxRetries: number,
  ): Promise<{ times: number[]; error: unknown }> {
    vi.useFakeTimers({ now: 0 });
    const times: number[] = [];
    const pending = failure(
      requestJSON(
        {
          baseURL: "http://rally.test",
          timeout: undefined,
          maxRetries,
          retryDelay: delay,
          headers: () => ({}),
          retryPolicy: policy,
          fetch: async () => {
            times.push(Date.now());
            const answer = answers.shift()!;
            if (answer instanceof Error) throw answer;
            return answer;
          },
        },
        { method: "GET", path: "/v1/sessions/sess_1" },
      ),
    );
    await vi.runAllTimersAsync();
    return { times, error: await pending };
  }

  it("backs off exponentially with jitter under the caller's retryDelay, and waits what Retry-After asks", async () => {
    const { times, error } = await attemptTimes(
      [new TypeError("fetch failed"), new Response("", { status: 503 }), new Response("", { status: 429, headers: { "retry-after": "1" } }), Response.json({ id: "sess_1" })],
      { initial: 100, max: 1_000 },
      { maxRetryAfterMs: 2_000, random: () => 0.5 },
      3,
    );
    expect(error).toBe(null);
    // 0.5 x 100 x 2^0 = 50, then 0.5 x 100 x 2^1 = 100 more, then Retry-After's 1000.
    expect(times).toEqual([0, 50, 150, 1150]);
  });

  it("never lets a backoff's ceiling pass retryDelay.max", async () => {
    const { times, error } = await attemptTimes(
      [new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed"), Response.json({ id: "sess_1" })],
      { initial: 100, max: 150 },
      { maxRetryAfterMs: 2_000, random: () => 0.5 },
      3,
    );
    expect(error).toBe(null);
    // 0.5 x 100, then 0.5 x min(200, 150), then 0.5 x min(400, 150).
    expect(times).toEqual([0, 50, 125, 200]);
  });

  it("raises instead of waiting when Retry-After asks for longer than the policy honors", async () => {
    const { times, error } = await attemptTimes(
      [new Response("", { status: 503, headers: { "retry-after": "5" } }), Response.json({ id: "sess_1" })],
      { initial: 100, max: 1_000 },
      { maxRetryAfterMs: 2_000, random: () => 0.5 },
      3,
    );
    expect(times).toEqual([0]);
    expect(error).toMatchObject({ status: 503 });
  });

  it("lets one call's retryDelay override the client's", async () => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const times: number[] = [];
    const answers = [new TypeError("fetch failed"), Response.json({ id: "sess_1" })];
    const rally = new Rally({
      apiKey: "rk_unit_test",
      baseURL: "http://rally.test",
      maxRetries: 1,
      retryDelay: { initial: 10_000, max: 10_000 },
      fetch: async () => {
        times.push(Date.now());
        const answer = answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const pending = rally.sessions.retrieve("sess_1", { retryDelay: { initial: 1_000, max: 1_000 } });
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ id: "sess_1" });
    expect(times).toEqual([0, 500]);
  });

  it("with no retryDelay retries at once, and waits however long Retry-After asks", async () => {
    vi.useFakeTimers({ now: 0 });
    const times: number[] = [];
    const answers = [new TypeError("fetch failed"), new Response("", { status: 503 }), new Response("", { status: 503, headers: { "retry-after": "86400" } }), Response.json({ id: "sess_1" })];
    const rally = new Rally({
      apiKey: "rk_unit_test",
      baseURL: "http://rally.test",
      maxRetries: 3,
      fetch: async () => {
        times.push(Date.now());
        const answer = answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const pending = rally.sessions.retrieve("sess_1");
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ id: "sess_1" });
    expect(times).toEqual([0, 0, 0, 86_400_000]);
  });
});

describe("timeouts and aborts", () => {
  const hang = (signal: AbortSignal | undefined) =>
    new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));

  it("raises a RallyError with no status when an attempt times out", async () => {
    const { rally } = scripted([hang]);

    const error = await failure(rally.sessions.retrieve("sess_1", { timeout: 20 }));
    expect(error).toBeInstanceOf(RallyError);
    expect(error).toMatchObject({ status: null, message: "Rally did not answer within 20 ms." });
    expect((error as RallyError).cause).toMatchObject({ name: "TimeoutError" });
  });

  it("stops timing a stream once its headers arrive", async () => {
    const encoder = new TextEncoder();
    // Like a real connection, the body fails when the request's signal aborts.
    const answer = async (signal: AbortSignal | undefined) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          let open = true;
          signal?.addEventListener("abort", () => {
            if (open) controller.error(signal.reason);
            open = false;
          });
          setTimeout(() => {
            if (!open) return;
            open = false;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "session.idle", sequence: 3 })}\n\n`));
            controller.close();
          }, 60);
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    const { rally } = scripted([answer]);

    const types: string[] = [];
    for await (const event of await rally.sessions.events.stream("sess_1", { events: [{ type: "session.input.respond" }] }, { timeout: 20 })) {
      types.push(event.type);
    }
    expect(types).toEqual(["session.idle"]);
  });

  it("throws the caller's abort reason as it is, and does not retry it", async () => {
    const { rally, sent } = scripted([hang], { maxRetries: 3 });
    const controller = new AbortController();
    const reason = new Error("the user closed the tab");

    const pending = failure(rally.sessions.retrieve("sess_1", { signal: controller.signal }));
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(sent).toHaveLength(1);
  });
});

describe("streams", () => {
  it("raises a response.failed event as a RallyError with its code", async () => {
    const { rally } = scripted([
      sse([created, { type: "response.failed", sequence_number: 1, response: { status: "failed", error: { code: "upstream_error", message: "The upstream failed (overloaded): try later" } } }]),
    ]);

    const seen: string[] = [];
    const stream = await rally.responses.create({ model: "test/model", stream: true });
    const error = await failure(
      (async () => {
        for await (const event of stream) seen.push(event.type);
      })(),
    );
    expect(seen).toEqual(["response.created"]);
    expect(error).toMatchObject({ status: null, code: "upstream_error", message: "The upstream failed (overloaded): try later" });
  });

  it("raises a streamed error event as a RallyError with its code", async () => {
    const { rally } = scripted([sse([{ type: "error", error: { code: "internal_error", message: "Rally failed while running this request." } }])]);

    const stream = await rally.sessions.events.stream("sess_1", { events: [{ type: "session.input.message", content: "hi" }] });
    const error = await failure((async () => { for await (const _event of stream); })());
    expect(error).toMatchObject({ code: "internal_error", message: "Rally failed while running this request." });
  });

  it("raises when a response stream ends before its final event", async () => {
    const delta = { type: "response.output_text.delta", sequence_number: 1, item_id: "msg_1", output_index: 0, content_index: 0, delta: "Hel" };
    const { rally } = scripted([sse([created, delta])]);

    const stream = await rally.responses.create({ model: "test/model", stream: true });
    const seen: ResponseStreamEvent["type"][] = [];
    const error = await failure((async () => { for await (const event of stream) seen.push(event.type); })());
    expect(seen).toEqual(["response.created", "response.output_text.delta"]);
    expect(error).toMatchObject({ name: "StreamError", status: null, message: "The stream ended before Rally sent its final event." });
  });

  it("raises APIConnectionError, keeping the cause, when the connection drops while a stream is read", async () => {
    const dropped = new Error("socket hang up");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`event: response.created\ndata: ${JSON.stringify(created)}\n\n`));
      },
      pull(controller) {
        controller.error(dropped);
      },
    });
    const { rally } = scripted([new Response(body, { headers: { "content-type": "text/event-stream" } })]);

    const stream = await rally.responses.create({ model: "test/model", stream: true });
    const seen: ResponseStreamEvent["type"][] = [];
    const error = await failure((async () => { for await (const event of stream) seen.push(event.type); })());
    expect(seen).toEqual(["response.created"]);
    expect(error).toMatchObject({ name: "APIConnectionError", status: null, cause: dropped });
  });

  it("raises when a session stream is cut inside an event, after the whole events", async () => {
    const stored = { type: "session.input.message", sequence: 1 };
    const text = `event: session.input.message\ndata: ${JSON.stringify(stored)}\n\nevent: session.turn.output_text.delta\ndata: {"type":"session.tu`;
    const { rally } = scripted([new Response(text, { headers: { "content-type": "text/event-stream" } })]);

    const seen: string[] = [];
    const stream = await rally.sessions.events.stream("sess_1", { events: [{ type: "session.input.message", content: "hi" }] });
    const error = await failure((async () => { for await (const event of stream) seen.push(event.type); })());
    expect(seen).toEqual(["session.input.message"]);
    expect(error).toMatchObject({ status: null, message: "The stream ended in the middle of an event." });
  });

  it("raises when a 2xx answer to a stream call is not an event stream", async () => {
    const { rally } = scripted([Response.json({ object: "list", data: [{ type: "session.input.message", sequence: 1 }] })]);

    const error = await failure(rally.sessions.events.stream("sess_1", { events: [{ type: "session.input.message", content: "hi" }] }));
    expect(error).toBeInstanceOf(RallyError);
    expect(error).toMatchObject({ status: 200, message: "Rally answered 200 with application/json instead of an event stream." });
  });

  it("adds output_text to the response a completed event carries", async () => {
    const completed = {
      type: "response.completed",
      sequence_number: 1,
      response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Done." }] }] },
    };
    const { rally } = scripted([sse([created, completed])]);

    const texts: string[] = [];
    for await (const event of await rally.responses.create({ model: "test/model", stream: true })) {
      if (event.type === "response.completed") texts.push(event.response.output_text);
    }
    expect(texts).toEqual(["Done."]);
  });

  it("can be read once", async () => {
    const { rally } = scripted([sse([created, { type: "response.completed", sequence_number: 1, response: { output: [] } }])]);
    const stream = await rally.responses.create({ model: "test/model", stream: true });

    for await (const _event of stream);
    expect(() => stream[Symbol.asyncIterator]()).toThrow("This stream was already read. A stream can be read once.");
  });

  it("cancels the body when the caller leaves the loop early", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "session.idle", sequence: 1 })}\n\n`));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { rally } = scripted([new Response(body, { headers: { "content-type": "text/event-stream" } })]);

    const stream = await rally.sessions.events.stream("sess_1", { events: [{ type: "session.input.cancel" }] });
    for await (const event of stream) {
      expect(event.type).toBe("session.idle");
      break;
    }
    expect(cancelled).toBe(true);
  });

  it("asks for an event stream and raises a refused one before the first event", async () => {
    const { rally, sent } = scripted([Response.json({ error: { type: "invalid_request_error", code: "stateless_only", param: "store", message: "store: this endpoint is stateless." } }, { status: 400 })]);

    const error = await failure(rally.responses.create({ model: "test/model", stream: true, store: true }));
    expect(error).toMatchObject({ status: 400, code: "stateless_only", param: "store" });
    expect(sent[0]?.headers.accept).toBe("text/event-stream");
    expect(sent[0]?.body).toEqual({ model: "test/model", stream: true, store: true });
  });
});

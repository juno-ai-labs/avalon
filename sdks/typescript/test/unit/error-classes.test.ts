import { describe, expect, it } from "vitest";
import { APIConnectionError, APIStatusError, APITimeoutError, Rally, RallyError, StreamError } from "../../src/index";

type Answer = Response | Error | ((signal: AbortSignal | undefined) => Promise<Response>);

function client(answer: Answer, timeout?: number): Rally {
  return new Rally({
    apiKey: "rk_unit_test",
    baseURL: "http://rally.test",
    ...(timeout === undefined ? {} : { timeout }),
    fetch: async (_input, init) => {
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return answer(init?.signal ?? undefined);
      return answer;
    },
  });
}

function stream(text: string): Response {
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

/** The class chain of what a call threw, nearest first, up to RallyError. */
async function classes(call: () => Promise<unknown>): Promise<string[]> {
  const error: unknown = await call().then(
    () => null,
    (caught: unknown) => caught,
  );
  const chain: string[] = [];
  for (const kind of [APITimeoutError, APIConnectionError, APIStatusError, StreamError, RallyError]) {
    if (error instanceof kind) chain.push(kind.name);
  }
  return [...chain, (error as { name?: string } | null)?.name ?? "nothing thrown"];
}

async function drain(events: AsyncIterable<unknown>): Promise<void> {
  for await (const event of events) void event;
}

describe("which error class a failure raises", () => {
  it("raises APIStatusError for an answer outside 2xx", async () => {
    const rally = client(Response.json({ error: { code: "session_not_found", message: "No such session." } }, { status: 404 }));

    expect(await classes(() => rally.sessions.retrieve("sess_gone"))).toEqual(["APIStatusError", "RallyError", "APIStatusError"]);
  });

  it("raises APIConnectionError, and not a timeout, for a refused connection", async () => {
    const rally = client(new TypeError("fetch failed"));

    expect(await classes(() => rally.sessions.retrieve("sess_1"))).toEqual(["APIConnectionError", "RallyError", "APIConnectionError"]);
  });

  it("raises APITimeoutError, which is also an APIConnectionError, when an attempt runs past the timeout", async () => {
    const never = (signal: AbortSignal | undefined) =>
      new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error)));
    const rally = client(never, 5);

    expect(await classes(() => rally.sessions.retrieve("sess_1"))).toEqual(["APITimeoutError", "APIConnectionError", "RallyError", "APITimeoutError"]);
  });

  it("raises StreamError for an error event, a failed response and a stream cut inside an event", async () => {
    const errorEvent = client(stream('event: error\ndata: {"type":"error","error":{"code":"turn_failed","message":"The turn failed."}}\n\n'));
    const failed = client(stream('event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"upstream_error","message":"No."}}}\n\n'));
    const cut = client(stream('event: session.idle\ndata: {"type":"sess'));

    const thrown = [
      await classes(async () => drain(await errorEvent.sessions.events.stream("sess_1", { events: [] }))),
      await classes(async () => drain(await failed.responses.create({ model: "m", stream: true }))),
      await classes(async () => drain(await cut.sessions.events.stream("sess_1", { events: [] }))),
    ];

    expect(thrown).toEqual([
      ["StreamError", "RallyError", "StreamError"],
      ["StreamError", "RallyError", "StreamError"],
      ["StreamError", "RallyError", "StreamError"],
    ]);
  });

  it("raises the base RallyError for a client with no base URL", () => {
    let thrown: unknown;
    try {
      new Rally({ apiKey: "rk_unit_test" });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RallyError);
    expect((thrown as RallyError).name).toBe("RallyError");
  });
});

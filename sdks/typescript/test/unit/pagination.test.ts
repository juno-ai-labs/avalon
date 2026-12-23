import { describe, expect, it } from "vitest";
import { Rally } from "../../src/index";

/** A log of five events, served two at a time unless the request asks otherwise. */
const LOG = [1, 2, 3, 4, 5].map((sequence) => ({ type: "session.idle", id: `evt_${sequence}`, sequence, turn_id: null, created_at: 0 }));

function logClient(options: { failAfter?: number } = {}): { rally: Rally; queries: string[] } {
  const queries: string[] = [];
  const rally = new Rally({
    apiKey: "rk_unit_test",
    baseURL: "http://rally.test",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      queries.push(`${url.search}${new Headers(init?.headers).has("x-trace") ? " traced" : ""}`);
      const after = Number(url.searchParams.get("after") ?? 0);
      if (options.failAfter !== undefined && after >= options.failAfter) {
        return Response.json({ error: { code: "session_not_found", message: "No such session." } }, { status: 404 });
      }
      const limit = Number(url.searchParams.get("limit") ?? 2);
      const rest = LOG.filter((event) => event.sequence > after);
      const data = rest.slice(0, limit);
      return Response.json({ object: "list", data, last_sequence: data.at(-1)?.sequence ?? after, has_more: rest.length > data.length });
    },
  });
  return { rally, queries };
}

describe("listing a session's events", () => {
  it("resolves to one page when awaited", async () => {
    const { rally, queries } = logClient();

    const page = await rally.sessions.events.list("sess_1", { limit: 2 });

    expect(page.data.map((event) => event.sequence)).toEqual([1, 2]);
    expect({ has_more: page.has_more, last_sequence: page.last_sequence }).toEqual({ has_more: true, last_sequence: 2 });
    expect(queries).toEqual(["?limit=2"]);
  });

  it("reads every event to the end of the log with for await, a page at a time", async () => {
    const { rally, queries } = logClient();
    const sequences: number[] = [];

    for await (const event of rally.sessions.events.list("sess_1", { after: 1, limit: 2 }, { headers: { "x-trace": "1" } })) {
      sequences.push(event.sequence);
    }

    expect(sequences).toEqual([2, 3, 4, 5]);
    expect(queries).toEqual(["?after=1&limit=2 traced", "?after=3&limit=2 traced"]);
  });

  it("fetches a further page only when the loop reaches it", async () => {
    const { rally, queries } = logClient();
    const seen: number[] = [];

    for await (const event of rally.sessions.events.list("sess_1")) {
      seen.push(event.sequence);
      if (event.sequence === 2) break;
    }

    expect(seen).toEqual([1, 2]);
    expect(queries).toEqual([""]);
  });

  it("raises a later page's failure from the loop, after the events before it", async () => {
    const { rally } = logClient({ failAfter: 2 });
    const seen: number[] = [];
    let thrown: unknown;

    try {
      for await (const event of rally.sessions.events.list("sess_1")) seen.push(event.sequence);
    } catch (error) {
      thrown = error;
    }

    expect(seen).toEqual([1, 2]);
    expect(thrown).toMatchObject({ name: "APIStatusError", status: 404, code: "session_not_found" });
  });

  it("ends on an empty page that says there is more, as limit 0 gives", async () => {
    const { rally, queries } = logClient();
    const seen: number[] = [];

    for await (const event of rally.sessions.events.list("sess_1", { limit: 0 })) seen.push(event.sequence);

    expect(seen).toEqual([]);
    expect(queries).toEqual(["?limit=0"]);
  });

  it("is still a promise: then, catch and Promise.all work on it", async () => {
    const { rally } = logClient();

    const [first, counted] = await Promise.all([
      rally.sessions.events.list("sess_1", { limit: 1 }),
      rally.sessions.events.list("sess_1", { limit: 5 }).then((page) => page.data.length),
    ]);
    const missing = await logClient({ failAfter: 0 })
      .rally.sessions.events.list("sess_1")
      .catch((error: unknown) => (error as { status?: number }).status);

    expect([first.data.length, counted, missing]).toEqual([1, 5, 404]);
  });
});

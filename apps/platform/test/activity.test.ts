import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Account, TestPlatform } from "./helpers";
import { openDatabase, startPlatform } from "./helpers";

let platform: TestPlatform;
let database: pg.Client;

beforeAll(async () => {
  platform = await startPlatform();
  database = await openDatabase();
});

afterAll(async () => {
  await database.end();
  await platform.close();
});

interface Call {
  at: number;
  cost: number;
  model?: string;
  kind?: string;
  input?: number;
  output?: number;
  keyId?: string;
}

/** An account whose ledger holds these model calls. Written straight to the table, because a test sets their times. */
async function withCalls(calls: Call[]): Promise<Account> {
  const account = await platform.signUp("ada");
  const accountId = await platform.accountIdOf(account.token);
  for (const call of calls) {
    await database.query(
      `INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at) VALUES ($1, 'usage', $2, $3, $4, $5)`,
      [
        accountId,
        -Math.round(call.cost * 1_000_000),
        randomUUID(),
        { model: call.model ?? "a/one", kind: call.kind ?? "inference", input_tokens: call.input ?? 0, output_tokens: call.output ?? 0, key_id: call.keyId ?? account.keyId },
        call.at,
      ],
    );
  }
  return account;
}

async function activity(token: string, query = "") {
  const answer = await platform.call(`/console/api/activity${query}`, { token });
  expect(answer.status).toBe(200);
  return answer.body;
}

const times = (body: { calls: { created_at: number }[] }) => body.calls.map((call) => call.created_at);

describe("the console's activity", () => {
  it("lists a call the platform metered, and no payment", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    expect((await platform.respond(ada.key, 0.25)).status).toBe(200);

    const body = await activity(ada.token);
    expect(body).toMatchObject({ count: 1, page: 1, page_size: 50, total_usd: -0.25, models: ["deepseek/deepseek-v4.1-flash-1214"] });
    expect(body.calls).toEqual([expect.objectContaining({ kind: "usage", amount_usd: -0.25, detail: expect.objectContaining({ key_id: ada.keyId, input_tokens: 10, output_tokens: 5 }) })]);
  });

  it("pages through every call once, newest first, and answers the last page for one past it", async () => {
    // Two calls to a time, and each page ends between the two of a pair, where only the id can order them.
    const ada = await withCalls(Array.from({ length: 101 }, (_, index) => ({ at: 1_000 + Math.floor(index / 2), cost: 0.01 })));

    const pages = [await activity(ada.token), await activity(ada.token, "?page=2"), await activity(ada.token, "?page=3")];
    expect(pages.map((body) => [body.page, body.calls.length, body.count, body.total_usd])).toEqual([
      [1, 50, 101, -1.01],
      [2, 50, 101, -1.01],
      [3, 1, 101, -1.01],
    ]);
    const seen = pages.flatMap((body) => body.calls as unknown as { id: number }[]).map((call) => call.id);
    expect(seen).toEqual([...new Set(seen)].sort((a, b) => b - a));
    expect(seen).toHaveLength(101);

    const past = await activity(ada.token, "?page=9");
    expect([past.page, times(past)]).toEqual([3, [1_000]]);
  });

  it("filters by model, kind, key and time, together, and counts and totals only what matches", async () => {
    const ada = await withCalls([
      { at: 1_000, cost: 0.1 },
      { at: 2_000, cost: 0.2, model: "b/two" },
      { at: 3_000, cost: 0.3, model: "b/two", kind: "decision" },
      { at: 4_000, cost: 0.4, keyId: "key_other" },
    ]);
    const matching = async (query: string) => {
      const body = await activity(ada.token, query);
      expect(body.models).toEqual(["a/one", "b/two"]);
      return [times(body), body.count, body.total_usd];
    };

    expect(await matching("?model=b/two")).toEqual([[3_000, 2_000], 2, -0.5]);
    expect(await matching("?kind=decision")).toEqual([[3_000], 1, -0.3]);
    expect(await matching("?key_id=key_other")).toEqual([[4_000], 1, -0.4]);
    expect(await matching("?since=2000&until=4000")).toEqual([[3_000, 2_000], 2, -0.5]);
    expect(await matching("?model=b/two&kind=inference")).toEqual([[2_000], 1, -0.2]);
    expect(await matching("?model=&kind=&key_id=&since=&until=4000&page=")).toEqual([[3_000, 2_000, 1_000], 3, -0.6]);
    expect(await matching("?model=c/three")).toEqual([[], 0, 0]);
  });

  it("orders by time, cost and tokens, both ways", async () => {
    const ada = await withCalls([
      { at: 1_000, cost: 0.2, input: 9, output: 100 },
      { at: 2_000, cost: 0.3, input: 100, output: 10 },
      // An upstream's count is stored as it came, whole or not.
      { at: 3_000, cost: 0.1, input: 10.5, output: 9.5 },
    ]);
    const ordered = async (sort: string) => [times(await activity(ada.token, `?sort=${sort}`)), times(await activity(ada.token, `?sort=${sort}&order=asc`))];

    expect(await ordered("time")).toEqual([[3_000, 2_000, 1_000], [1_000, 2_000, 3_000]]);
    expect(await ordered("cost")).toEqual([[2_000, 1_000, 3_000], [3_000, 1_000, 2_000]]);
    expect(await ordered("input")).toEqual([[2_000, 3_000, 1_000], [1_000, 3_000, 2_000]]);
    expect(await ordered("output")).toEqual([[1_000, 2_000, 3_000], [3_000, 2_000, 1_000]]);
  });

  it("shows nothing of another account's, even filtered by its key", async () => {
    const ada = await withCalls([{ at: 1_000, cost: 0.1 }]);
    const ben = await platform.signUp("ben");
    expect(await activity(ben.token, `?key_id=${ada.keyId}`)).toMatchObject({ calls: [], count: 0, total_usd: 0, models: [] });
  });

  it("refuses a caller who is not signed in, and names a parameter it cannot read", async () => {
    for (const token of [undefined, "rc_unknown"]) {
      expect(await platform.call("/console/api/activity", token ? { token } : {})).toMatchObject({ status: 401, body: { error: { code: "not_signed_in" } } });
    }
    const ada = await platform.signUp("ada");
    for (const [query, param] of [["page=0", "page"], ["sort=model", "sort"], ["since=monday", "since"], ["model=%00", "model"], ["key_id=a%00", "key_id"]] as const) {
      expect(await platform.call(`/console/api/activity?${query}`, { token: ada.token })).toMatchObject({ status: 400, body: { error: { code: "invalid_field", param } } });
    }
  });
});

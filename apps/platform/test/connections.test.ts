import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { watchPostgres } from "../../../packages/server/test/helpers/postgres-wire";
import { until } from "../../../packages/server/test/helpers/staging";
import type { TestPlatform } from "./helpers";
import { paidCheckout, startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  // The platform as Workers runs it: the store's connection handling is
  // chosen by the runtime's user agent, so this file runs as that runtime.
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  platform = await startPlatform();
});

afterAll(async () => {
  await platform.close();
  vi.unstubAllGlobals();
});

/** Runs one request and waits for its connection to end, returning the statements it sent and the connections it opened and ended. */
async function onWire<T>(request: () => Promise<T>): Promise<{ result: T; statements: string[]; connects: number; ends: number }> {
  const wire = watchPostgres();
  try {
    const result = await request();
    await until(() => wire.ends() >= wire.connects(), "the request's connection ended");
    return { result, statements: [...wire.statements], connects: wire.connects(), ends: wire.ends() };
  } finally {
    wire.restore();
  }
}

describe("the hosted platform on Workers", () => {
  it("opens one database connection per request, shared by the key check, the store and metering", async () => {
    const account = await platform.signUp("connections");
    await platform.credit(account.token, 1_000);

    const stateless = await onWire(async () => (await platform.respond(account.key, 0.25)).text());
    expect([stateless.connects, stateless.ends]).toEqual([1, 1]);

    const created = await onWire(() =>
      platform.api<{ id: string }>(account.key, "/v1/sessions", { body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }] } }),
    );
    // The key check with its in-flight hold, the create's one statement, and
    // the hold given back after the answer, on the same connection.
    expect([created.result.status, created.statements, created.connects, created.ends]).toEqual([200, ["WITH", "WITH", "UPDATE"], 1, 1]);

    platform.upstream.queue({ text: "On it.", cost: 0.25 });
    const turn = await onWire(() =>
      platform.api<{ data: { type: string }[] }>(account.key, `/v1/sessions/${created.result.body.id}/events`, {
        body: { events: [{ type: "session.input.message", author: "p_maya", content: "Go.", reply: "always" }] },
      }),
    );
    expect(turn.result.body.data.map((event) => event.type)).toContain("session.turn.completed");
    expect([turn.connects, turn.ends]).toEqual([1, 1]);
  });

  it("asks for and finishes a sign-in, credits a purchase and reads the account overview and its activity in one statement each", async () => {
    const email = `one-${randomUUID()}@example.test`;
    const asked = await onWire(() => platform.ask(email));
    expect(asked.statements).toEqual(["WITH"]);
    const { request, link } = asked.result;
    const opened = await onWire(() => platform.call("/console/api/sign-in/open", { body: { token: link, request } }));
    expect([opened.result.status, opened.statements]).toEqual([200, ["WITH"]]);
    const token = opened.result.body.token;
    const again = await platform.ask(email);
    const { code } = (await platform.call("/console/api/sign-in/show-code", { body: { token: again.link } })).body;
    const entered = await onWire(() => platform.call("/console/api/sign-in/code", { body: { request: again.request, code } }));
    expect([entered.result.status, entered.statements]).toEqual([200, ["WITH"]]);
    const accountId = await platform.accountIdOf(token);

    const credited = await onWire(() => platform.deliver(paidCheckout(accountId, `cs_${randomUUID()}`, 10_000)));
    expect([credited.result.body.credited, credited.statements]).toEqual([true, ["WITH"]]);

    const overview = await onWire(() => platform.call("/console/api/account", { token }));
    expect([overview.result.status, overview.result.body.balance_usd, overview.statements, overview.connects]).toEqual([200, 92, ["SELECT"], 1]);

    const activity = await onWire(() => platform.call("/console/api/activity", { token }));
    expect([activity.result.status, activity.statements, activity.connects]).toEqual([200, ["WITH"], 1]);
  });
});

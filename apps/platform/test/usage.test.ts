import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Account, TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  platform = await startPlatform();
});

afterAll(async () => {
  await platform.close();
});

type Event = Record<string, unknown> & { type: string };

async function usageRows(token: string) {
  const account = await platform.call("/console/api/account", { token });
  return account.body.ledger.filter((row) => row.kind === "usage");
}

async function openSession(account: Account): Promise<string> {
  const created = await platform.api<{ id: string }>(account.key, "/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  expect(created.status).toBe(200);
  return created.body.id;
}

function say(account: Account, sessionId: string, author: string) {
  return platform.api<{ data: Event[]; error: { code: string } }>(account.key, `/v1/sessions/${sessionId}/events`, {
    body: { events: [{ type: "session.input.message", author, content: "Atlas, go.", reply: "always" }] },
  });
}

describe("the platform's usage adapter", () => {
  it("debits a session turn once, at provider cost, for the participant it acted for", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    const id = await openSession(ada);

    platform.upstream.queue({ text: "Done.", cost: 0.3 });
    expect((await say(ada, id, "p_maya")).status).toBe(200);

    expect(await usageRows(ada.token)).toEqual([
      expect.objectContaining({ amount_usd: -0.3, detail: expect.objectContaining({ kind: "inference", cost: 0.3, participant: "p_maya", session_id: id }) }),
    ]);
    expect((await platform.call("/console/api/account", { token: ada.token })).body.balance_usd).toBe(8.9);
  });

  it("lists the latest 50 model calls in the console's ledger, and the purchase before them", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    expect((await platform.respond(ada.key, 0.02)).status).toBe(200);
    // The debit lands after the answer; wait, so this call's row is the oldest.
    await platform.settled();
    for (let call = 0; call < 50; call += 1) expect((await platform.respond(ada.key, 0.01)).status).toBe(200);

    const { ledger } = (await platform.call("/console/api/account", { token: ada.token })).body;
    expect(ledger.slice(0, 50).map((row) => [row.kind, row.amount_usd])).toEqual(Array(50).fill(["usage", -0.01]));
    expect(ledger.slice(50).map((row) => [row.kind, row.amount_usd])).toEqual([
      ["fee", -0.8],
      ["purchase", 10],
    ]);
  });

  it("marks a call the upstream reported no cost for on its ledger row, debiting nothing", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    const id = await openSession(ada);

    platform.upstream.queue({ text: "Done.", usage: { cost: undefined } });
    expect((await say(ada, id, "p_maya")).status).toBe(200);

    expect(await usageRows(ada.token)).toEqual([
      expect.objectContaining({ amount_usd: 0, detail: expect.objectContaining({ kind: "inference", cost: 0, cost_missing: true, session_id: id }) }),
    ]);
    expect((await platform.call("/console/api/account", { token: ada.token })).body.balance_usd).toBe(9.2);
  });

  it("debits a stateless call once, at provider cost, for the participant it acted for", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);

    platform.upstream.queue({ text: "Done.", cost: 0.25 });
    const response = await platform.api(ada.key, "/v1/responses", {
      body: {
        model: "deepseek/deepseek-v4.1-flash-1214",
        participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
        addressing: { mode: "always" },
        input: [{ role: "user", author: "p_theo", content: "Atlas, go." }],
      },
    });
    expect(response.status).toBe(200);

    const rows = await usageRows(ada.token);
    expect(rows).toEqual([expect.objectContaining({ amount_usd: -0.25, detail: expect.objectContaining({ kind: "inference", cost: 0.25, participant: "p_theo" }) })]);
    expect(rows[0]!.detail).not.toHaveProperty("session_id");
  });

  it("meters a streamed call through the Worker's waitUntil after the caller has gone", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    platform.upstream.queue({ text: "A long answer that takes a while.", delayMs: 300, cost: 0.2 });
    const kept: Promise<unknown>[] = [];
    const controller = new AbortController();

    const response = await platform.handler.fetch(
      new Request(`${platform.base}/v1/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${ada.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream: true }),
        signal: controller.signal,
      }),
      {},
      { waitUntil: (work: Promise<unknown>) => kept.push(work) },
    );
    controller.abort();
    await response.body?.cancel();
    await Promise.all(kept);

    expect(await usageRows(ada.token)).toEqual([expect.objectContaining({ amount_usd: -0.2 })]);
  });

  it("answers one more queued turn after an answer takes the balance below zero, and leaves the rest waiting", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 100);
    const id = await openSession(ada);
    let open!: () => void;
    const answering = new Promise<void>((resolve) => { open = resolve; });
    // $0.92 of credit, and each answer costs $1.
    platform.upstream.queue({ text: "Done.", cost: 1, hold: answering }, { text: "Done.", cost: 1 });
    const first = say(ada, id, "p_maya");
    await expect.poll(async () => (await platform.api<{ status: string }>(ada.key, `/v1/sessions/${id}`)).body.status).toBe("in_progress");
    for (let asked = 0; asked < 4; asked += 1) {
      expect((await say(ada, id, "p_theo")).body.data.map((event) => event.type)).toContain("session.turn.queued");
    }
    open();
    expect((await first).body.data.filter((event) => event.type === "session.turn.completed")).toHaveLength(2);
    expect((await platform.call("/console/api/account", { token: ada.token })).body.balance_usd).toBe(-1.08);
  });

  it("stops a running turn when a call takes the balance below zero, then refuses the session's next request with 402 before the model", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 100);
    const id = await openSession(ada);

    // The step costs more than the $0.92 left and asks for a tool, so an unstopped turn would call the model again.
    platform.upstream.queue({ calls: [{ name: "unknown_tool" }], cost: 1 });
    const callsBefore = platform.upstream.responses.length;
    const spent = await say(ada, id, "p_maya");
    expect(spent.status).toBe(200);
    expect(spent.body.data.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "insufficient_credits" } });
    expect(platform.upstream.responses.length).toBe(callsBefore + 1);
    expect((await usageRows(ada.token)).map((row) => row.amount_usd)).toEqual([-1]);
    expect((await platform.call("/console/api/account", { token: ada.token })).body.balance_usd).toBe(-0.08);

    const refused = await say(ada, id, "p_maya");
    expect(refused.status).toBe(402);
    expect(refused.body.error.code).toBe("insufficient_credits");
    expect(platform.upstream.responses.length).toBe(callsBefore + 1);
  });
});

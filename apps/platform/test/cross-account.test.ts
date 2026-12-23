import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  platform = await startPlatform();
});

afterAll(async () => {
  await platform.close();
});

describe("one account's console", () => {
  it("cannot revoke another account's key, which keeps working", async () => {
    const ada = await platform.signUp("ada");
    const ben = await platform.signUp("ben");
    await platform.credit(ada.token, 1_000);

    const revoked = await platform.call(`/console/api/keys/${ada.keyId}`, { method: "DELETE", token: ben.token });
    expect(revoked.status).toBe(404);
    expect(revoked.body.error.code).toBe("key_not_found");
    expect((await platform.respond(ada.key, 0.01)).status).toBe(200);
  });

  it("shows none of another account's keys, usage or ledger", async () => {
    const ada = await platform.signUp("ada");
    const ben = await platform.signUp("ben");
    await platform.credit(ada.token, 1_000);
    expect((await platform.respond(ada.key, 0.02)).status).toBe(200);

    const own = await platform.call("/console/api/account", { token: ada.token });
    expect(own.body.keys.map((key) => key.id)).toEqual([ada.keyId]);
    expect(own.body.ledger.map((row) => row.kind)).toEqual(["fee", "purchase"]);
    expect((await platform.call("/console/api/activity", { token: ada.token })).body.count).toBe(1);

    const other = await platform.call("/console/api/account", { token: ben.token });
    expect(other.body.balance_usd).toBe(0);
    expect(other.body.keys.map((key) => key.id)).toEqual([ben.keyId]);
    expect(other.body.ledger).toEqual([]);
    expect((await platform.call("/console/api/activity", { token: ben.token })).body.count).toBe(0);
  });
});

describe("one account's API key", () => {
  it("gets 404, not 403, for every route on another account's session, and changes nothing", async () => {
    const ada = await platform.signUp("ada");
    const ben = await platform.signUp("ben");
    await platform.credit(ada.token, 1_000);
    // Ben has credit too, so a 402 cannot stand in for the 404 this test is about.
    await platform.credit(ben.token, 1_000);

    const created = await platform.api<{ id: string; last_sequence: number }>(ada.key, "/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
    });
    expect(created.status).toBe(200);
    const id = created.body.id;
    const callsBefore = platform.upstream.responses.length;

    const message = { type: "session.input.message", author: "p_maya", content: "Atlas, hi.", reply: "always" };
    const attempts: [string, string, { method?: string; body?: unknown }][] = [
      ["GET session", `/v1/sessions/${id}`, {}],
      ["update session", `/v1/sessions/${id}`, { body: { metadata: { owner: "ben" } } }],
      ["post events", `/v1/sessions/${id}/events`, { body: { events: [message] } }],
      ["list events", `/v1/sessions/${id}/events`, {}],
      ["put participant", `/v1/sessions/${id}/participants/p_ben`, { method: "PUT", body: { name: "Ben" } }],
      ["delete participant", `/v1/sessions/${id}/participants/p_theo`, { method: "DELETE" }],
      ["delete session", `/v1/sessions/${id}`, { method: "DELETE" }],
    ];
    const statuses: Record<string, number> = {};
    for (const [name, path, init] of attempts) statuses[name] = (await platform.api(ben.key, path, init)).status;
    expect(statuses).toEqual({
      "GET session": 404,
      "update session": 404,
      "post events": 404,
      "list events": 404,
      "put participant": 404,
      "delete participant": 404,
      "delete session": 404,
    });
    expect(platform.upstream.responses.length).toBe(callsBefore);

    const after = await platform.api<{ last_sequence: number; metadata: Record<string, unknown>; participants: { id: string }[] }>(
      ada.key,
      `/v1/sessions/${id}`,
    );
    expect(after.status).toBe(200);
    expect(after.body.participants.map((participant) => participant.id)).toEqual(["p_maya", "p_theo"]);
    expect(after.body.metadata).toEqual({});
    expect(after.body.last_sequence).toBe(created.body.last_sequence);
  });
});

import { afterEach, describe, expect, it, inject } from "vitest";
import { postgresFor, postgresRequestScope, postgresStore } from "../src/store/postgres";
import { watchPostgres } from "./helpers/postgres-wire";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

const running: { stop(): Promise<void> | void }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

/**
 * The server as it runs on Workers: one connection per request
 * (`postgresRequestScope` in `client` mode), shared by every store call the
 * request makes, the lease renewal included (founder decision, 2026-12-17).
 */
describe("one database connection per request", () => {
  it("opens one connection for a create and one for a turn that renews its lease, and ends each after its request", async () => {
    const url = inject("databaseUrl");
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({
      upstream,
      config: {
        requestScope: postgresRequestScope(() => url, "client"),
        store: (env) => postgresStore(postgresFor(env, url)),
        // Renews while the model call is held, on the request's one connection.
        turnLeaseRenewMs: 5,
      },
    });
    const wire = watchPostgres();
    running.push({ stop: () => wire.restore() }, { stop: () => rally.close() }, { stop: () => upstream.stop() });

    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }] },
    });
    await until(() => wire.ends() === 1, "the create's connection ended");
    expect([created.status, wire.connects(), wire.ends()]).toEqual([200, 1, 1]);

    wire.reset();
    const model = latch();
    upstream.queue({ text: "On it.", hold: model.promise });
    const turn = rally.json<{ data: { type: string }[] }>(`/v1/sessions/${created.body.id}/events`, {
      body: { events: [{ type: "session.input.message", author: "p_maya", content: "Go.", reply: "always" }] },
    });
    await until(() => wire.statements.includes("UPDATE"), "the turn renewed its lease");
    model.open();
    const answered = await turn;
    await until(() => wire.ends() === 1, "the turn's connection ended");
    expect(answered.body.data.map((event) => event.type)).toContain("session.turn.completed");
    expect([answered.status, wire.connects(), wire.ends()]).toEqual([200, 1, 1]);
  });
});

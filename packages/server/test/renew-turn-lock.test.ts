import pg from "pg";
import { afterEach, describe, expect, inject, it } from "vitest";
import { mintId } from "../src/ids";
import { testStore } from "./helpers/rally";
import { untilBlockedBy } from "./helpers/row-lock";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("the Postgres store's lease renewal", () => {
  it("reports the cancel and the steer written by the write it waited on", async () => {
    const store = testStore();
    const accountId = mintId("acct");
    const sessionId = mintId("sess");
    await store.create({ id: sessionId, accountId, agent: { model: "test/model" }, budgetLimitMicro: null, metadata: {}, participants: [], credentials: [], items: [] });
    const turnId = mintId("turn");
    const appended = await store.append(accountId, sessionId, {
      entries: [{ events: [], turn: { id: turnId, onBehalfOf: null, messageId: null, agent: { model: "test/model" } } }],
      schedule: true,
    });
    const lease = appended.granted!;
    const read = (await store.load(accountId, sessionId))!.session.lastSequence;

    // A second connection does what a cancel and a steer do: lock the
    // session's row, write, then commit while the renewal waits on the lock.
    const writer = new pg.Client({ connectionString: inject("databaseUrl") });
    await writer.connect();
    cleanups.push(() => writer.end());
    await writer.query("BEGIN");
    await writer.query(`SELECT 1 FROM rally_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
    await writer.query(`UPDATE rally_turns SET cancel_requested = true WHERE session_id = $1 AND id = $2`, [sessionId, turnId]);
    await writer.query(
      `INSERT INTO rally_events (session_id, sequence, id, type, turn_id, payload, created_at) VALUES ($1, $2, 'evt_steer', 'session.item.done', NULL, $3::jsonb, 0)`,
      [sessionId, read + 1, JSON.stringify({ item: { type: "message", role: "user", content: "Make it two.", delivery: "steer" } })],
    );
    await writer.query(`UPDATE rally_sessions SET last_sequence = $2 WHERE id = $1`, [sessionId, read + 1]);

    const renewed = store.renewTurn(accountId, sessionId, lease, read);
    await untilBlockedBy(writer);
    await writer.query("COMMIT");

    const renewal = await renewed;
    expect(renewal.held).toBe(true);
    expect(renewal.cancelRequested).toBe(true);
    expect(renewal.events.map((event) => event.id)).toEqual(["evt_steer"]);
  });
});

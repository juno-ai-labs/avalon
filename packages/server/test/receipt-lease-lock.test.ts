import pg from "pg";
import { afterEach, describe, expect, inject, it } from "vitest";
import { mintId } from "../src/ids";
import { testStore } from "./helpers/rally";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Waits until a statement in this database is blocked on a row lock. */
async function untilBlocked(client: pg.Client): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const { rows } = await client.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows[0]!.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("No statement waited on the session's row lock within 2 seconds.");
}

describe("the Postgres store's receipt lease check", () => {
  it("starts no receipt for a lease that a write holding the session's lock is taking away", async () => {
    const store = testStore();
    const accountId = mintId("acct");
    const sessionId = mintId("sess");
    await store.create({ id: sessionId, accountId, agent: { model: "test/model" }, budgetLimit: null, metadata: {}, participants: [], credentials: [], items: [] });
    const turnId = mintId("turn");
    const appended = await store.append(accountId, sessionId, {
      entries: [{ events: [], turn: { id: turnId, onBehalfOf: null, messageId: null, agent: { model: "test/model" } } }],
      schedule: true,
    });
    const lease = appended.granted!;
    expect(lease.turnId).toBe(turnId);

    // A second connection does what an interrupt repair does: lock the
    // session's row and take the lease away, then commit while the receipt waits.
    const repair = new pg.Client({ connectionString: inject("databaseUrl") });
    await repair.connect();
    cleanups.push(() => repair.end());
    await repair.query("BEGIN");
    await repair.query(`SELECT 1 FROM rally_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
    await repair.query(`UPDATE rally_sessions SET holder_turn_id = NULL, lease_token = NULL, lease_expires_at = NULL WHERE id = $1`, [sessionId]);

    const started = store.startReceipt(accountId, sessionId, lease, { turnId, key: "k1", kind: "mcp", callId: "call_1", name: "docs__search" });
    await untilBlocked(repair);
    await repair.query("COMMIT");

    expect(await started).toBe(false);
    const { rows } = await repair.query<{ count: number }>(`SELECT count(*)::int AS count FROM rally_tool_receipts WHERE session_id = $1`, [sessionId]);
    expect(rows[0]!.count).toBe(0);
  });
});

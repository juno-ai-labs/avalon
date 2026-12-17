import type pg from "pg";

/**
 * Waits until a statement is blocked on a lock the `holder` connection holds,
 * so a test knows the store's call is waiting on that connection's write and
 * not on any other lock in the database.
 */
export async function untilBlockedBy(holder: pg.Client): Promise<void> {
  const [{ pid }] = (await holder.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows as [{ pid: number }];
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const { rows } = await holder.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE pg_blocking_pids(pid) @> ARRAY[$1::int]`,
      [pid],
    );
    if (rows[0]!.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("No statement waited on the holding connection's lock within 2 seconds.");
}

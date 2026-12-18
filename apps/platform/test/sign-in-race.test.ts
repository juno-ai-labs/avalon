import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestPlatform } from "./helpers";
import { PASSWORD, openDatabase, startPlatform } from "./helpers";

let platform: TestPlatform;
let db: pg.Client;

beforeAll(async () => {
  platform = await startPlatform();
  db = await openDatabase();
});

afterAll(async () => {
  await db.end();
  await platform.close();
});

async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("signing in", () => {
  it("issues no sign-in when the password changed after it was checked", async () => {
    const email = `race-${randomUUID()}@example.test`;
    expect((await platform.call("/console/api/signup", { body: { email, password: PASSWORD } })).status).toBe(201);

    // Hold the sign-in table so the login waits after checking the password,
    // change the password the way a reset does, then let the login go on.
    const locker = await openDatabase();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE rally_console_tokens IN SHARE MODE");
      const login = platform.call("/console/api/login", { body: { email, password: PASSWORD } });
      await waitFor(async () => {
        const result = await db.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%rally_console_tokens%'`,
        );
        return result.rows[0]!.waiting >= 1;
      }, "the login waits to write its sign-in");
      await locker.query(`UPDATE rally_accounts SET password_hash = 'reset' WHERE email = $1`, [email]);
      await locker.query("COMMIT");
      expect((await login).status).toBe(401);
    } finally {
      await locker.end();
    }
  });
});

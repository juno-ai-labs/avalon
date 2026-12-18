import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMAIL_GAP_MS } from "../src/limits";
import type { TestPlatform } from "./helpers";
import { PASSWORD, openDatabase, startPlatform } from "./helpers";

let platform: TestPlatform;
let db: pg.Client;
let clock = Date.now();

beforeAll(async () => {
  platform = await startPlatform({ now: () => clock });
  db = await openDatabase();
});

afterAll(async () => {
  await db.end();
  await platform.close();
});

async function newAccount(name: string): Promise<{ email: string; token: string }> {
  const email = `${name}-${randomUUID()}@example.test`;
  const created = await platform.call("/console/api/signup", { body: { email, password: PASSWORD } });
  expect(created.status).toBe(201);
  await platform.email.next(email, 0);
  return { email, token: created.body.token };
}

/** How many messages went to `to`. A send starts before its answer goes out, so it is counted by then. */
const mailedTo = (to: string) => platform.email.sent.filter((message) => message.to === to).length;

async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("the gap between mailed links", () => {
  it("mails a new confirm link only once the gap since the last one has passed", async () => {
    const start = clock;
    try {
      const { email, token } = await newAccount("confirm-gap");
      clock = start + EMAIL_GAP_MS - 1;
      const early = await platform.call("/console/api/verify-email/send", { method: "POST", token });
      expect([early.status, early.body.error.code, mailedTo(email)]).toEqual([429, "email_sent_recently", 1]);

      clock = start + EMAIL_GAP_MS;
      expect((await platform.call("/console/api/verify-email/send", { method: "POST", token })).status).toBe(200);
      expect(mailedTo(email)).toBe(2);
    } finally {
      clock = start;
    }
  });

  it("answers every reset request alike, and mails a reset link only once the gap has passed", async () => {
    const start = clock;
    try {
      // The confirm email sent at sign-up keeps its own clock, so a reset goes out at once.
      const { email } = await newAccount("reset-gap");
      for (const at of [start, start + EMAIL_GAP_MS - 1, start + EMAIL_GAP_MS]) {
        clock = at;
        expect(await platform.call("/console/api/forgot-password", { body: { email } })).toEqual({ status: 200, body: { ok: true } });
      }
      expect(mailedTo(email)).toBe(3);
    } finally {
      clock = start;
    }
  });

  it("mails one reset link for requests sent at once", async () => {
    const { email } = await newAccount("reset-race");
    // Hold the link table so every request reads before any writes, then let them all go on.
    const locker = await openDatabase();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE rally_email_links IN SHARE MODE");
      const requests = [1, 2, 3].map(() => platform.call("/console/api/forgot-password", { body: { email } }));
      await waitFor(async () => {
        const result = await db.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%rally_email_links%'`,
        );
        return result.rows[0]!.waiting >= 3;
      }, "all three requests wait");
      await locker.query("COMMIT");
      for (const answered of await Promise.all(requests)) expect(answered.status).toBe(200);
      expect(mailedTo(email)).toBe(2);
    } finally {
      await locker.end();
    }
  });
});

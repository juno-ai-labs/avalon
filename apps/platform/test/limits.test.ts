import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOLD_ABANDONED_MS, REQUESTS_IN_FLIGHT, SIGNUPS_PER_ADDRESS, SIGNUP_WINDOW_MS } from "../src/limits";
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

/** A sign-up from `address`, as Cloudflare reports the caller's address. */
async function signUpFrom(address: string): Promise<{ status: number; code: string | undefined }> {
  const response = await fetch(`${platform.base}/console/api/signup`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": address },
    body: JSON.stringify({ email: `window-${randomUUID()}@example.test`, password: PASSWORD }),
  });
  const body = (await response.json()) as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

async function heldBy(accountId: string): Promise<number> {
  const result = await db.query<{ held: number }>(`SELECT count(*)::int AS held FROM rally_balances b, jsonb_object_keys(b.holds) WHERE account_id = $1`, [accountId]);
  return result.rows[0]!.held;
}

/** Holds `accountId`'s balance row locked while `send` runs, until `waiting` statements wait on it, then lets go. */
async function behindLock<T>(accountId: string, waiting: number, send: () => Promise<T>[]): Promise<T[]> {
  const locker = await openDatabase();
  try {
    await locker.query("BEGIN");
    await locker.query(`SELECT 1 FROM rally_balances WHERE account_id = $1 FOR UPDATE`, [accountId]);
    const sent = send();
    await waitFor(async () => {
      const result = await db.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%rally_balances%'`,
      );
      return result.rows[0]!.waiting >= waiting;
    }, `${waiting} statements wait on the balance row`);
    await locker.query("COMMIT");
    return await Promise.all(sent);
  } finally {
    await locker.end();
  }
}

async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("the platform's limits", () => {
  it("takes at most 5 sign-ups from one address an hour, sent at once included", async () => {
    const address = `198.51.100.${Math.floor(Math.random() * 250)}`;
    const results = await Promise.all(Array.from({ length: SIGNUPS_PER_ADDRESS + 3 }, () => signUpFrom(address)));
    expect(results.filter((result) => result.status === 201)).toHaveLength(SIGNUPS_PER_ADDRESS);
    expect(results.filter((result) => result.status !== 201)).toEqual(Array(3).fill({ status: 429, code: "too_many_signups" }));

    expect((await signUpFrom(`203.0.113.${Math.floor(Math.random() * 250)}`)).status).toBe(201);
    const start = clock;
    try {
      clock = start + SIGNUP_WINDOW_MS - 1;
      expect((await signUpFrom(address)).status).toBe(429);
      clock = start + SIGNUP_WINDOW_MS;
      expect((await signUpFrom(address)).status).toBe(201);
    } finally {
      clock = start;
    }
  });

  it("holds at most 20 API requests in flight per account, sent at once included, and gives each back when it ends", async () => {
    const lee = await platform.signUp("in-flight");
    await platform.credit(lee.token, 10_000);
    const accountId = await platform.accountIdOf(lee.token);

    let open!: () => void;
    const latch = new Promise<void>((resolve) => (open = resolve));
    for (let index = 0; index < REQUESTS_IN_FLIGHT; index += 1) platform.upstream.queue({ text: "Hello.", cost: 0.01, hold: latch });
    const before = platform.upstream.responses.length;
    const pending = Array.from({ length: REQUESTS_IN_FLIGHT + 5 }, () => platform.respond(lee.key));

    await waitFor(async () => platform.upstream.responses.length - before === REQUESTS_IN_FLIGHT, "20 requests reached the model");
    const settled = await Promise.race([
      Promise.all(pending.map(async (response) => (await response).status)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
    ]);
    // The 20 held calls have not answered; the 5 beyond them already have.
    expect(settled).toBeNull();
    expect(await heldBy(accountId)).toBe(REQUESTS_IN_FLIGHT);

    open();
    const statuses = await Promise.all(pending.map(async (response) => (await response).status));
    expect(statuses.filter((status) => status === 200)).toHaveLength(REQUESTS_IN_FLIGHT);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    expect(platform.upstream.responses.length - before).toBe(REQUESTS_IN_FLIGHT);

    await waitFor(async () => (await heldBy(accountId)) === 0, "every hold was given back");
    expect((await platform.respond(lee.key, 0.01)).status).toBe(200);
  });

  it("lets requests that wait on one another take only the holds left", async () => {
    const ray = await platform.signUp("in-flight-race");
    await platform.credit(ray.token, 10_000);
    const accountId = await platform.accountIdOf(ray.token);
    const taken = Object.fromEntries(Array.from({ length: REQUESTS_IN_FLIGHT - 2 }, (_, index) => [`hold_${index}`, clock]));
    await db.query(`UPDATE rally_balances SET holds = $2::jsonb WHERE account_id = $1`, [accountId, JSON.stringify(taken)]);
    try {
      const responses = await behindLock(accountId, 5, () => Array.from({ length: 5 }, () => platform.respond(ray.key)));
      expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 429, 429, 429]);
    } finally {
      await db.query(`UPDATE rally_balances SET holds = '{}'::jsonb WHERE account_id = $1`, [accountId]);
    }
  });

  it("counts a hold as abandoned 30 seconds after it was taken", async () => {
    const ivy = await platform.signUp("abandoned");
    await platform.credit(ivy.token, 1_000);
    const accountId = await platform.accountIdOf(ivy.token);
    const stamped = (at: number) => JSON.stringify(Object.fromEntries(Array.from({ length: REQUESTS_IN_FLIGHT }, (_, index) => [`hold_${index}`, at])));
    try {
      await db.query(`UPDATE rally_balances SET holds = $2::jsonb WHERE account_id = $1`, [accountId, stamped(clock - HOLD_ABANDONED_MS + 1)]);
      expect((await platform.respond(ivy.key)).status).toBe(429);
      await db.query(`UPDATE rally_balances SET holds = $2::jsonb WHERE account_id = $1`, [accountId, stamped(clock - HOLD_ABANDONED_MS)]);
      expect((await platform.respond(ivy.key, 0.01)).status).toBe(200);
      // Taking a hold drops the abandoned ones.
      await waitFor(async () => (await heldBy(accountId)) === 0, "the request's own hold was given back");
    } finally {
      await db.query(`UPDATE rally_balances SET holds = '{}'::jsonb WHERE account_id = $1`, [accountId]);
    }
  });

  it("names the in-flight refusal", async () => {
    const kim = await platform.signUp("in-flight-refusal");
    await platform.credit(kim.token, 1_000);
    const accountId = await platform.accountIdOf(kim.token);
    const holds = Object.fromEntries(Array.from({ length: REQUESTS_IN_FLIGHT }, (_, index) => [`hold_${index}`, clock]));
    await db.query(`UPDATE rally_balances SET holds = $2::jsonb WHERE account_id = $1`, [accountId, JSON.stringify(holds)]);
    try {
      const refused = await platform.respond(kim.key);
      expect(refused.status).toBe(429);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("too_many_requests_in_flight");
    } finally {
      await db.query(`UPDATE rally_balances SET holds = '{}'::jsonb WHERE account_id = $1`, [accountId]);
    }
  });
});

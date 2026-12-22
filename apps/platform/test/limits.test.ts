import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOLD_ABANDONED_MS, REQUESTS_IN_FLIGHT, SIGNUPS_PER_ADDRESS, SIGNUP_WINDOW_MS, SIGN_IN_EMAILS_PER_REQUESTER, SIGN_IN_EMAIL_WINDOW_MS } from "../src/limits";
import type { TestPlatform } from "./helpers";
import { openDatabase, startPlatform } from "./helpers";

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

/** Asks for a sign-in from `address`, as Cloudflare reports the caller's address; by default for an email with no account. */
async function askFrom(address: string, email = `window-${randomUUID()}@example.test`): Promise<{ status: number; code: string | undefined }> {
  const { status, body } = await platform.call("/console/api/sign-in", { body: { email }, address });
  return { status, code: body.error?.code };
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
    const results = await Promise.all(Array.from({ length: SIGNUPS_PER_ADDRESS + 3 }, () => askFrom(address)));
    expect(results.filter((result) => result.status === 201)).toHaveLength(SIGNUPS_PER_ADDRESS);
    expect(results.filter((result) => result.status !== 201)).toEqual(Array(3).fill({ status: 429, code: "too_many_signups" }));

    expect((await askFrom(`203.0.113.${Math.floor(Math.random() * 250)}`)).status).toBe(201);
    const start = clock;
    try {
      clock = start + SIGNUP_WINDOW_MS - 1;
      expect((await askFrom(address)).status).toBe(429);
      clock = start + SIGNUP_WINDOW_MS;
      expect((await askFrom(address)).status).toBe(201);
    } finally {
      clock = start;
    }
  });

  it("counts an IPv6 caller by its /64, however the address is written", async () => {
    const [a, b] = [randomUUID().slice(0, 4), randomUUID().slice(0, 4)];
    const sameNetwork = [`2001:db8:${a}:${b}::1`, `2001:0DB8:${a}:${b}:0:0:0:2`, `2001:db8:${a}:${b}:ffff::`, `2001:db8:${a}:${b}:1:2:3:4`, `2001:db8:${a}:${b}::5`];
    for (const address of sameNetwork) expect((await askFrom(address)).status).toBe(201);
    expect((await askFrom(`2001:db8:${a}:${b}::6`)).code).toBe("too_many_signups");
    expect((await askFrom(`2001:db9:${a}:${b}::1`)).status).toBe(201);
  });

  it("deletes a window once nothing in it counts", async () => {
    const count = async () => (await db.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM rally_signup_windows WHERE stamps[cardinality(stamps)] <= $1`, [clock - SIGNUP_WINDOW_MS])).rows[0]!.rows;
    const start = clock;
    try {
      await askFrom(`old-${randomUUID()}`);
      clock = start + SIGNUP_WINDOW_MS;
      expect(await count()).toBeGreaterThan(0);
      await askFrom(`new-${randomUUID()}`);
      expect(await count()).toBe(0);
    } finally {
      clock = start;
    }
  });

  it("signs in an account from an address whose sign-ups are used up", async () => {
    const email = `known-${randomUUID()}@example.test`;
    await platform.signIn(email);
    const address = `known-${randomUUID()}`;
    for (let index = 0; index < SIGNUPS_PER_ADDRESS; index += 1) expect((await askFrom(address)).status).toBe(201);
    // A refused sign-up mails nothing, so it does not count as mail once the sign-ups are free again.
    const refused = `refused-${randomUUID()}@example.test`;
    const start = clock;
    try {
      clock = start + SIGNUP_WINDOW_MS - 1;
      for (let index = 0; index < SIGN_IN_EMAILS_PER_REQUESTER; index += 1) expect((await askFrom(address, refused)).code).toBe("too_many_signups");
      clock = start + SIGNUP_WINDOW_MS;
      expect((await askFrom(address, refused)).status).toBe(201);
    } finally {
      clock = start;
    }
    for (let index = 1; index < SIGNUPS_PER_ADDRESS; index += 1) await askFrom(address);
    expect((await askFrom(address, email)).status).toBe(201);
  });

  it("mails one address at most 5 sign-in links an hour from one requester, sent at once included, and still mails it for another", async () => {
    const email = `flood-${randomUUID()}@example.test`;
    await platform.signIn(email);
    const before = platform.email.sent.filter((message) => message.to === email).length;
    const [stranger, owner] = [`stranger-${randomUUID()}`, `owner-${randomUUID()}`];
    const results = await Promise.all(Array.from({ length: SIGN_IN_EMAILS_PER_REQUESTER + 3 }, () => askFrom(stranger, email)));
    expect(results.filter((result) => result.status === 201)).toHaveLength(SIGN_IN_EMAILS_PER_REQUESTER);
    expect(results.filter((result) => result.status !== 201)).toEqual(Array(3).fill({ status: 429, code: "too_many_sign_in_emails" }));
    expect(platform.email.sent.filter((message) => message.to === email).length - before).toBe(SIGN_IN_EMAILS_PER_REQUESTER);

    expect((await askFrom(owner, email)).status).toBe(201);
    const start = clock;
    try {
      clock = start + SIGN_IN_EMAIL_WINDOW_MS - 1;
      expect((await askFrom(stranger, email)).status).toBe(429);
      clock = start + SIGN_IN_EMAIL_WINDOW_MS;
      expect((await askFrom(stranger, email)).status).toBe(201);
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

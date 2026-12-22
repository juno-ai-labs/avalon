import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CODE_GUESSES, CONSOLE_SIGN_IN_MS, EMAIL_LINK_MS } from "../src/limits";
import { codeFor, sha256Hex } from "../src/secrets";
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

const call: TestPlatform["call"] = (path, init) => platform.call(path, init);
const newEmail = (name: string) => `${name}-${randomUUID()}@example.test`;
const open = (link: string, request?: string) => call("/console/api/sign-in/open", { body: { token: link, request } });
const enter = (request: string, code: string) => call("/console/api/sign-in/code", { body: { request, code } });
const refusal = (answer: Awaited<ReturnType<typeof call>>) => [answer.status, answer.body.error?.code];
/** A code that is not `code`. */
const wrong = (code: string) => (code === "000000" ? "000001" : "000000");

async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("signing in by a mailed link", () => {
  it("makes an account the first time and signs in to it after, once per link, in the browser that asked", async () => {
    const email = newEmail("same");
    const first = await platform.ask(email);
    const opened = await open(first.link, first.request);
    expect([opened.status, opened.body.created]).toEqual([200, true]);
    const account = await call("/console/api/account", { token: opened.body.token });
    expect([account.body.email, account.body.balance_usd]).toEqual([email, 0]);
    const key = await call("/console/api/keys", { token: opened.body.token, body: { name: "backend" } });
    expect(refusal(await open(first.link, first.request))).toEqual([400, "link_invalid"]);

    const again = await platform.ask(email.toUpperCase());
    const reopened = await open(again.link, again.request);
    expect(reopened.body.created).toBe(false);
    expect((await call("/console/api/account", { token: reopened.body.token })).body.keys.map((one) => one.id)).toEqual([key.body.id]);

    await call("/console/api/logout", { method: "POST", token: reopened.body.token });
    expect((await call("/console/api/account", { token: reopened.body.token })).status).toBe(401);
  });

  it("shows a code in another browser, signs nobody in there, and takes the code in the browser that asked", async () => {
    const { request, link } = await platform.ask(newEmail("other"));
    const elsewhere = await open(link);
    expect(elsewhere).toEqual({ status: 200, body: { code: expect.stringMatching(/^\d{6}$/u) } });
    // Another browser with a sign-in of its own under way is still another browser.
    const stranger = await platform.ask(newEmail("stranger"));
    expect((await open(link, stranger.request)).body).toEqual(elsewhere.body);
    expect(refusal(await enter(stranger.request, elsewhere.body.code))).toEqual([400, "code_wrong"]);

    const entered = await enter(request, elsewhere.body.code);
    expect([entered.status, entered.body.created]).toEqual([200, true]);
    expect((await call("/console/api/account", { token: entered.body.token })).status).toBe(200);
    expect(refusal(await enter(request, elsewhere.body.code))).toEqual([400, "sign_in_ended"]);
    expect(refusal(await open(link))).toEqual([400, "link_invalid"]);
  });

  it("takes the code of either link when the browser asked twice", async () => {
    const email = newEmail("twice");
    const older = await platform.ask(email);
    const newer = await platform.ask(email, older.request);
    const { code } = (await open(older.link)).body;
    expect((await enter(newer.request, code)).status).toBe(200);
  });

  it("ends a sign-in after 5 wrong codes, tried at once included", async () => {
    const { request, link } = await platform.ask(newEmail("guess"));
    const { code } = (await open(link)).body;
    for (let guess = 1; guess < CODE_GUESSES; guess += 1) expect(refusal(await enter(request, wrong(code)))).toEqual([400, "code_wrong"]);
    expect(refusal(await enter(request, wrong(code)))).toEqual([400, "sign_in_ended"]);
    expect(refusal(await enter(request, code))).toEqual([400, "sign_in_ended"]);
    expect(refusal(await open(link, request))).toEqual([400, "link_invalid"]);

    // Hold the row until every guess waits on it, then let them all go on.
    const raced = await platform.ask(newEmail("guess-race"));
    const shown = (await open(raced.link)).body.code;
    const locker = await openDatabase();
    try {
      await locker.query("BEGIN");
      await locker.query(`SELECT 1 FROM rally_sign_ins WHERE request_hash = $1 FOR UPDATE`, [await sha256Hex(raced.request)]);
      const guesses = Array.from({ length: CODE_GUESSES + 3 }, () => enter(raced.request, wrong(shown)));
      await waitFor(async () => {
        const result = await db.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%code_guesses + 1%'`,
        );
        return result.rows[0]!.waiting >= CODE_GUESSES + 3;
      }, "every guess waits on the row");
      await locker.query("COMMIT");
      const answers = (await Promise.all(guesses)).map((answer) => answer.body.error.code);
      expect(answers.filter((answered) => answered === "code_wrong")).toHaveLength(CODE_GUESSES - 1);
      // The ones past the fifth were refused without being tried.
      const row = await db.query<{ code_guesses: number }>(`SELECT code_guesses FROM rally_sign_ins WHERE request_hash = $1`, [await sha256Hex(raced.request)]);
      expect(row.rows[0]!.code_guesses).toBe(CODE_GUESSES);
    } finally {
      await locker.end();
    }
  });

  it("takes no code before the link has been opened", async () => {
    const { request, link } = await platform.ask(newEmail("unopened"));
    expect(refusal(await enter(request, await codeFor(link)))).toEqual([400, "code_wrong"]);
  });

  it("stops a link and its code working an hour after they were asked for, and then deletes the sign-in", async () => {
    const start = clock;
    try {
      const fresh = await platform.ask(newEmail("fresh"));
      const stale = await platform.ask(newEmail("stale"));
      const { code } = (await open(stale.link)).body;
      clock = start + EMAIL_LINK_MS - 1;
      expect((await open(fresh.link, fresh.request)).status).toBe(200);
      clock = start + EMAIL_LINK_MS;
      expect(refusal(await open(stale.link, stale.request))).toEqual([400, "link_invalid"]);
      expect(refusal(await enter(stale.request, code))).toEqual([400, "sign_in_ended"]);
      await platform.ask(newEmail("later"));
      expect((await db.query(`SELECT 1 FROM rally_sign_ins WHERE request_hash = $1`, [await sha256Hex(stale.request)])).rowCount).toBe(0);
    } finally {
      clock = start;
    }
  });

  it("ends a console sign-in 30 days after it began", async () => {
    const token = await platform.signIn(newEmail("expiry"));
    const start = clock;
    try {
      clock = start + CONSOLE_SIGN_IN_MS - 1;
      expect((await call("/console/api/account", { token })).status).toBe(200);
      expect((await call("/console/api/keys", { token, body: { name: "late" } })).status).toBe(201);
      clock = start + CONSOLE_SIGN_IN_MS;
      expect((await call("/console/api/account", { token })).status).toBe(401);
      expect((await call("/console/api/keys", { token, body: { name: "too late" } })).status).toBe(401);
    } finally {
      clock = start;
    }
  });

  it("ends every console sign-in of the account, and no other's, when its owner asks", async () => {
    const email = newEmail("everywhere");
    const [here, elsewhere, other] = [await platform.signIn(email), await platform.signIn(email), await platform.signIn(newEmail("other-account"))];
    expect((await call("/console/api/logout/everywhere", { method: "POST", token: here })).status).toBe(200);
    for (const [token, status] of [[here, 401], [elsewhere, 401], [other, 200]] as const) expect((await call("/console/api/account", { token })).status).toBe(status);
  });

  it("makes one account when an email's first two sign-ins finish at once", async () => {
    const email = newEmail("first-race");
    const [one, two] = [await platform.ask(email), await platform.ask(email)];
    // Hold the account table so both read that there is no account before either writes one.
    const locker = await openDatabase();
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE rally_accounts IN SHARE MODE");
      const finishing = [open(one.link, one.request), open(two.link, two.request)];
      await waitFor(async () => {
        const result = await db.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%INSERT INTO rally_accounts%'`,
        );
        return result.rows[0]!.waiting >= 2;
      }, "both sign-ins wait to write the account");
      await locker.query("COMMIT");
      const answers = await Promise.all(finishing);
      expect(answers.map((answer) => [answer.status, answer.body.created]).sort()).toEqual([[200, false], [200, true]]);
      for (const answer of answers) expect((await call("/console/api/account", { token: answer.body.token })).body.email).toBe(email);
    } finally {
      await locker.end();
    }
  });

  it("answers alike for an email with an account and one without", async () => {
    const known = newEmail("known");
    await platform.signIn(known);
    for (const email of [known, newEmail("unknown")]) {
      expect(await call("/console/api/sign-in", { body: { email } })).toEqual({
        status: 201,
        body: { request: expect.stringMatching(/^rq_[\w-]{43}$/u), expires_at: clock + EMAIL_LINK_MS },
      });
    }
  });

  it("says so when email is not configured", async () => {
    const silent = await startPlatform({ email: () => null });
    try {
      expect(refusal(await silent.call("/console/api/sign-in", { body: { email: newEmail("silent") } }))).toEqual([503, "email_not_configured"]);
    } finally {
      await silent.close();
    }
  });

  it("works a code out from its link", async () => {
    expect([await codeFor("rl_one"), await codeFor("rl_two")]).toEqual(["844819", "070829"]);
  });

  it("names the field when a code is not six digits", async () => {
    const answer = await enter(`rq_${"a".repeat(43)}`, "12345");
    expect([answer.status, answer.body.error.param]).toEqual([400, "code"]);
  });
});

describe("an account from when a password was enough", () => {
  /** An account as the platform before mailed sign-in left it, signed in and holding a key. */
  async function oldAccount(confirmed: boolean) {
    const email = newEmail("old");
    const { token, key } = await platform.signUp("old");
    await db.query(
      `UPDATE rally_accounts SET email = $1, password_hash = 'pbkdf2', email_verified_at = $2
       WHERE id = (SELECT account_id FROM rally_console_tokens WHERE token_hash = $3)`,
      [email, confirmed ? clock : null, await sha256Hex(token)],
    );
    return { email, token, key };
  }

  it("keeps its sign-ins and keys when its email was confirmed", async () => {
    const old = await oldAccount(true);
    const token = await platform.signIn(old.email);
    for (const live of [old.token, token]) expect((await call("/console/api/account", { token: live })).status).toBe(200);
    expect((await platform.respond(old.key)).status).toBe(402);
  });

  it("is signed out until its owner opens a link, which then ends its old sign-ins and keys, when its email was not", async () => {
    const old = await oldAccount(false);
    expect((await call("/console/api/account", { token: old.token })).status).toBe(401);
    expect((await call("/console/api/checkout", { token: old.token, body: { amount_cents: 1_000 } })).status).toBe(401);

    const token = await platform.signIn(old.email);
    const account = await call("/console/api/account", { token });
    expect([account.status, account.body.keys[0]?.revoked_at]).toEqual([200, expect.any(Number)]);
    expect((await call("/console/api/account", { token: old.token })).status).toBe(401);
    expect((await platform.respond(old.key)).status).toBe(401);
  });

  it("gives no token to a password sign-in that the Worker before was still running when its owner opened a link", async () => {
    const old = await oldAccount(false);
    await platform.signIn(old.email);
    // That Worker's code is gone, so this is its last statement, sent after it had checked the password.
    const late = await db.query(
      `INSERT INTO rally_console_tokens (token_hash, account_id, created_at)
       SELECT $1, id, $3 FROM rally_accounts WHERE email = $2 AND password_hash = $4 RETURNING account_id`,
      [`late-${randomUUID()}`, old.email, clock, "pbkdf2"],
    );
    expect(late.rowCount).toBe(0);
  });
});

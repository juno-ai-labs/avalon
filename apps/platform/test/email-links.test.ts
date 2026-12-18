import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONSOLE_SIGN_IN_MS, EMAIL_GAP_MS, EMAIL_LINK_MS } from "../src/limits";
import type { TestPlatform } from "./helpers";
import { PASSWORD, linkToken, startPlatform } from "./helpers";

let platform: TestPlatform;
let clock = Date.now();

beforeAll(async () => {
  platform = await startPlatform({ now: () => clock });
});

afterAll(async () => {
  await platform.close();
});

const call: TestPlatform["call"] = (path, init) => platform.call(path, init);

async function newAccount(name: string): Promise<{ email: string; token: string }> {
  const email = `${name}-${randomUUID()}@example.test`;
  const created = await call("/console/api/signup", { body: { email, password: PASSWORD } });
  expect(created.status).toBe(201);
  return { email, token: created.body.token };
}

describe("mailed links", () => {
  it("mails a link at sign-up that confirms the email once, and refuses a purchase until it is opened", async () => {
    const { email, token } = await newAccount("confirm");
    const link = linkToken(await platform.email.next(email, 0));
    expect((await call("/console/api/account", { token })).body.email_verified).toBe(false);

    const refused = await call("/console/api/checkout", { token, body: { amount_cents: 1_000 } });
    expect([refused.status, refused.body.error.code]).toEqual([403, "email_not_verified"]);

    expect((await call("/console/api/verify-email", { body: { token: link } })).status).toBe(200);
    expect((await call("/console/api/account", { token })).body.email_verified).toBe(true);
    const again = await call("/console/api/verify-email", { body: { token: link } });
    expect([again.status, again.body.error.code]).toEqual([400, "link_invalid"]);
    expect((await call("/console/api/checkout", { token, body: { amount_cents: 1_000 } })).status).toBe(200);
  });

  it("mails a new confirm link on request, and says when the email is confirmed already", async () => {
    const { email, token } = await newAccount("resend");
    await platform.email.next(email, 0);
    const start = clock;
    try {
      clock = start + EMAIL_GAP_MS;
      const before = platform.email.sent.length;
      expect((await call("/console/api/verify-email/send", { method: "POST", token })).status).toBe(200);
      await platform.verify(email, before);

      clock = start + 2 * EMAIL_GAP_MS;
      const confirmed = await call("/console/api/verify-email/send", { method: "POST", token });
      expect([confirmed.status, confirmed.body.error.code]).toEqual([409, "email_already_verified"]);
    } finally {
      clock = start;
    }
  });

  it("resets a password from a mailed link once, ending the old password, every sign-in and every other reset link", async () => {
    const { email, token } = await newAccount("reset");
    const elsewhere = (await call("/console/api/login", { body: { email, password: PASSWORD } })).body.token;

    let before = platform.email.sent.length;
    expect((await call("/console/api/forgot-password", { body: { email } })).status).toBe(200);
    const older = linkToken(await platform.email.next(email, before));
    // A second reset email waits out the gap since the first.
    const start = clock;
    clock = start + EMAIL_GAP_MS;
    before = platform.email.sent.length;
    expect((await call("/console/api/forgot-password", { body: { email: email.toUpperCase() } })).status).toBe(200);
    const newer = linkToken(await platform.email.next(email, before));
    clock = start;

    const reset = await call("/console/api/reset-password", { body: { token: newer, password: "a new long password" } });
    expect(reset.status).toBe(200);
    for (const ended of [token, elsewhere]) expect((await call("/console/api/account", { token: ended })).status).toBe(401);
    const account = await call("/console/api/account", { token: reset.body.token });
    // The link reached the inbox, so the email is confirmed too.
    expect([account.status, account.body.email_verified]).toEqual([200, true]);

    expect((await call("/console/api/login", { body: { email, password: PASSWORD } })).status).toBe(401);
    expect((await call("/console/api/login", { body: { email, password: "a new long password" } })).status).toBe(200);
    for (const used of [newer, older]) {
      const refused = await call("/console/api/reset-password", { body: { token: used, password: "a third long password" } });
      expect([refused.status, refused.body.error.code]).toEqual([400, "link_invalid"]);
    }
  });

  it("revokes the keys of an account whose email was unconfirmed when its owner resets the password", async () => {
    // Someone signs up with an address they do not own and makes a key before
    // the owner ever sees the account.
    const { email, token } = await newAccount("taken");
    const made = await call("/console/api/keys", { token, body: { name: "squatter" } });
    expect(made.status).toBe(201);
    expect((await platform.respond(made.body.key)).status).toBe(402);

    const before = platform.email.sent.length;
    await call("/console/api/forgot-password", { body: { email } });
    const link = linkToken(await platform.email.next(email, before));
    const reset = await call("/console/api/reset-password", { body: { token: link, password: "the owner's password" } });
    expect(reset.status).toBe(200);

    expect((await platform.respond(made.body.key)).status).toBe(401);
    const account = await call("/console/api/account", { token: reset.body.token });
    expect(account.body.keys[0]?.revoked_at).toEqual(expect.any(Number));
  });

  it("keeps the keys of an account whose email was confirmed when its password is reset", async () => {
    const owner = await platform.signUp("kept");
    const email = (await call("/console/api/account", { token: owner.token })).body.email;
    const before = platform.email.sent.length;
    await call("/console/api/forgot-password", { body: { email } });
    const link = linkToken(await platform.email.next(email, before));
    expect((await call("/console/api/reset-password", { body: { token: link, password: "a new long password" } })).status).toBe(200);
    expect((await platform.respond(owner.key)).status).toBe(402);
  });

  it("answers a reset request alike for an email with no account, and mails nothing", async () => {
    const before = platform.email.sent.length;
    const nobody = `nobody-${randomUUID()}@example.test`;
    expect(await call("/console/api/forgot-password", { body: { email: nobody } })).toEqual({ status: 200, body: { ok: true } });
    // A send starts before the answer goes out, so one would be here by now.
    expect(platform.email.sent.length).toBe(before);
  });

  it("refuses a password under 12 characters at sign-up and at reset, naming the field", async () => {
    const signup = await call("/console/api/signup", { body: { email: `short-${randomUUID()}@example.test`, password: "elevenchars" } });
    expect([signup.status, signup.body.error.param]).toEqual([400, "password"]);
    const reset = await call("/console/api/reset-password", { body: { token: "rp_any", password: "elevenchars" } });
    expect([reset.status, reset.body.error.param]).toEqual([400, "password"]);
  });

  it("stops a mailed link working an hour after it was sent", async () => {
    const start = clock;
    try {
      const fresh = await newAccount("link-fresh");
      const stale = await newAccount("link-stale");
      const freshLink = linkToken(await platform.email.next(fresh.email, 0));
      const staleLink = linkToken(await platform.email.next(stale.email, 0));
      let before = platform.email.sent.length;
      await call("/console/api/forgot-password", { body: { email: stale.email } });
      const staleReset = linkToken(await platform.email.next(stale.email, before));

      clock = start + EMAIL_LINK_MS - 1;
      expect((await call("/console/api/verify-email", { body: { token: freshLink } })).status).toBe(200);
      clock = start + EMAIL_LINK_MS;
      for (const [route, body] of [
        ["/console/api/verify-email", { token: staleLink }],
        ["/console/api/reset-password", { token: staleReset, password: "a new long password" }],
      ] as const) {
        const refused = await call(route, { body });
        expect([refused.status, refused.body.error.code]).toEqual([400, "link_invalid"]);
      }
      // A link sent now works, though the old ones do not.
      before = platform.email.sent.length;
      await call("/console/api/forgot-password", { body: { email: stale.email } });
      const newReset = linkToken(await platform.email.next(stale.email, before));
      expect((await call("/console/api/reset-password", { body: { token: newReset, password: "a new long password" } })).status).toBe(200);
    } finally {
      clock = start;
    }
  });

  it("ends a console sign-in 30 days after it began", async () => {
    const { token } = await newAccount("expiry");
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
});

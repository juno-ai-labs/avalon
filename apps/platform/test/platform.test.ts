import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestPlatform } from "./helpers";
import { PASSWORD, paidCheckout, startPlatform } from "./helpers";
import { signWebhook } from "../src/stripe";

let platform: TestPlatform;
let base = "";

beforeAll(async () => {
  platform = await startPlatform();
  base = platform.base;
});

afterAll(async () => {
  await platform.close();
});

const call: TestPlatform["call"] = (path, init) => platform.call(path, init);
const deliver = (event: unknown) => platform.deliver(event);
const accountIdOf = (token: string) => platform.accountIdOf(token);
const respond = (key: string, cost?: number) => platform.respond(key, cost);

async function signUp(email: string) {
  const created = await call("/console/api/signup", { body: { email, password: PASSWORD } });
  expect(created.status).toBe(201);
  await platform.verify(email);
  const token = created.body.token;
  const key = await call("/console/api/keys", { token, body: { name: "backend" } });
  return { token, key: key.body.key, keyId: key.body.id };
}

describe("the hosted platform", () => {
  it("credits $92.00 for a $100.00 purchase, debits each request at cost, and answers 402 at zero (acceptance 10)", async () => {
    const maya = await signUp("maya@example.test");
    const accountId = await accountIdOf(maya.token);

    const callsBefore = platform.upstream.responses.length;
    const broke = await respond(maya.key);
    expect(broke.status).toBe(402);
    const refusal = ((await broke.json()) as { error: { code: string; message: string } }).error;
    // The message says where to buy, for an agent that holds only the key.
    expect(refusal).toEqual({ ...refusal, code: "insufficient_credits", message: `This account has no credit. Its owner buys credits at ${platform.base}/#/settings/credits.` });
    expect(platform.upstream.responses.length).toBe(callsBefore);

    expect((await deliver(paidCheckout(accountId, "cs_maya_1", 10_000))).body).toEqual({ received: true, credited: true });
    let account = await call("/console/api/account", { token: maya.token });
    expect(account.body.balance_usd).toBe(92);
    expect(account.body.ledger.map((row) => [row.kind, row.amount_usd])).toEqual([
      ["fee", -8],
      ["purchase", 100],
    ]);

    // Stripe retries a delivery it is unsure of; the purchase is credited once.
    expect((await deliver(paidCheckout(accountId, "cs_maya_1", 10_000))).body).toEqual({ received: true, credited: false });

    const paid = await respond(maya.key, 0.25);
    expect(paid.status).toBe(200);
    expect(((await paid.json()) as { usage: { cost: number } }).usage.cost).toBe(0.25);
    account = await call("/console/api/account", { token: maya.token });
    expect(account.body.balance_usd).toBe(91.75);
    expect(account.body.ledger[0]).toMatchObject({ kind: "usage", amount_usd: -0.25, detail: { model: "deepseek/deepseek-v4.1-flash-1214" } });

    // A call that spends the rest leaves the balance at zero, and the next request is refused.
    expect((await respond(maya.key, 91.75)).status).toBe(200);
    // The call that finished the answer is debited after the answer is sent.
    await platform.settled();
    expect((await respond(maya.key)).status).toBe(402);
  });

  it("starts a Checkout session for the amount asked, in dollars, for the signed-in account", async () => {
    const theo = await signUp("theo@example.test");
    const result = await call("/console/api/checkout", { token: theo.token, body: { amount_cents: 2_500 } });
    expect(result).toEqual({ status: 200, body: { url: "https://checkout.stripe.test/pay" } });
    const sent = platform.stripe.checkouts.at(-1)!;
    expect(sent.get("line_items[0][price_data][unit_amount]")).toBe("2500");
    expect(sent.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(sent.get("customer_email")).toBe("theo@example.test");
  });

  it("refuses a webhook whose signature does not match", async () => {
    const payload = JSON.stringify(paidCheckout("acct_x", "cs_forged", 10_000));
    const response = await fetch(`${base}/stripe/webhook`, {
      method: "POST",
      headers: { "stripe-signature": await signWebhook("whsec_wrong", payload) },
      body: payload,
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("signature_mismatch");
  });

  it("stops accepting a key once it is revoked", async () => {
    const ada = await signUp("ada@example.test");
    await deliver(paidCheckout(await accountIdOf(ada.token), "cs_ada", 1_000));
    expect((await respond(ada.key, 0.01)).status).toBe(200);
    expect((await call(`/console/api/keys/${ada.keyId}`, { method: "DELETE", token: ada.token })).status).toBe(200);
    expect((await respond(ada.key)).status).toBe(401);
    const account = await call("/console/api/account", { token: ada.token });
    expect(account.body.keys[0]?.revoked_at).toEqual(expect.any(Number));
  });

  it("signs in with the right password only, and refuses a second account on one email", async () => {
    await signUp("lin@example.test");
    expect((await call("/console/api/signup", { body: { email: "LIN@example.test", password: PASSWORD } })).body.error.code).toBe("email_taken");
    expect((await call("/console/api/login", { body: { email: "lin@example.test", password: "wrong" } })).status).toBe(401);
    const signedIn = await call("/console/api/login", { body: { email: "lin@example.test", password: PASSWORD } });
    expect((await call("/console/api/account", { token: signedIn.body.token })).body.email).toBe("lin@example.test");
    await call("/console/api/logout", { method: "POST", token: signedIn.body.token });
    expect((await call("/console/api/account", { token: signedIn.body.token })).status).toBe(401);
  });

  it("says purchases are off when Stripe is not configured, and keys still work", async () => {
    const sam = await signUp("sam@example.test");
    platform.stripeOn = false;
    try {
      const account = await call("/console/api/account", { token: sam.token });
      expect(account.body.purchase).toEqual({ available: false, reason: "stripe_not_configured" });
      expect((await call("/console/api/checkout", { token: sam.token, body: { amount_cents: 1_000 } })).body.error.code).toBe(
        "stripe_not_configured",
      );
      expect((await call("/console/api/keys", { token: sam.token, body: { name: "second" } })).status).toBe(201);
    } finally {
      platform.stripeOn = true;
    }
  });

  it("names the field it rejects", async () => {
    const result = await call("/console/api/signup", { body: { email: "not-an-email", password: "x" } });
    expect(result.status).toBe(400);
    expect(result.body.error.param).toBe("email");
  });
});

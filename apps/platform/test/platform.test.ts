import { createServer } from "node:http";
import type { Server } from "node:http";
import { serveNode } from "@rally/server/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { FakeUpstream } from "../../../packages/server/test/helpers/upstream";
import { createPlatform } from "../src/platform";
import { signWebhook } from "../src/stripe";

const WEBHOOK_SECRET = "whsec_test";

/** A stand-in for Stripe's Checkout API, which cannot run here. It records what it was sent. */
class FakeStripe {
  readonly checkouts: URLSearchParams[] = [];
  private server: Server | null = null;
  url = "";
  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        this.checkouts.push(new URLSearchParams(body));
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: `cs_test_${this.checkouts.length}`, url: "https://checkout.stripe.test/pay" }));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    return this;
  }
  stop(): Promise<void> {
    return new Promise((resolve) => this.server?.close(() => resolve()));
  }
}

/** The fields the console and webhook answer with, typed for reading in assertions. */
interface Body {
  error: { code: string; param: string | null };
  token: string;
  key: string;
  id: string;
  email: string;
  balance_usd: number;
  ledger: { kind: string; amount_usd: number }[];
  keys: { revoked_at: number | null }[];
  purchase: unknown;
  url: string;
}

let upstream: FakeUpstream;
let stripe: FakeStripe;
let server: Server;
let base = "";
let stripeOn = true;

beforeAll(async () => {
  upstream = await new FakeUpstream().start();
  stripe = await new FakeStripe().start();
  const platform = createPlatform({
    databaseUrl: () => inject("databaseUrl"),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    credentialKey: () => undefined,
    stripe: () => (stripeOn ? { secretKey: "sk_test", webhookSecret: WEBHOOK_SECRET, apiBase: stripe.url } : null),
  });
  server = await serveNode((request) => platform.fetch(request, {}), { port: 0, hostname: "127.0.0.1" });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await upstream.stop();
  await stripe.stop();
});

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function deliver(event: unknown) {
  const payload = JSON.stringify(event);
  const response = await fetch(`${base}/stripe/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": await signWebhook(WEBHOOK_SECRET, payload) },
    body: payload,
  });
  return { status: response.status, body: (await response.json()) as Body };
}

function paidCheckout(accountId: string, id: string, cents: number) {
  return {
    id: `evt_${id}`,
    type: "checkout.session.completed",
    data: { object: { id, payment_status: "paid", amount_total: cents, currency: "usd", metadata: { account_id: accountId } } },
  };
}

async function signUp(email: string) {
  const created = await call("/console/api/signup", { body: { email, password: "correct horse" } });
  expect(created.status).toBe(201);
  const token = created.body.token as string;
  const key = await call("/console/api/keys", { token, body: { name: "backend" } });
  return { token, key: key.body.key as string, keyId: key.body.id as string };
}

async function accountIdOf(token: string): Promise<string> {
  // The console never shows the account id; the Checkout request Rally sends to Stripe carries it.
  const before = stripe.checkouts.length;
  await call("/console/api/checkout", { token, body: { amount_cents: 100 } });
  return stripe.checkouts[before]!.get("metadata[account_id]")!;
}

/** A stateless request. `cost` is what the model call costs; leave it out when the request should be refused before one. */
async function respond(key: string, cost?: number) {
  if (cost !== undefined) upstream.queue({ text: "Hello.", cost });
  return fetch(`${base}/v1/responses`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "openai/gpt-4o-mini", input: "Hi" }),
  });
}

describe("the hosted platform", () => {
  it("credits $92.00 for a $100.00 purchase, debits each request at cost, and answers 402 at zero (acceptance 10)", async () => {
    const maya = await signUp("maya@example.test");
    const accountId = await accountIdOf(maya.token);

    const callsBefore = upstream.responses.length;
    const broke = await respond(maya.key);
    expect(broke.status).toBe(402);
    expect(((await broke.json()) as { error: { code: string } }).error.code).toBe("insufficient_credits");
    expect(upstream.responses.length).toBe(callsBefore);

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
    expect(account.body.ledger[0]).toMatchObject({ kind: "usage", amount_usd: -0.25, detail: { model: "openai/gpt-4o-mini" } });

    // A call that spends the rest leaves the balance at zero, and the next request is refused.
    expect((await respond(maya.key, 91.75)).status).toBe(200);
    expect((await respond(maya.key)).status).toBe(402);
  });

  it("starts a Checkout session for the amount asked, in dollars, for the signed-in account", async () => {
    const theo = await signUp("theo@example.test");
    const result = await call("/console/api/checkout", { token: theo.token, body: { amount_cents: 2_500 } });
    expect(result).toEqual({ status: 200, body: { url: "https://checkout.stripe.test/pay" } });
    const sent = stripe.checkouts.at(-1)!;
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
    expect((await call("/console/api/signup", { body: { email: "LIN@example.test", password: "x" } })).body.error.code).toBe("email_taken");
    expect((await call("/console/api/login", { body: { email: "lin@example.test", password: "wrong" } })).status).toBe(401);
    const signedIn = await call("/console/api/login", { body: { email: "lin@example.test", password: "correct horse" } });
    expect((await call("/console/api/account", { token: signedIn.body.token })).body.email).toBe("lin@example.test");
    await call("/console/api/logout", { method: "POST", token: signedIn.body.token });
    expect((await call("/console/api/account", { token: signedIn.body.token })).status).toBe(401);
  });

  it("says purchases are off when Stripe is not configured, and keys still work", async () => {
    const sam = await signUp("sam@example.test");
    stripeOn = false;
    try {
      const account = await call("/console/api/account", { token: sam.token });
      expect(account.body.purchase).toEqual({ available: false, reason: "stripe_not_configured" });
      expect((await call("/console/api/checkout", { token: sam.token, body: { amount_cents: 1_000 } })).body.error.code).toBe(
        "stripe_not_configured",
      );
      expect((await call("/console/api/keys", { token: sam.token, body: { name: "second" } })).status).toBe(201);
    } finally {
      stripeOn = true;
    }
  });

  it("names the field it rejects", async () => {
    const result = await call("/console/api/signup", { body: { email: "not-an-email", password: "x" } });
    expect(result.status).toBe(400);
    expect(result.body.error.param).toBe("email");
  });
});

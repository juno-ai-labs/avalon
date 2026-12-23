import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { serveNode } from "@rally/server/node";
import pg from "pg";
import { expect, inject } from "vitest";
import { FakeUpstream } from "../../../packages/server/test/helpers/upstream";
import type { EmailConfig, EmailMessage } from "../src/email";
import { createPlatform } from "../src/platform";
import type { PlatformConfig } from "../src/platform";
import { signWebhook } from "../src/stripe";

export const WEBHOOK_SECRET = "whsec_test";

/** A stand-in for Stripe's Checkout API, which cannot run here. It records what it was sent. */
export class FakeStripe {
  readonly checkouts: URLSearchParams[] = [];
  /** Answers the next Checkout request with this status and body instead of a session, once. */
  refuseNext: { status: number; body: unknown } | null = null;
  private server: Server | null = null;
  url = "";
  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        this.checkouts.push(new URLSearchParams(body));
        const refusal = this.refuseNext;
        this.refuseNext = null;
        if (refusal) {
          response.writeHead(refusal.status, { "content-type": "application/json" });
          response.end(JSON.stringify(refusal.body));
          return;
        }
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

/** A stand-in for Cloudflare Email Service, which cannot run here. It keeps what it was asked to send. */
export class FakeEmail implements EmailConfig {
  readonly consoleUrl = "https://console.rally.test";
  readonly sent: EmailMessage[] = [];
  private waiting: (() => void)[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    for (const wake of this.waiting.splice(0)) wake();
  }
  /** The next message to `to` from now on, as the mailbox would get it. */
  async next(to: string, after = this.sent.length): Promise<EmailMessage> {
    for (;;) {
      const found = this.sent.slice(after).find((message) => message.to === to);
      if (found) return found;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }
}

/** The link token in a mailed message, as the console reads it from the address bar. The link must start with the configured console address, never the request's. */
export function linkToken(message: EmailMessage): string {
  const match = /^https:\/\/console\.rally\.test\/#\/sign-in\?token=(\S+)$/mu.exec(message.text);
  if (!match) throw new Error("The message has no link.");
  return decodeURIComponent(match[1]!);
}

/** The fields the console, the webhook and the API answer with, typed for reading in assertions. */
export interface Body {
  error: { code: string; message: string; param: string | null };
  token: string;
  key: string;
  id: string;
  email: string;
  balance_usd: number;
  ledger: { kind: string; amount_usd: number; reference: string; detail: Record<string, unknown> }[];
  calls: { amount_usd: number; created_at: number; detail: Record<string, unknown> }[];
  page: number;
  page_size: number;
  count: number;
  total_usd: number;
  models: string[];
  keys: { id: string; revoked_at: number | null }[];
  purchase: unknown;
  request: string;
  code: string;
  created: boolean;
  url: string;
  ok: boolean;
  received: boolean;
  credited: boolean;
  debited: boolean;
}

export interface Account {
  token: string;
  key: string;
  keyId: string;
}

export interface TestPlatform {
  base: string;
  upstream: FakeUpstream;
  stripe: FakeStripe;
  email: FakeEmail;
  /** When false, the platform runs as a deployment with no Stripe configured. */
  stripeOn: boolean;
  /** A console or webhook request with an optional console token, from the client address Cloudflare would report. */
  call(path: string, init?: { method?: string; token?: string; body?: unknown; address?: string }): Promise<{ status: number; body: Body }>;
  /** An API request with a platform API key. */
  api<T = Body>(key: string, path: string, init?: { method?: string; body?: unknown }): Promise<{ status: number; body: T }>;
  /** Posts a webhook signed with the endpoint secret, at `timestamp` (seconds) when given. */
  deliver(event: unknown, timestamp?: number): Promise<{ status: number; body: Body }>;
  /** A new account with one API key, under an email no other test uses. */
  signUp(name: string): Promise<Account>;
  /** Asks for a sign-in to `email`, from a browser already holding `request` when given, returning the browser's request secret and the mailed link's token. */
  ask(email: string, request?: string): Promise<{ request: string; link: string }>;
  /** Signs in by asking and opening the link in the same browser. Returns the console token. */
  signIn(email: string): Promise<string>;
  accountIdOf(token: string): Promise<string>;
  /** Credits an account through a paid Checkout webhook, as a purchase does. */
  credit(token: string, cents: number): Promise<void>;
  /** A stateless request. `cost` is what the model call costs; leave it out when the request should be refused before one. */
  respond(key: string, cost?: number): Promise<Response>;
  /**
   * Waits for every request's work after its response: a debit made once
   * the answer was sent, an in-flight hold given back, a connection closed.
   * `call` waits for it first, so a console read sees what came before.
   */
  settled(): Promise<void>;
  /** The platform's own fetch handler, to call with a Workers-style `ctx`. */
  handler: { fetch(request: Request, env?: Record<string, unknown>, ctx?: unknown): Promise<Response> };
  close(): Promise<void>;
}

/** The hosted platform on Node over the test database, a fake OpenRouter and a fake Stripe. */
export async function startPlatform(overrides: Partial<PlatformConfig> = {}): Promise<TestPlatform> {
  const upstream = await new FakeUpstream().start();
  const stripe = await new FakeStripe().start();
  const email = new FakeEmail();
  const platform: TestPlatform = {} as TestPlatform;
  const created = createPlatform({
    databaseUrl: () => inject("databaseUrl"),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    credentialKey: () => undefined,
    stripe: () => (platform.stripeOn ? { secretKey: "sk_test", webhookSecret: WEBHOOK_SECRET, apiBase: stripe.url } : null),
    email: () => email,
    ...overrides,
  });
  const after = new Set<Promise<unknown>>();
  const server = await serveNode(
    (request, ctx) =>
      created.fetch(request, {}, {
        waitUntil(work: Promise<unknown>) {
          const tracked: Promise<unknown> = work.catch(() => undefined).finally(() => after.delete(tracked));
          after.add(tracked);
          ctx.waitUntil(work);
        },
      }),
    { port: 0, hostname: "127.0.0.1" },
  );
  const settled = async () => {
    while (after.size > 0) await Promise.all(after);
  };
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

  const call: TestPlatform["call"] = async (path, init = {}) => {
    await settled();
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.address ? { "cf-connecting-ip": init.address } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return { status: response.status, body: (await response.json()) as Body };
  };

  Object.assign(platform, {
    handler: created,
    settled,
    base,
    upstream,
    stripe,
    email,
    stripeOn: true,
    call,
    async api<T>(key: string, path: string, init: { method?: string; body?: unknown } = {}) {
      const response = await fetch(`${base}${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      return { status: response.status, body: (await response.json()) as T };
    },
    async deliver(event: unknown, timestamp?: number) {
      const payload = JSON.stringify(event);
      const response = await fetch(`${base}/stripe/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": await signWebhook(WEBHOOK_SECRET, payload, timestamp) },
        body: payload,
      });
      return { status: response.status, body: (await response.json()) as Body };
    },
    async ask(address: string, request?: string) {
      const before = email.sent.length;
      const asked = await call("/console/api/sign-in", { body: { email: address, request } });
      expect(asked.status).toBe(201);
      return { request: asked.body.request, link: linkToken(await email.next(address.toLowerCase(), before)) };
    },
    async signIn(address: string) {
      const { request, link } = await platform.ask(address);
      const opened = await call("/console/api/sign-in/open", { body: { token: link, request } });
      expect(opened.status).toBe(200);
      return opened.body.token;
    },
    async signUp(name: string) {
      const token = await platform.signIn(`${name}-${randomUUID()}@example.test`);
      const key = await call("/console/api/keys", { token, body: { name: "backend" } });
      return { token, key: key.body.key, keyId: key.body.id };
    },
    async accountIdOf(token: string) {
      // The console never shows the account id; the Checkout request Rally sends to Stripe carries it.
      const before = stripe.checkouts.length;
      await call("/console/api/checkout", { token, body: { amount_cents: 100 } });
      return stripe.checkouts[before]!.get("metadata[account_id]")!;
    },
    async credit(token: string, cents: number) {
      const accountId = await platform.accountIdOf(token);
      const delivered = await platform.deliver(paidCheckout(accountId, `cs_${randomUUID()}`, cents));
      expect(delivered.body).toEqual({ received: true, credited: true });
    },
    async respond(key: string, cost?: number) {
      if (cost !== undefined) upstream.queue({ text: "Hello.", cost });
      return fetch(`${base}/v1/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash-1214", input: "Hi" }),
      });
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await upstream.stop();
      await stripe.stop();
    },
  });
  return platform;
}

/** A paid Checkout session for `cents` of credit, with `taxCents` of tax on top, paid by `paymentIntent`. */
export function paidCheckout(accountId: string, id: string, cents: number, options: { taxCents?: number; paymentIntent?: string } = {}) {
  return {
    id: `evt_${id}`,
    type: "checkout.session.completed",
    data: {
      object: {
        id,
        payment_status: "paid",
        amount_subtotal: cents,
        amount_total: cents + (options.taxCents ?? 0),
        currency: "usd",
        payment_intent: options.paymentIntent ?? `pi_${id}`,
        metadata: { account_id: accountId },
      },
    },
  };
}

/** A client on the test database, for reading the platform's tables back. */
export async function openDatabase(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: inject("databaseUrl") });
  await client.connect();
  return client;
}

/** Waits until `condition` holds, for at most five seconds. */
export async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Runs `hold` in a transaction of its own, then `send`, and lets go once
 * `waiting` statements whose text holds `like` wait on a lock. Each of those
 * took its snapshot before any of them wrote.
 */
export async function behindLock<T>(
  hold: { sql: string; params: unknown[]; end?: "COMMIT" | "ROLLBACK" },
  like: string,
  waiting: number,
  send: () => Promise<T>[],
): Promise<T[]> {
  const [locker, watcher] = [await openDatabase(), await openDatabase()];
  try {
    await locker.query("BEGIN");
    await locker.query(hold.sql, hold.params);
    const sent = send();
    await waitFor(async () => {
      const result = await watcher.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND position($1 in query) > 0`,
        [like],
      );
      return result.rows[0]!.waiting >= waiting;
    }, `${waiting} statements with "${like}" wait on a lock`);
    await locker.query(hold.end ?? "COMMIT");
    return await Promise.all(sent);
  } finally {
    await locker.end();
    await watcher.end();
  }
}

import { describeZodIssues, describeZodPath } from "@rally/contracts/zod-diagnostics";
import { RallyError, bearerToken, createRallyServer, logUnexpectedError } from "@rally/server";
import type { Env, RallyServerConfig, UsageEvent, WorkerLoaderLike } from "@rally/server";
import { postgresFor, postgresRequestScope, postgresStore } from "@rally/server/postgres";
import * as z from "zod";
import { Accounts } from "./accounts";
import { homepage, skillsIndex } from "./discovery";
import { resetMessage, sendLater, verifyMessage } from "./email";
import type { EmailConfig } from "./email";
import { EMAIL_GAP_MS, MIN_PASSWORD_LENGTH } from "./limits";
import { PURCHASE_FEE_PERCENT, microToDollars } from "./money";
import { randomId, sha256Hex } from "./secrets";
import { StripeUnavailable, createCheckout, verifyWebhook } from "./stripe";
import type { StripeConfig } from "./stripe";

export interface PlatformConfig {
  /** The one Postgres database: the session store and the platform's own tables. */
  databaseUrl: (env: Env) => string;
  upstream: RallyServerConfig["upstream"];
  credentialKey: (env: Env) => string | undefined;
  codeLoader?: (env: Env) => WorkerLoaderLike | undefined;
  /** Null when Stripe is not configured: purchases are off and everything else works. */
  stripe: (env: Env) => StripeConfig | null;
  /**
   * Null when email is not configured: sign-up works, but no email can be
   * confirmed and no password reset, so nobody can buy credits.
   */
  email?: (env: Env) => EmailConfig | null;
  /**
   * The caller's address, for the sign-up limit. Defaults to Cloudflare's
   * `CF-Connecting-IP`, which Workers set and a caller cannot. Null skips
   * the limit, as on Node behind no Cloudflare proxy.
   */
  clientAddress?: (request: Request) => string | null;
  /** Serves the console's files for any path that is not an API route. */
  assets?: (request: Request, env: Env) => Promise<Response> | Response;
  /** A clock for the platform's tables. Tests leave it alone. */
  now?: () => number;
}

/** How many ledger rows the console's overview shows. A display choice, not a limit on anything. */
const RECENT_LEDGER_ROWS = 50;

const credentialsBody = z.object({ email: z.string().email(), password: z.string().min(1) });
const signUpBody = z.object({ email: z.string().email(), password: z.string().min(MIN_PASSWORD_LENGTH) });
const linkBody = z.object({ token: z.string().min(1) });
const emailBody = z.object({ email: z.string().email() });
const resetBody = z.object({ token: z.string().min(1), password: z.string().min(MIN_PASSWORD_LENGTH) });
const keyBody = z.object({ name: z.string().min(1) });
const checkoutBody = z.object({ amount_cents: z.number().int().positive() });

/**
 * The hosted platform: the open source server with Juno's adapters for keys
 * and credits (PRD key design decision 15), plus the console's API and the
 * Stripe webhook. It adds no API behavior.
 */
export function createPlatform(config: PlatformConfig): { fetch(request: Request, env?: Env, ctx?: unknown): Promise<Response> } {
  // One connection per request on Workers (founder decision, 2026-12-17):
  // the key check, the store and the ledger find the request's own through
  // its env, where each call had opened one, three before a turn's first byte.
  const databaseScope = postgresRequestScope(config.databaseUrl);
  const dbFor = (env: Env) => postgresFor(env, config.databaseUrl(env));
  const accountsFor = (env: Env) => new Accounts(dbFor(env), config.now);
  const clientAddress = config.clientAddress ?? ((request: Request) => request.headers.get("cf-connecting-ip"));
  const emailFor = (env: Env) => config.email?.(env) ?? null;

  // Each API request's in-flight hold, by its scope's env (a copy per
  // request), given back once the request's work has settled and before its
  // connection closes.
  const holds = new WeakMap<Env, { accountId: string; holdId: string }>();
  const requestScope = (env: Env) => {
    const scope = databaseScope({ ...env });
    return {
      env: scope.env,
      async close() {
        const hold = holds.get(scope.env);
        try {
          if (hold) await accountsFor(scope.env).releaseHold(hold.accountId, hold.holdId);
        } catch (error) {
          logUnexpectedError(error);
        } finally {
          await scope.close();
        }
      },
    };
  };

  const rally = createRallyServer({
    upstream: config.upstream,
    store: (env) => postgresStore(dbFor(env)),
    requestScope,
    credentialKey: config.credentialKey,
    ...(config.codeLoader ? { codeLoader: config.codeLoader } : {}),
    // One statement returns the key's account and its balance and takes an
    // in-flight hold, so a zero balance answers 402, and a full account 429,
    // before any model call.
    async authenticate(request, env) {
      const key = bearerToken(request);
      if (!key) return null;
      const holdId = randomId("hold");
      const found = await accountsFor(env).holdForRequest(key, holdId);
      if (!found) return null;
      if (found.balanceMicro <= 0) {
        // Said so an agent holding only the key can tell its person what to do.
        const credits = `${new URL(request.url).origin}/#/settings/credits`;
        return { refuse: { status: 402, code: "insufficient_credits", message: `This account has no credit. Its owner buys credits at ${credits}.` } };
      }
      if (!found.held) {
        return {
          refuse: {
            status: 429,
            code: "too_many_requests_in_flight",
            message: "This account has as many API requests running as it may. Send this one after another finishes.",
          },
        };
      }
      holds.set(env, { accountId: found.accountId, holdId });
      return { accountId: found.accountId, keyId: found.keyId };
    },
    usage: {
      // Each model call is debited at provider cost. A call that takes the
      // balance to zero or below stops the turn the way a budget does.
      async record(event: UsageEvent, env: Env) {
        const balance = await accountsFor(env).debitUsage({
          accountId: event.accountId,
          eventId: event.id,
          cost: event.cost,
          detail: usageDetail(event),
        });
        return balance <= 0 ? { refuse: "insufficient_credits" as const } : undefined;
      },
    },
  });

  return {
    async fetch(request, env = {}, ctx) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/u, "");
      try {
        if (path === "/health" || path === "/openapi.json" || path === "/.well-known/api-catalog" || path.startsWith("/v1/")) {
          return await rally.fetch(request, env, ctx);
        }
        if (path === "/stripe/webhook" && request.method === "POST") return await inScope(env, ctx, (scoped) => stripeWebhook(request, scoped));
        if (path.startsWith("/console/api/")) {
          return await inScope(env, ctx, (scoped) => consoleApi(request, scoped, path.slice("/console/api".length), url, laterFor(ctx)));
        }
        if (config.assets) {
          const assets = (asset: Request) => config.assets!(asset, env);
          if ((request.method === "GET" || request.method === "HEAD") && (path === "" || path === "/index.html")) return await homepage(request, assets);
          if (request.method === "GET" && path === "/.well-known/agent-skills/index.json") return await skillsIndex(request, assets);
          return await config.assets(request, env);
        }
        throw new RallyError(404, "not_found", `${request.method} ${path || "/"} is not a Rally route.`);
      } catch (error) {
        if (error instanceof RallyError) return error.toResponse();
        // By name and place only: a message can hold a value from a request or a row.
        logUnexpectedError(error);
        return new RallyError(500, "internal_error", "The platform failed to handle this request.").toResponse();
      }
    },
  };

  function laterFor(ctx: unknown): (work: Promise<unknown>) => void {
    const runtime = ctx as { waitUntil?: (work: Promise<unknown>) => void } | undefined;
    return (work) => (runtime?.waitUntil ? runtime.waitUntil(work) : void work);
  }

  /** A console or webhook request on one connection, ended after its answer without the answer waiting. */
  async function inScope(env: Env, ctx: unknown, handle: (env: Env) => Promise<Response>): Promise<Response> {
    const scope = requestScope(env);
    try {
      return await handle(scope.env);
    } finally {
      const closed = scope.close();
      (ctx as { waitUntil?: (work: Promise<unknown>) => void } | undefined)?.waitUntil?.(closed);
    }
  }

  async function consoleApi(request: Request, env: Env, route: string, url: URL, later: (work: Promise<unknown>) => void): Promise<Response> {
    const accounts = accountsFor(env);
    const email = emailFor(env);
    const emailOff = () => new RallyError(503, "email_not_configured", "Email is not available on this deployment.");
    if (route === "/signup" && request.method === "POST") {
      const body = await parse(request, signUpBody);
      const address = clientAddress(request);
      const to = body.email.toLowerCase();
      const created = await accounts.signUp(to, body.password, address ? await sha256Hex(address) : null);
      if (created === "too_many_signups") {
        throw new RallyError(429, "too_many_signups", "Too many accounts were made from this network recently. Try again later.");
      }
      if (created === "email_taken") throw new RallyError(409, "email_taken", "An account with this email exists. Sign in instead.");
      if (email) sendLater(email, verifyMessage(email, to, created.verifyLink), later);
      return json({ token: created.token }, 201);
    }
    if (route === "/verify-email" && request.method === "POST") {
      const body = await parse(request, linkBody);
      if (!(await accounts.verifyEmail(body.token))) throw linkRefused();
      return json({ ok: true });
    }
    if (route === "/forgot-password" && request.method === "POST") {
      const body = await parse(request, emailBody);
      if (!email) throw emailOff();
      const to = body.email.toLowerCase();
      const link = await accounts.resetLink(to);
      // The same answer whether or not the email has an account.
      if (link) sendLater(email, resetMessage(email, to, link), later);
      return json({ ok: true });
    }
    if (route === "/reset-password" && request.method === "POST") {
      const body = await parse(request, resetBody);
      const token = await accounts.resetPassword(body.token, body.password);
      if (!token) throw linkRefused();
      return json({ token });
    }
    if (route === "/login" && request.method === "POST") {
      const body = await parse(request, credentialsBody);
      const token = await accounts.signIn(body.email.toLowerCase(), body.password);
      if (!token) throw new RallyError(401, "invalid_credentials", "The email or password is not right.");
      return json({ token });
    }

    const token = bearerToken(request);
    const notSignedIn = () => new RallyError(401, "not_signed_in", "Sign in to the console first.");
    if (route === "/account" && request.method === "GET") {
      // The token's account, balance, keys and ledger in one read.
      const overview = token ? await accounts.overview(token, RECENT_LEDGER_ROWS) : null;
      if (!overview) throw notSignedIn();
      const stripe = config.stripe(env);
      return json({
        email: overview.email,
        email_verified: overview.emailVerified,
        balance_usd: microToDollars(overview.balanceMicro),
        fee_percent: PURCHASE_FEE_PERCENT,
        keys: overview.keys,
        ledger: overview.ledger.map((row) => ({ ...row, amount_usd: microToDollars(row.amount_micro) })),
        purchase: stripe ? { available: true } : { available: false, reason: "stripe_not_configured" },
      });
    }
    const account = token ? await accounts.consoleAccount(token) : null;
    if (!token || !account) throw notSignedIn();

    if (route === "/verify-email/send" && request.method === "POST") {
      if (!email) throw emailOff();
      const link = await accounts.verifyLink(account.accountId);
      if (link === "verified") throw new RallyError(409, "email_already_verified", "This account's email is confirmed already.");
      if (link === "too_soon") {
        throw new RallyError(429, "email_sent_recently", `A confirm link was mailed in the last ${EMAIL_GAP_MS / 60_000} minutes. Check your inbox, or ask again later.`);
      }
      sendLater(email, verifyMessage(email, account.email, link), later);
      return json({ ok: true });
    }
    if (route === "/logout" && request.method === "POST") {
      await accounts.signOut(token);
      return json({ ok: true });
    }
    if (route === "/keys" && request.method === "POST") {
      const body = await parse(request, keyBody);
      const created = await accounts.createKey(account.accountId, body.name);
      return json({ key: created.key, ...created.view }, 201);
    }
    const keyRoute = /^\/keys\/([^/]+)$/u.exec(route);
    if (keyRoute && request.method === "DELETE") {
      if (!(await accounts.revokeKey(account.accountId, decodeURIComponent(keyRoute[1]!)))) {
        throw new RallyError(404, "key_not_found", "No key with this id belongs to the account.");
      }
      return json({ ok: true });
    }
    if (route === "/checkout" && request.method === "POST") {
      const body = await parse(request, checkoutBody);
      const stripe = config.stripe(env);
      if (!stripe) throw new RallyError(503, "stripe_not_configured", "Purchases are not available on this deployment.");
      if (!account.emailVerified) {
        throw new RallyError(403, "email_not_verified", "Confirm the account's email before buying credits: open the link Rally mailed, or POST /console/api/verify-email/send for a new one.");
      }
      try {
        const checkoutUrl = await createCheckout(stripe, {
          accountId: account.accountId,
          email: account.email,
          cents: body.amount_cents,
          successUrl: `${url.origin}/?purchase=done#/settings/credits`,
          cancelUrl: `${url.origin}/?purchase=cancelled#/settings/credits`,
        });
        return json({ url: checkoutUrl });
      } catch (error) {
        if (error instanceof StripeUnavailable) throw new RallyError(502, error.code, error.message);
        throw error;
      }
    }
    throw new RallyError(404, "not_found", `${request.method} /console/api${route} is not a console route.`);
  }

  /**
   * Logs a refund or dispute that matches no purchase (or a won dispute that
   * matches no dispute). Stripe does not promise order, so one that arrives
   * before the event it follows is answered 200 and changes nothing; the line
   * is how the team learns of it and corrects the account by hand. Stripe's
   * ids only, which are not secrets.
   */
  function unmatched(type: string, id: string, paymentIntent: string | null): void {
    console.warn(JSON.stringify({ event: "rally_stripe_unmatched", type, id, payment_intent: paymentIntent }));
  }

  async function stripeWebhook(request: Request, env: Env): Promise<Response> {
    const stripe = config.stripe(env);
    if (!stripe) throw new RallyError(503, "stripe_not_configured", "Stripe is not configured on this deployment.");
    const verified = await verifyWebhook(stripe.webhookSecret, await request.text(), request.headers.get("stripe-signature"));
    if ("refused" in verified) throw new RallyError(400, verified.refused, "The webhook signature was refused.");
    const { event } = verified;
    const object = event.data.object;
    const accounts = accountsFor(env);
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const paid = event.type === "checkout.session.async_payment_succeeded" || object.payment_status === "paid";
        if (!paid) return json({ received: true, credited: false });
        const accountId = (object.metadata as Record<string, unknown> | undefined)?.account_id ?? object.client_reference_id;
        if (typeof accountId !== "string" || typeof object.id !== "string") {
          throw new RallyError(400, "checkout_session_incomplete", "The Checkout session has no account or id.");
        }
        // Credit what was bought, before tax: Stripe Tax adds tax on top, and
        // the tax is not Juno's to credit.
        if (typeof object.amount_subtotal !== "number" || typeof object.amount_total !== "number") {
          throw new RallyError(400, "checkout_session_incomplete", "The Checkout session has no amount_subtotal or amount_total.");
        }
        if (object.currency !== "usd") throw new RallyError(400, "currency_not_usd", "Credits are bought in US dollars only.");
        const balance = await accounts.creditPurchase({
          accountId,
          checkoutId: object.id,
          cents: object.amount_subtotal,
          totalCents: object.amount_total,
          paymentIntent: typeof object.payment_intent === "string" ? object.payment_intent : null,
        });
        return json({ received: true, credited: balance !== null });
      }
      case "charge.refunded": {
        if (typeof object.id !== "string" || typeof object.payment_intent !== "string" || typeof object.amount_refunded !== "number") {
          throw new RallyError(400, "charge_incomplete", "The charge has no id, payment_intent or amount_refunded.");
        }
        const debited = await accounts.refundCharge({ charge: object.id, paymentIntent: object.payment_intent, refundedCents: object.amount_refunded });
        if (debited === null) unmatched(event.type, object.id, object.payment_intent);
        return json({ received: true, debited: debited === true });
      }
      case "charge.dispute.created": {
        if (typeof object.id !== "string" || typeof object.payment_intent !== "string" || typeof object.amount !== "number") {
          throw new RallyError(400, "dispute_incomplete", "The dispute has no id, payment_intent or amount.");
        }
        const debited = await accounts.openDispute({ dispute: object.id, paymentIntent: object.payment_intent, amountCents: object.amount });
        if (debited === null) unmatched(event.type, object.id, object.payment_intent);
        return json({ received: true, debited: debited === true });
      }
      case "charge.dispute.closed": {
        if (typeof object.id !== "string") throw new RallyError(400, "dispute_incomplete", "The dispute has no id.");
        // A lost dispute keeps its debit, so only a win needs the dispute recorded.
        const credited = object.status === "won" ? await accounts.winDispute(object.id) : false;
        if (credited === null) unmatched(event.type, object.id, typeof object.payment_intent === "string" ? object.payment_intent : null);
        return json({ received: true, credited: credited === true });
      }
      default:
        return json({ received: true });
    }
  }
}

function linkRefused(): RallyError {
  return new RallyError(400, "link_invalid", "This link was used already, or it is not one Rally sent. Ask for a new one.");
}

function usageDetail(event: UsageEvent): Record<string, unknown> {
  return {
    kind: event.kind,
    model: event.model,
    cost: event.cost,
    // The upstream reported no cost, so the row debits nothing: kept on the
    // row, beside the server's rally_cost_missing log, for whoever settles it.
    ...(event.costMissing ? { cost_missing: true } : {}),
    input_tokens: event.inputTokens,
    output_tokens: event.outputTokens,
    key_id: event.keyId,
    participant: event.participant,
    ...(event.sessionId ? { session_id: event.sessionId } : {}),
    ...(event.responseId ? { response_id: event.responseId } : {}),
  };
}

async function parse<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new RallyError(400, "invalid_json", "The request body is not valid JSON.");
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const first = result.error.issues[0];
    const param = first && first.path.length > 0 ? describeZodPath(first.path) : null;
    throw new RallyError(400, "invalid_field", `${param ?? "body"}: ${describeZodIssues(result.error)}`, param);
  }
  return result.data;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

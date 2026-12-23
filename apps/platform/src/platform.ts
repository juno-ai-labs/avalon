import { describeZodIssues, describeZodPath } from "@rally/contracts/zod-diagnostics";
import { RallyError, bearerToken, createRallyServer, logUnexpectedError } from "@rally/server";
import type { Env, RallyServerConfig, UsageEvent, WorkerLoaderLike } from "@rally/server";
import { postgresFor, postgresRequestScope, postgresStore } from "@rally/server/postgres";
import * as z from "zod";
import { Accounts } from "./accounts";
import { homepage, skillsIndex } from "./discovery";
import { sendLater, signInMessage } from "./email";
import type { EmailConfig } from "./email";
import { PURCHASE_FEE_PERCENT, microToDollars } from "./money";
import { randomId } from "./secrets";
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
   * Null when email is not configured: nobody can sign in to the console,
   * and API keys still work.
   */
  email?: (env: Env) => EmailConfig | null;
  /**
   * The caller's address, for the limits on sign-ups and sign-in mail. Defaults to Cloudflare's
   * `CF-Connecting-IP`, which Workers set and a caller cannot. Null skips
   * them, as on Node behind no Cloudflare proxy.
   */
  clientAddress?: (request: Request) => string | null;
  /** Serves the console's files for any path that is not an API route. */
  assets?: (request: Request, env: Env) => Promise<Response> | Response;
  /** A clock for the platform's tables. Tests leave it alone. */
  now?: () => number;
}

/** How many model calls `/console/api/account` answers, beside every payment, for a console tab opened before the activity page read its own. */
const RECENT_USAGE_ROWS = 50;

/** How many model calls one page of the console's activity shows. A display choice, not a limit on anything. */
const ACTIVITY_PAGE_ROWS = 50;

// `request` is the secret `/sign-in` answers. A browser passes the one it has
// when it asks again, so the link in either mail to one address works there.
const requestSecret = z.string().regex(/^rq_[\w-]{43}$/u);
const signInBody = z.object({ email: z.string().email(), request: requestSecret.optional() });
const openBody = z.object({ token: z.string().min(1), request: requestSecret.optional() });
const showCodeBody = z.object({ token: z.string().min(1) });
// The page shows the code as "123 456", so spaces are dropped.
const codeBody = z.object({ request: requestSecret, code: z.string().transform((code) => code.replace(/\s/gu, "")).pipe(z.string().regex(/^\d{6}$/u)) });
const keyBody = z.object({ name: z.string().min(1) });
const checkoutBody = z.object({ amount_cents: z.number().int().positive() });
// Postgres has no NUL in its text.
const textParam = z.string().refine((value) => !value.includes("\0"));
const activityParams = z.object({
  model: textParam.optional(),
  kind: z.enum(["inference", "decision", "compaction"]).optional(),
  key_id: textParam.optional(),
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  sort: z.enum(["time", "cost", "input", "output"]).default("time"),
  order: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().positive().default(1),
});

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
        const credits = `${new URL(request.url).origin}/settings/credits`;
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
          // The console is one page, and its script shows the settings page the path names.
          if (path === "/settings" || path.startsWith("/settings/")) return await assets(new Request(new URL("/", request.url), request));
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
    if (route === "/sign-in" && request.method === "POST") {
      const body = await parse(request, signInBody);
      if (!email) throw new RallyError(503, "email_not_configured", "Email is not available on this deployment, so nobody can sign in.");
      const to = body.email.toLowerCase();
      // The same answer whether or not the email has an account.
      const started = await accounts.startSignIn(to, clientAddress(request), body.request);
      if (started === "too_many_sign_in_emails") {
        throw new RallyError(429, "too_many_sign_in_emails", "Rally mailed this address several sign-in links in the last hour. Open the newest one, or try again later.");
      }
      if (started === "too_many_signups") {
        throw new RallyError(429, "too_many_signups", "Too many sign-ups were asked for from this network in the last hour. Open the newest link Rally mailed, or try again later.");
      }
      sendLater(email, signInMessage(email, to, started.link), later);
      return json({ request: started.request, expires_at: started.expiresAt }, 201);
    }
    if (route === "/sign-in/open" && request.method === "POST") {
      const body = await parse(request, openBody);
      const opened = await accounts.openLink(body.token, body.request);
      if (!opened) throw linkInvalid();
      return json(opened);
    }
    if (route === "/sign-in/show-code" && request.method === "POST") {
      const code = await accounts.showCode((await parse(request, showCodeBody)).token);
      if (!code) throw linkInvalid();
      return json({ code });
    }
    if (route === "/sign-in/code" && request.method === "POST") {
      const body = await parse(request, codeBody);
      const entered = await accounts.enterCode(body.request, body.code);
      if (entered === "wrong") throw new RallyError(400, "code_wrong", "That is not the code. Open the newest link Rally mailed and type the code it shows.");
      if (entered === "ended") throw new RallyError(400, "sign_in_ended", "This sign-in has ended. Ask for a new link.");
      return json(entered);
    }

    const token = bearerToken(request);
    const notSignedIn = () => new RallyError(401, "not_signed_in", "Sign in to the console first.");
    if (route === "/account" && request.method === "GET") {
      // The token's account, balance, keys and ledger in one read.
      const overview = token ? await accounts.overview(token, RECENT_USAGE_ROWS) : null;
      if (!overview) throw notSignedIn();
      const stripe = config.stripe(env);
      return json({
        email: overview.email,
        balance_usd: microToDollars(overview.balanceMicro),
        fee_percent: PURCHASE_FEE_PERCENT,
        keys: overview.keys,
        ledger: overview.ledger.map((row) => ({ ...row, amount_usd: microToDollars(row.amount_micro) })),
        purchase: stripe ? { available: true } : { available: false, reason: "stripe_not_configured" },
      });
    }
    if (route === "/activity" && request.method === "GET") {
      if (!token) throw notSignedIn();
      // An empty parameter is an absent one.
      const given = [...url.searchParams].filter(([, value]) => value !== "");
      const { key_id: keyId, ...query } = checked(activityParams, Object.fromEntries(given), "query");
      const activity = await accounts.activity(token, { ...query, keyId }, ACTIVITY_PAGE_ROWS);
      if (!activity) throw notSignedIn();
      return json({
        calls: activity.calls.map((row) => ({ ...row, amount_usd: microToDollars(row.amount_micro) })),
        page: activity.page,
        page_size: ACTIVITY_PAGE_ROWS,
        count: activity.count,
        total_usd: microToDollars(activity.totalMicro),
        models: activity.models,
      });
    }
    const account = token ? await accounts.consoleAccount(token) : null;
    if (!token || !account) throw notSignedIn();

    if (route === "/logout" && request.method === "POST") {
      await accounts.signOut(token);
      return json({ ok: true });
    }
    if (route === "/logout/everywhere" && request.method === "POST") {
      await accounts.signOutEverywhere(account.accountId);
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
      try {
        const checkoutUrl = await createCheckout(stripe, {
          accountId: account.accountId,
          email: account.email,
          cents: body.amount_cents,
          successUrl: `${url.origin}/settings/credits?purchase=done`,
          cancelUrl: `${url.origin}/settings/credits?purchase=cancelled`,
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

const linkInvalid = () =>
  new RallyError(400, "link_invalid", "This link was used already, is too old, had too many wrong codes, or is not one Rally sent. Ask for a new one.");

/**
 * The request's JSON body. It must say it is JSON: a page on another site can
 * post any other type without the browser asking Rally first, and so have its
 * visitors ask for sign-in mail.
 */
async function parse<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (!/^application\/json\b/iu.test(request.headers.get("content-type") ?? "")) {
    throw new RallyError(400, "content_type_not_json", "Send the body with Content-Type: application/json.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new RallyError(400, "invalid_json", "The request body is not valid JSON.");
  }
  return checked(schema, body, "body");
}

/** The value as the schema reads it, or a 400 that names the field it rejected, or `whole` when it is none. */
function checked<T>(schema: z.ZodType<T>, value: unknown, whole: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const first = result.error.issues[0];
    const param = first && first.path.length > 0 ? describeZodPath(first.path) : null;
    throw new RallyError(400, "invalid_field", `${param ?? whole}: ${describeZodIssues(result.error)}`, param);
  }
  return result.data;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

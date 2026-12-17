import { describeZodIssues, describeZodPath } from "@rally/contracts/zod-diagnostics";
import { RallyError, bearerToken, createRallyServer, logUnexpectedError } from "@rally/server";
import type { Env, RallyServerConfig, UsageEvent, WorkerLoaderLike } from "@rally/server";
import { postgresFor, postgresRequestScope, postgresStore } from "@rally/server/postgres";
import * as z from "zod";
import { Accounts } from "./accounts";
import { PURCHASE_FEE_PERCENT, microToDollars } from "./money";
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
  /** Serves the console's files for any path that is not an API route. */
  assets?: (request: Request, env: Env) => Promise<Response> | Response;
  /** A clock for the platform's tables. Tests leave it alone. */
  now?: () => number;
}

/** How many ledger rows the console's overview shows. A display choice, not a limit on anything. */
const RECENT_LEDGER_ROWS = 50;

const credentialsBody = z.object({ email: z.string().email(), password: z.string().min(1) });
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
  const requestScope = postgresRequestScope(config.databaseUrl);
  const dbFor = (env: Env) => postgresFor(env, config.databaseUrl(env));
  const accountsFor = (env: Env) => new Accounts(dbFor(env), config.now);

  const rally = createRallyServer({
    upstream: config.upstream,
    store: (env) => postgresStore(dbFor(env)),
    requestScope,
    credentialKey: config.credentialKey,
    ...(config.codeLoader ? { codeLoader: config.codeLoader } : {}),
    // One read returns the key's account and its balance, so a zero balance
    // answers 402 before any model call.
    async authenticate(request, env) {
      const key = bearerToken(request);
      if (!key) return null;
      const found = await accountsFor(env).keyForRequest(key);
      if (!found) return null;
      if (found.balanceMicro <= 0) return { refuse: { status: 402, code: "insufficient_credits" } };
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
        if (path === "/health" || path.startsWith("/v1/")) return await rally.fetch(request, env, ctx);
        if (path === "/stripe/webhook" && request.method === "POST") return await inScope(env, ctx, (scoped) => stripeWebhook(request, scoped));
        if (path.startsWith("/console/api/")) return await inScope(env, ctx, (scoped) => consoleApi(request, scoped, path.slice("/console/api".length), url));
        if (config.assets) return await config.assets(request, env);
        throw new RallyError(404, "not_found", `${request.method} ${path || "/"} is not a Rally route.`);
      } catch (error) {
        if (error instanceof RallyError) return error.toResponse();
        // By name and place only: a message can hold a value from a request or a row.
        logUnexpectedError(error);
        return new RallyError(500, "internal_error", "The platform failed to handle this request.").toResponse();
      }
    },
  };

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

  async function consoleApi(request: Request, env: Env, route: string, url: URL): Promise<Response> {
    const accounts = accountsFor(env);
    if (route === "/signup" && request.method === "POST") {
      const body = await parse(request, credentialsBody);
      const created = await accounts.signUp(body.email.toLowerCase(), body.password);
      if (!created) throw new RallyError(409, "email_taken", "An account with this email exists. Sign in instead.");
      return json({ token: created.token }, 201);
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
        balance_usd: microToDollars(overview.balanceMicro),
        fee_percent: PURCHASE_FEE_PERCENT,
        keys: overview.keys,
        ledger: overview.ledger.map((row) => ({ ...row, amount_usd: microToDollars(row.amount_micro) })),
        purchase: stripe ? { available: true } : { available: false, reason: "stripe_not_configured" },
      });
    }
    const account = token ? await accounts.consoleAccount(token) : null;
    if (!token || !account) throw notSignedIn();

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

  async function stripeWebhook(request: Request, env: Env): Promise<Response> {
    const stripe = config.stripe(env);
    if (!stripe) throw new RallyError(503, "stripe_not_configured", "Stripe is not configured on this deployment.");
    const verified = await verifyWebhook(stripe.webhookSecret, await request.text(), request.headers.get("stripe-signature"));
    if ("refused" in verified) throw new RallyError(400, verified.refused, "The webhook signature was refused.");
    const { event } = verified;
    const paid =
      (event.type === "checkout.session.completed" && event.data.object.payment_status === "paid") ||
      event.type === "checkout.session.async_payment_succeeded";
    if (!paid) return json({ received: true, credited: false });
    const session = event.data.object;
    const accountId = (session.metadata as Record<string, unknown> | undefined)?.account_id ?? session.client_reference_id;
    if (typeof accountId !== "string" || typeof session.id !== "string" || typeof session.amount_total !== "number") {
      throw new RallyError(400, "checkout_session_incomplete", "The Checkout session has no account, id or amount_total.");
    }
    if (session.currency !== "usd") throw new RallyError(400, "currency_not_usd", "Credits are bought in US dollars only.");
    const balance = await accountsFor(env).creditPurchase({ accountId, checkoutId: session.id, cents: session.amount_total });
    return json({ received: true, credited: balance !== null });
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

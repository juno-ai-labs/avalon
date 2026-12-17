import { codeShaped } from "@rally/contracts/zod-diagnostics";
import { equalConstantTime, hmacSha256Hex } from "./secrets";

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  /** Defaults to Stripe's API. Tests point it at a fake. */
  apiBase?: string;
}

/**
 * How old a webhook's signed timestamp may be. 300 seconds is the default in
 * Stripe's own libraries; it is Stripe's number, not one chosen here.
 */
const SIGNATURE_TOLERANCE_SECONDS = 300;

export class StripeUnavailable extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Rally's own words for the Stripe codes a caller can act on. Any other code is named, not explained. */
const STRIPE_MESSAGES: Record<string, string> = {
  stripe_amount_too_small: "The amount is under Stripe's minimum.",
  stripe_amount_too_large: "The amount is over Stripe's maximum.",
};

/**
 * Stripe's error code as `stripe_<code>`, kept only when it is already
 * code-shaped; else `stripe_http_<status>`. A code with a space or other
 * punctuation is prose, not a code.
 */
function stripeCode(reported: unknown, status: number): string {
  if (typeof reported === "string" && reported.length > 0) {
    const code = `stripe_${reported}`;
    if (codeShaped(code) === code) return code;
  }
  return `stripe_http_${status}`;
}

/** Starts a Checkout session that buys `cents` of credit for an account. Returns its URL. */
export async function createCheckout(
  config: StripeConfig,
  input: { accountId: string; email: string; cents: number; successUrl: string; cancelUrl: string },
): Promise<string> {
  const form = new URLSearchParams({
    mode: "payment",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.accountId,
    customer_email: input.email,
    "metadata[account_id]": input.accountId,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(input.cents),
    "line_items[0][price_data][product_data][name]": "Rally credits",
    // Stripe Tax works out and adds the buyer's tax; the price is the
    // credit before it, which is what the webhook credits.
    "line_items[0][price_data][tax_behavior]": "exclusive",
    "automatic_tax[enabled]": "true",
  });
  let response: Response;
  try {
    response = await fetch(`${config.apiBase ?? "https://api.stripe.com"}/v1/checkout/sessions`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });
  } catch {
    throw new StripeUnavailable("stripe_unreachable", "Stripe could not be reached. Try again shortly.");
  }
  const body = (await response.json().catch(() => ({}))) as { url?: string; error?: { code?: unknown } };
  if (!response.ok || !body.url) {
    const code = stripeCode(body.error?.code, response.status);
    // Status and code only: Stripe's own message is data and stays out of the
    // log and the reply. With a wrong key it quotes part of the key.
    console.warn(JSON.stringify({ event: "rally_stripe_error", status: response.status, code }));
    throw new StripeUnavailable(code, STRIPE_MESSAGES[code] ?? `Stripe refused the checkout (${code}).`);
  }
  return body.url;
}

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/**
 * Checks a webhook's `Stripe-Signature` header and returns the event, or a
 * reason it was refused.
 */
export async function verifyWebhook(
  secret: string,
  payload: string,
  header: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ event: StripeEvent } | { refused: string }> {
  if (!header) return { refused: "signature_missing" };
  const parts = header.split(",").map((part) => part.split("=", 2) as [string, string]);
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!Number.isFinite(timestamp) || signatures.length === 0) return { refused: "signature_malformed" };
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return { refused: "signature_expired" };
  const expected = new TextEncoder().encode(await hmacSha256Hex(secret, `${timestamp}.${payload}`));
  const matches = signatures.some((signature) => equalConstantTime(new TextEncoder().encode(signature), expected));
  if (!matches) return { refused: "signature_mismatch" };
  try {
    return { event: JSON.parse(payload) as StripeEvent };
  } catch {
    return { refused: "payload_not_json" };
  }
}

/** Signs a payload the way Stripe does. For tests and local webhook replays. */
export async function signWebhook(secret: string, payload: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${payload}`)}`;
}

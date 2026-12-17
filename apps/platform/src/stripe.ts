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
  const body = (await response.json().catch(() => ({}))) as { url?: string; error?: { code?: string; message?: string } };
  if (!response.ok || !body.url) {
    // Stripe's own error code and message are about the request we sent
    // (an amount under its minimum, say), so they are passed on.
    throw new StripeUnavailable(
      body.error?.code ? `stripe_${body.error.code}` : `stripe_http_${response.status}`,
      body.error?.message ?? `Stripe answered ${response.status}.`,
    );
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

import type { MockInstance } from "vitest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

// Stripe's own error message is data, not Rally's words: with a wrong or
// rotated secret key it quotes part of that key. A refused checkout names
// Stripe's code and says what it means in Rally's words; neither the reply
// nor the log carries Stripe's message.

const LEAK = "Invalid API Key provided: sk_live_****************1234";

let platform: TestPlatform;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
beforeAll(async () => {
  platform = await startPlatform();
});
afterAll(async () => {
  await platform.close();
});
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function logged(): string {
  return [...warn.mock.calls, ...error.mock.calls].map((call) => call.map(String).join(" ")).join("\n");
}

it("answers a refused key with the HTTP status as the code and keeps Stripe's message out of the reply and the log", async () => {
  const { token } = await platform.signUp("stripe-key");
  platform.stripe.refuseNext = { status: 401, body: { error: { type: "invalid_request_error", message: LEAK } } };

  const response = await fetch(`${platform.base}/console/api/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ amount_cents: 500 }),
  });
  const text = await response.text();

  expect(response.status).toBe(502);
  expect(JSON.parse(text)).toMatchObject({
    error: { code: "stripe_http_401", message: "Stripe refused the checkout (stripe_http_401)." },
  });
  expect(text).not.toContain("sk_live");
  expect(warn.mock.calls.map((call) => JSON.parse(String(call[0])) as unknown)).toEqual([
    { event: "rally_stripe_error", status: 401, code: "stripe_http_401" },
  ]);
  expect(logged()).not.toContain("sk_live");
});

it("names a known Stripe code in Rally's words", async () => {
  const { token } = await platform.signUp("stripe-minimum");
  platform.stripe.refuseNext = {
    status: 400,
    body: { error: { code: "amount_too_small", message: `Amount must be at least $0.50 usd. ${LEAK}` } },
  };

  const result = await platform.call("/console/api/checkout", { token, body: { amount_cents: 1 } });

  expect(result.status).toBe(502);
  expect(result.body.error).toMatchObject({ code: "stripe_amount_too_small", message: "The amount is under Stripe's minimum." });
  expect(logged()).not.toContain("sk_live");
});

it("does not carry a code that is not code-shaped", async () => {
  const { token } = await platform.signUp("stripe-prose-code");
  platform.stripe.refuseNext = { status: 400, body: { error: { code: LEAK, message: LEAK } } };

  const result = await platform.call("/console/api/checkout", { token, body: { amount_cents: 500 } });

  expect(result.body.error).toMatchObject({ code: "stripe_http_400", message: "Stripe refused the checkout (stripe_http_400)." });
  expect(JSON.stringify(result.body)).not.toContain("sk_live");
  expect(logged()).not.toContain("sk_live");
});

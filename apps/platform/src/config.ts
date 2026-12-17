import type { Env, WorkerLoaderLike } from "@rally/server";
import { postgresUrl } from "@rally/server/postgres";
import { cloudflareEmail } from "./email";
import type { SendEmailBinding } from "./email";
import type { PlatformConfig } from "./platform";

/**
 * The hosted platform's configuration, read from `env`: a Worker's bindings
 * or `process.env`. Secrets, set with `wrangler secret put`:
 *   OPENROUTER_API_KEY     Juno's OpenRouter key
 *   RALLY_CREDENTIAL_KEY   32 random bytes, base64: encrypts MCP tokens at rest
 *   STRIPE_SECRET_KEY      Stripe's secret key; without it purchases are off
 *   STRIPE_WEBHOOK_SECRET  the signing secret of the webhook endpoint
 * Variables:
 *   EMAIL_FROM             the sender of confirm-email and reset links, on a
 *                          domain onboarded to Cloudflare Email Service
 *   CONSOLE_URL            the console's address, which every mailed link starts with
 * With the `EMAIL` send_email binding, all three turn email on; without any
 * of them, nobody can confirm an email, so nobody can buy credits.
 */
export const platformConfig: Omit<PlatformConfig, "assets"> = {
  databaseUrl: postgresUrl,
  upstream: (env) => ({
    baseUrl: String(env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1"),
    apiKey: String(env.OPENROUTER_API_KEY),
  }),
  credentialKey: (env) => env.RALLY_CREDENTIAL_KEY as string | undefined,
  codeLoader: (env) => env.LOADER as WorkerLoaderLike | undefined,
  email: (env: Env) =>
    env.EMAIL && env.EMAIL_FROM && env.CONSOLE_URL
      ? cloudflareEmail(env.EMAIL as SendEmailBinding, String(env.EMAIL_FROM), String(env.CONSOLE_URL))
      : null,
  stripe: (env: Env) =>
    env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET
      ? {
          secretKey: String(env.STRIPE_SECRET_KEY),
          webhookSecret: String(env.STRIPE_WEBHOOK_SECRET),
          ...(env.STRIPE_API_BASE ? { apiBase: String(env.STRIPE_API_BASE) } : {}),
        }
      : null,
};

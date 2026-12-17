import type { Env, WorkerLoaderLike } from "@rally/server";
import type { PlatformConfig } from "./platform";

/**
 * The hosted platform's configuration, read from `env`: a Worker's bindings
 * or `process.env`. Secrets, set with `wrangler secret put`:
 *   OPENROUTER_API_KEY     Juno's OpenRouter key
 *   RALLY_CREDENTIAL_KEY   32 random bytes, base64: encrypts MCP tokens at rest
 *   STRIPE_SECRET_KEY      Stripe's secret key; without it purchases are off
 *   STRIPE_WEBHOOK_SECRET  the signing secret of the Checkout webhook endpoint
 */
export const platformConfig: Omit<PlatformConfig, "assets"> = {
  databaseUrl: (env) =>
    String((env.HYPERDRIVE as { connectionString?: string } | undefined)?.connectionString ?? env.DATABASE_URL),
  upstream: (env) => ({
    baseUrl: String(env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1"),
    apiKey: String(env.OPENROUTER_API_KEY),
  }),
  credentialKey: (env) => env.RALLY_CREDENTIAL_KEY as string | undefined,
  codeLoader: (env) => env.LOADER as WorkerLoaderLike | undefined,
  stripe: (env: Env) =>
    env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET
      ? {
          secretKey: String(env.STRIPE_SECRET_KEY),
          webhookSecret: String(env.STRIPE_WEBHOOK_SECRET),
          ...(env.STRIPE_API_BASE ? { apiBase: String(env.STRIPE_API_BASE) } : {}),
        }
      : null,
};

import type { Env } from "@rally/server";
import { platformConfig } from "./config";
import { createPlatform } from "./platform";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

// The hosted platform on Workers. The console's files are Workers static
// assets (wrangler.jsonc); API routes run the Worker first.
const platform = createPlatform({
  ...platformConfig,
  assets: (request, env) => (env.ASSETS as AssetsBinding).fetch(request),
});

export default {
  // ctx carries waitUntil, which keeps a model call metered after its caller leaves.
  fetch: (request: Request, env: Env, ctx: unknown) => platform.fetch(request, env, ctx),
};

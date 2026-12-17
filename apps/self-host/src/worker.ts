import type { Env, RallyServerConfig, WorkerLoaderLike } from "@rally/server";
import { createRallyServer, staticKeys } from "@rally/server";
import { postgresStore } from "@rally/server/postgres";

const config: RallyServerConfig = {
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({
    baseUrl: String(env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1"),
    apiKey: String(env.OPENROUTER_API_KEY),
  }),
  store: (env) => postgresStore(String((env.HYPERDRIVE as { connectionString?: string } | undefined)?.connectionString ?? env.DATABASE_URL)),
  credentialKey: (env) => env.RALLY_CREDENTIAL_KEY as string | undefined,
  codeLoader: (env) => env.LOADER as WorkerLoaderLike | undefined,
};

const rally = createRallyServer(config);
// Only for local development beside your own MCP servers: set RALLY_ALLOW_PRIVATE_MCP=true.
const local = createRallyServer({ ...config, allowPrivateMcpAddresses: true });

export default {
  fetch: (request: Request, env: Env, ctx: unknown) =>
    (env.RALLY_ALLOW_PRIVATE_MCP === "true" ? local : rally).fetch(request, env, ctx),
};

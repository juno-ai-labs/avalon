import type { Env, RallyServer, RallyServerConfig, WorkerLoaderLike } from "@rally/server";
import { createRallyServer, staticKeys } from "@rally/server";
import { postgresFor, postgresRequestScope, postgresStore } from "@rally/server/postgres";

const databaseUrl = (env: Env) => String((env.HYPERDRIVE as { connectionString?: string } | undefined)?.connectionString ?? env.DATABASE_URL);

const config: RallyServerConfig = {
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({
    baseUrl: String(env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1"),
    apiKey: String(env.OPENROUTER_API_KEY),
  }),
  // One connection per request, shared by every store call the request makes.
  requestScope: postgresRequestScope(databaseUrl),
  store: (env) => postgresStore(postgresFor(env, databaseUrl(env))),
  credentialKey: (env) => env.RALLY_CREDENTIAL_KEY as string | undefined,
  codeLoader: (env) => env.LOADER as WorkerLoaderLike | undefined,
};

// A Worker's variables arrive with its first request, and RALLY_COMPACT_AT is
// a number `createRallyServer` checks when it is built, so the servers are
// built then, once. Unset, sessions never compact; a value that is not a share
// in (0, 1] fails every request with the reason in the log.
let servers: { rally: RallyServer; local: RallyServer } | null = null;
function serversFor(env: Env): { rally: RallyServer; local: RallyServer } {
  if (servers) return servers;
  const withEnv: RallyServerConfig = { ...config, ...(env.RALLY_COMPACT_AT ? { compactAt: Number(env.RALLY_COMPACT_AT) } : {}) };
  servers = {
    rally: createRallyServer(withEnv),
    // Only for local development beside your own MCP servers: set RALLY_ALLOW_PRIVATE_MCP=true.
    local: createRallyServer({ ...withEnv, allowPrivateMcpAddresses: true }),
  };
  return servers;
}

export default {
  fetch: (request: Request, env: Env, ctx: unknown) => {
    const { rally, local } = serversFor(env);
    return (env.RALLY_ALLOW_PRIVATE_MCP === "true" ? local : rally).fetch(request, env, ctx);
  },
};

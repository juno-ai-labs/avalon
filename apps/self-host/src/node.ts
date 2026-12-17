import { createRallyServer, staticKeys } from "@rally/server";
import { keepUpstreamAlive, serveNode } from "@rally/server/node";
import { postgresStore } from "@rally/server/postgres";

// Idle connections to the upstream are kept 60 seconds, not Node's 4.
keepUpstreamAlive();

// The same server on Node. Code Mode needs Cloudflare's Worker Loader, so it is absent here.
const rally = createRallyServer({
  authenticate: staticKeys(() => process.env.RALLY_API_KEYS),
  upstream: () => ({
    baseUrl: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey: String(process.env.OPENROUTER_API_KEY),
  }),
  store: () => postgresStore(String(process.env.DATABASE_URL)),
  credentialKey: () => process.env.RALLY_CREDENTIAL_KEY,
  allowPrivateMcpAddresses: process.env.RALLY_ALLOW_PRIVATE_MCP === "true",
  // Unset, sessions never compact; a value that is not a share in (0, 1] stops the server at start.
  ...(process.env.RALLY_COMPACT_AT ? { compactAt: Number(process.env.RALLY_COMPACT_AT) } : {}),
});

const port = Number(process.env.PORT ?? 8787);
await serveNode((request) => rally.fetch(request, process.env as Record<string, unknown>), { port });
console.log(`Rally is listening on http://localhost:${port}`);

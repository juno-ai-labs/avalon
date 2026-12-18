import { createRallyServer, staticKeys } from "@rally/server";
import { drainNode, keepUpstreamAlive, publicAddressFetch, serveNode } from "@rally/server/node";
import { closePostgresPools, postgresStore, postgresUrl } from "@rally/server/postgres";

// Idle connections to the upstream are kept 60 seconds, not Node's 4.
keepUpstreamAlive();

// The same server on Node. Code Mode needs Cloudflare's Worker Loader, so it is absent here.
const rally = createRallyServer({
  authenticate: staticKeys(() => process.env.RALLY_API_KEYS),
  upstream: () => ({
    baseUrl: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey: String(process.env.OPENROUTER_API_KEY),
  }),
  // DATABASE_URL: any Postgres connection string.
  store: () => postgresStore(postgresUrl(process.env)),
  credentialKey: () => process.env.RALLY_CREDENTIAL_KEY,
  allowPrivateMcpAddresses: process.env.RALLY_ALLOW_PRIVATE_MCP === "true",
  // Unless private MCP servers are allowed, a name that resolves to a private address is refused when Rally connects.
  ...(process.env.RALLY_ALLOW_PRIVATE_MCP === "true" ? {} : { fetchMcp: publicAddressFetch() }),
  // Unset, sessions never compact; a value that is not a share in (0, 1] stops the server at start.
  ...(process.env.RALLY_COMPACT_AT ? { compactAt: Number(process.env.RALLY_COMPACT_AT) } : {}),
});

const port = Number(process.env.PORT ?? 8787);
const server = await serveNode((request, ctx) => rally.fetch(request, process.env as Record<string, unknown>, ctx), { port });
console.log(`Rally is listening on http://localhost:${port}`);

// A host stopping or redeploying the server sends SIGTERM: running turns
// finish and release before the process exits.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(JSON.stringify({ event: "rally_draining", signal }));
    void drainNode(server).then(closePostgresPools).then(() => process.exit(0));
  });
}

import { drainNode, keepUpstreamAlive, serveNode } from "@rally/server/node";
import { closePostgresPools } from "@rally/server/postgres";
import { platformConfig } from "./config";
import { consoleFile } from "./console-files";
import { createPlatform } from "./platform";

// Idle connections to the upstream are kept 60 seconds, not Node's 4.
keepUpstreamAlive();
const platform = createPlatform({ ...platformConfig, assets: consoleFile });
const port = Number(process.env.PORT ?? 8788);
const server = await serveNode((request, ctx) => platform.fetch(request, process.env as Record<string, unknown>, ctx), { port });
console.log(`The Rally platform is listening on http://localhost:${port}`);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void drainNode(server).then(closePostgresPools).then(() => process.exit(0)));
}

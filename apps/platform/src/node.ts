import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { drainNode, keepUpstreamAlive, serveNode } from "@rally/server/node";
import { closePostgresPools } from "@rally/server/postgres";
import { platformConfig } from "./config";
import { createPlatform } from "./platform";

const CONSOLE_DIR = fileURLToPath(new URL("../../console/public/", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };

/** Serves the console's files from disk, for running the platform on Node in development. */
async function consoleFile(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const file = normalize(join(CONSOLE_DIR, path === "/" ? "index.html" : path));
  if (!file.startsWith(CONSOLE_DIR)) return new Response("Not found", { status: 404 });
  try {
    return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] ?? "application/octet-stream" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

// Idle connections to the upstream are kept 60 seconds, not Node's 4.
keepUpstreamAlive();
const platform = createPlatform({ ...platformConfig, assets: consoleFile });
const port = Number(process.env.PORT ?? 8788);
const server = await serveNode((request, ctx) => platform.fetch(request, process.env as Record<string, unknown>, ctx), { port });
console.log(`The Rally platform is listening on http://localhost:${port}`);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => void drainNode(server).then(closePostgresPools).then(() => process.exit(0)));
}

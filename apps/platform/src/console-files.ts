import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const CONSOLE_DIR = fileURLToPath(new URL("../../console/public/", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".xml": "application/xml", ".json": "application/json" };

/**
 * Serves the console's files from disk, for running the platform on Node in
 * development. As Workers assets do, `/docs/` is its `index.html` and
 * `/docs/quickstart` is `quickstart.html`.
 */
export async function consoleFile(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  for (const name of path.endsWith("/") ? [`${path}index.html`] : [path, `${path}.html`]) {
    const file = normalize(join(CONSOLE_DIR, name));
    if (!file.startsWith(CONSOLE_DIR)) break;
    try {
      return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] ?? "application/octet-stream" } });
    } catch {
      // Not a file by this name.
    }
  }
  return new Response("Not found", { status: 404 });
}

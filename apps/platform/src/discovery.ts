import { sha256Hex } from "./secrets";

/**
 * What the site tells agents and AI search engines about itself, beyond the
 * static files (`llms.txt`, `robots.txt`, `sitemap.xml`, the skills). The API
 * catalog and the OpenAPI document are the open source server's own routes.
 */

type Assets = (request: Request) => Promise<Response> | Response;

/** Sent with the homepage, so an agent that reads only headers finds the API. */
export const DISCOVERY_LINKS = [
  '</.well-known/api-catalog>; rel="api-catalog"',
  '</openapi.json>; rel="service-desc"; type="application/openapi+json"',
  '</llms.txt>; rel="alternate"; type="text/markdown"',
].join(", ");

/** The Agent Skills this site publishes, by name, at `/agent-skills/<name>/SKILL.md`. */
const SKILLS = ["rally-api"];

/** The weight an Accept header gives `type`, by its most specific match; 0 when it names none. */
function weight(accept: string, type: string): number {
  let best = -1;
  let q = 0;
  for (const part of accept.split(",")) {
    const [range = "", ...params] = part.trim().toLowerCase().split(";");
    const [major, minor] = range.trim().split("/");
    const specificity = range.trim() === type ? 2 : minor === "*" && type.startsWith(`${major}/`) ? 1 : range.trim() === "*/*" ? 0 : -1;
    if (specificity <= best) continue;
    best = specificity;
    const given = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    q = given ? Number(given.slice(2)) || 0 : 1;
  }
  return best < 0 ? 0 : q;
}

/** Whether a request asks for markdown over HTML: an agent sends `Accept: text/markdown`, a browser never does. */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  const markdown = weight(accept, "text/markdown");
  return markdown > 0 && accept.toLowerCase().includes("text/markdown") && markdown >= weight(accept, "text/html");
}

/**
 * The homepage, as HTML or, for an agent that asks for markdown, as
 * `llms.txt`, which is the page's content in markdown. Either way it carries
 * the discovery links and varies by Accept.
 */
export async function homepage(request: Request, assets: Assets): Promise<Response> {
  const markdown = prefersMarkdown(request.headers.get("accept"));
  const served = await assets(markdown ? new Request(new URL("/llms.txt", request.url), request) : request);
  const headers = new Headers(served.headers);
  headers.append("link", DISCOVERY_LINKS);
  headers.append("vary", "accept");
  if (markdown && served.ok) headers.set("content-type", "text/markdown; charset=utf-8");
  return new Response(served.body, { status: served.status, statusText: served.statusText, headers });
}

/**
 * The Agent Skills discovery index (`/.well-known/agent-skills/index.json`,
 * v0.2.0). Each digest is taken from the file as served and each description
 * from its own front matter, so the index cannot drift from the skills.
 */
export async function skillsIndex(request: Request, assets: Assets): Promise<Response> {
  const skills = await Promise.all(
    SKILLS.map(async (name) => {
      const url = `/agent-skills/${name}/SKILL.md`;
      const file = await assets(new Request(new URL(url, request.url)));
      const text = await file.text();
      const description = /^description:\s*(.+)$/mu.exec(text)?.[1]?.trim() ?? "";
      return { name, type: "skill-md", description, url, digest: `sha256:${await sha256Hex(text)}` };
    }),
  );
  return new Response(JSON.stringify({ $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills }), {
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });
}

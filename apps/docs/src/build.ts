import { cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Marked } from "marked";
import { createHighlight } from "./highlight";
import { escapeHtml } from "./html";
import { codeHtml, exportMarkdown, loadSample, readPage, renderMarkdown, sampleHtml } from "./markdown";
import type { Page } from "./markdown";
import { ORIGIN, pageHtml, responseHtml } from "./page";
import { Descriptions, fieldsMarkdown, findEndpoint, operationIds } from "./reference";
import type { Endpoint, Field, OpenApi } from "./reference";
import { pageUrl, TABS } from "./site";

export interface BuildOptions {
  /** Where `<slug>.md` pages are. */
  content: string;
  samples: string;
  /** `docs.css` and `docs.js`. */
  assets: string;
  /** The website's files the pages may link to, beside the site's own. */
  website: string;
  /** The repository, that `mirrors` paths are relative to. */
  repository: string;
  openapi: OpenApi;
  tabs?: typeof TABS;
  descriptions?: Descriptions;
}

export interface SearchEntry {
  url: string;
  page: string;
  section: string;
  heading: string;
  text: string;
}

/** Links the server answers itself, so no file backs them. */
const SERVED = new Set(["/", "/openapi.json", "/settings/keys", "/settings/credits"]);
const RESPONSE = /^```(\S+) title="(Response[^"]*)"\n([\s\S]*?)\n```$/gmu;

/**
 * Builds every page in memory and checks the whole site before returning it:
 * a broken link, a page outside the navigation, an operation with no page and
 * a field with no description all throw, with every problem in one message.
 */
export async function buildSite(options: BuildOptions): Promise<Map<string, string>> {
  const { content, samples, openapi, tabs = TABS, descriptions = new Descriptions() } = options;
  const problems: string[] = [];
  const slugs = tabs.flatMap((tab) => tab.sections.flatMap((section) => section.pages));
  const pages = new Map<string, Page>(await Promise.all(slugs.map(async (slug) => [slug, await readPage(content, slug)] as const)));

  for (const file of await readdir(content, { recursive: true })) {
    if (file.endsWith(".md") && !pages.has(file.slice(0, -3))) problems.push(`content/${file} is not in the navigation (src/site.ts).`);
  }
  for (const page of pages.values()) {
    for (const path of page.mirrors) {
      if (!(await exists(join(options.repository, path)))) problems.push(`content/${page.slug}.md mirrors ${path}, which does not exist.`);
    }
  }
  const documented = new Set([...pages.values()].map(({ operation }) => operation));
  for (const id of operationIds(openapi)) if (!documented.has(id)) problems.push(`The operation ${id} has no page.`);

  const endpoints = new Map<string, Endpoint>();
  for (const page of pages.values()) if (page.operation) endpoints.set(page.slug, findEndpoint(openapi, page.operation, descriptions));
  for (const key of descriptions.unused()) problems.push(`src/fields.ts describes ${key}, which no operation has.`);
  const methods = new Map([...endpoints].map(([slug, { method }]) => [slug, method]));

  const highlight = await createHighlight();
  const inliner = new Marked({ renderer: { link: ({ href, text }) => `<a href="${escapeHtml(href)}"${/^https?:/u.test(href) ? ' target="_blank" rel="noopener"' : ""}>${text}</a>` } });
  const inline = (markdown: string) => inliner.parseInline(markdown, { async: false });

  const files = new Map<string, string>();
  const search: SearchEntry[] = [];
  for (const tab of tabs) {
    for (const section of tab.sections) {
      for (const slug of section.pages) {
        const page = pages.get(slug)!;
        const endpoint = endpoints.get(slug) ?? null;
        const responses: string[] = [];
        // An endpoint's responses sit beside its fields, under the request.
        const body = endpoint
          ? page.body.replace(RESPONSE, (_, grammar: string, title: string, code: string) => {
            responses.push(responseHtml(title, codeHtml(code, grammar, highlight)));
            return "";
          })
          : page.body;
        const rendered = await renderMarkdown(body, samples, highlight);
        const aside = endpoint ? `${page.sample ? sampleHtml(await loadSample(samples, page.sample), highlight) : ""}${responses.join("")}` : null;
        files.set(`${slug}.html`, pageHtml({ page, tab, section: section.title, content: rendered.html, headings: rendered.headings, pages, endpoint, aside, methods, inline }));

        const reference = endpoint ? `\`${endpoint.method} ${endpoint.path}\`\n\n${endpoint.groups.map((group) => `## ${group.title}\n\n${fieldsMarkdown(group.fields)}`).join("\n\n")}\n\n` : "";
        const sample = page.sample ? `\n\n## Example\n\n@sample ${page.sample}` : "";
        files.set(`${slug}.md`, await exportMarkdown(page, `${absolute(reference)}${page.body}${sample}`, samples, ORIGIN));

        const url = pageUrl(slug);
        for (const { heading, text } of rendered.sections) {
          search.push({ url: heading ? `${url}#${heading.id}` : url, page: page.title, section: section.title, heading: heading?.text ?? "", text: heading ? text : `${page.description} ${text}`.trim() });
        }
        for (const group of endpoint?.groups ?? []) {
          search.push({ url: `${url}#${group.title.toLowerCase().replace(" ", "-")}`, page: page.title, section: section.title, heading: group.title, text: fieldNames(group.fields).join(" ") });
        }
      }
    }
  }

  problems.push(...(await brokenLinks(files, options.website)));
  if (problems.length > 0) throw new Error(`The documentation site has ${problems.length} problem(s):\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);

  files.set("search.json", JSON.stringify(search));
  files.set("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${slugs.map((slug) => `  <url><loc>${ORIGIN}${pageUrl(slug)}</loc></url>`).join("\n")}\n</urlset>\n`);
  return files;
}

const absolute = (markdown: string) => markdown.replace(/\]\((\/[^)]*)\)/gu, `](${ORIGIN}$1)`);

function fieldNames(fields: Field[]): string[] {
  return fields.flatMap((field) => [field.name, ...fieldNames(field.children)]);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function brokenLinks(files: Map<string, string>, website: string): Promise<string[]> {
  const ids = new Map<string, Set<string>>();
  for (const [file, html] of files) {
    if (file.endsWith(".html")) ids.set(pageUrl(file.slice(0, -5)), new Set([...html.matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]!)));
  }
  const generated = new Set([...files.keys()].map((file) => `/docs/${file}`));
  const problems = new Set<string>();
  for (const [file, html] of files) {
    if (!file.endsWith(".html")) continue;
    const self = pageUrl(file.slice(0, -5));
    for (const [, href] of html.matchAll(/<a [^>]*?href="([^"]*)"/gu)) {
      if (/^(?:https?|mailto):/u.test(href!)) continue;
      const [path = "", anchor] = href!.split("#");
      const target = path || self;
      const page = ids.get(target);
      if (page) {
        if (anchor && !page.has(anchor)) problems.add(`${file} links to ${href}, and that page has no such heading.`);
      } else if (!SERVED.has(target) && !generated.has(target) && !(target.startsWith("/") && !target.startsWith("/docs") && (await exists(join(website, target))))) {
        problems.add(`${file} links to ${href}, which does not exist.`);
      }
    }
  }
  return [...problems];
}

/** Replaces the output folder with a fresh build. */
export async function writeSite(options: BuildOptions, output: string): Promise<number> {
  const files = await buildSite(options);
  await rm(output, { recursive: true, force: true });
  for (const [file, text] of files) {
    await mkdir(dirname(join(output, file)), { recursive: true });
    await writeFile(join(output, file), text);
  }
  await cp(options.assets, output, { recursive: true });
  return files.size;
}

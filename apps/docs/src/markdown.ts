import { readFile } from "node:fs/promises";
import { Marked } from "marked";
import type { Tokens } from "marked";
import type { Highlight } from "./highlight";
import { escapeHtml, slugify } from "./html";
import { readSample } from "./samples";
import { LANGUAGES } from "./site";

/**
 * A content page: front matter, then Markdown with three additions.
 *
 *   @sample name#region     the sample in every language, in tabs
 *   ::: note … :::          a callout: note, tip or warning
 *   ::: cards … :::         a grid of links from `- [Title](url) text` lines
 *
 * A fence may carry a title: ```json title="Response"
 */
export interface Page {
  slug: string;
  title: string;
  /** The sidebar's label, when the title is too long for it. */
  label: string;
  description: string;
  /** The repository's Markdown files this page carries over for the public. */
  mirrors: string[];
  /** The OpenAPI operation this page documents. */
  operation: string | null;
  /** The sample shown beside an operation. */
  sample: string | null;
  body: string;
}

export interface Heading {
  depth: number;
  id: string;
  text: string;
}

export interface Rendered {
  html: string;
  headings: Heading[];
  /** The page's text under each heading, for search. */
  sections: { heading: Heading | null; text: string }[];
}

const FIELDS = new Set(["title", "label", "description", "mirrors", "operation", "sample"]);

export function parsePage(slug: string, source: string): Page {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(source);
  if (!match) throw new Error(`content/${slug}.md has no front matter.`);
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const [, key, value] = /^(\w+): (.+)$/u.exec(line) ?? [];
    if (!key || !value || !FIELDS.has(key)) throw new Error(`content/${slug}.md: cannot read the front matter line "${line}".`);
    meta[key] = value.trim();
  }
  if (!meta.title || !meta.description) throw new Error(`content/${slug}.md needs a title and a description.`);
  return {
    slug,
    title: meta.title,
    label: meta.label ?? meta.title,
    description: meta.description,
    mirrors: meta.mirrors?.split(",").map((path) => path.trim()) ?? [],
    operation: meta.operation ?? null,
    sample: meta.sample ?? null,
    body: match[2]!.trim(),
  };
}

export async function readPage(content: string, slug: string): Promise<Page> {
  return parsePage(slug, await readFile(`${content}/${slug}.md`, "utf8"));
}

const SAMPLE = /^@sample (\S+)$/gmu;

export interface Sample {
  id: string;
  label: string;
  grammar: string;
  code: string;
}

/** A sample in every language. One missing language fails the build. */
export async function loadSample(samples: string, reference: string): Promise<Sample[]> {
  const [name = "", region = ""] = reference.split("#");
  return Promise.all(LANGUAGES.map(async ({ id, label, grammar, file }) => ({ id, label, grammar, code: await readSample(samples, file(name), region) })));
}

const COPY = '<button class="copy" type="button" data-copy aria-label="Copy code">Copy</button>';

export function sampleHtml(sample: Sample[], highlight: Highlight): string {
  const tabs = sample.map(({ id, label }) => `<button type="button" role="tab" data-set-lang="${id}">${label}</button>`).join("");
  const panels = sample.map(({ id, grammar, code }) => `<div class="panel-code" role="tabpanel" data-lang="${id}">${highlight(code, grammar)}</div>`).join("");
  return `<div class="codeblock sample"><div class="code-head"><div class="tabs" role="tablist" aria-label="Language">${tabs}</div>${COPY}</div>${panels}</div>\n`;
}

export function codeHtml(code: string, info: string, highlight: Highlight): string {
  const grammar = /^\S+/u.exec(info)?.[0] ?? "text";
  const title = /title="([^"]+)"/u.exec(info)?.[1];
  return `<div class="codeblock"><div class="code-head"><span class="code-title">${escapeHtml(title ?? grammar)}</span>${COPY}</div>${highlight(code, grammar)}</div>\n`;
}

const CALLOUTS: Record<string, string> = { note: "Note", tip: "Tip", warning: "Important" };

export async function renderMarkdown(body: string, samples: string, highlight: Highlight): Promise<Rendered> {
  const loaded = new Map<string, Sample[]>();
  for (const [, reference] of body.matchAll(SAMPLE)) loaded.set(reference!, await loadSample(samples, reference!));

  const headings: Heading[] = [];
  const sections: Rendered["sections"] = [{ heading: null, text: "" }];
  const used = new Map<string, number>();
  const marked = new Marked({
    extensions: [
      {
        name: "sample",
        level: "block",
        start: (text) => /^@sample /mu.exec(text)?.index,
        tokenizer(text) {
          const match = /^@sample (\S+)(?:\n|$)/u.exec(text);
          return match ? { type: "sample", raw: match[0], reference: match[1] } : undefined;
        },
        renderer: (token) => sampleHtml(loaded.get(token.reference as string)!, highlight),
      },
      {
        name: "container",
        level: "block",
        start: (text) => /^::: /mu.exec(text)?.index,
        tokenizer(text) {
          const match = /^::: (\w+)\n([\s\S]*?)\n:::(?:\n|$)/u.exec(text);
          if (!match) return undefined;
          return { type: "container", raw: match[0], kind: match[1], tokens: this.lexer.blockTokens(match[2]!, []) };
        },
        renderer(token) {
          const kind = token.kind as string;
          if (kind === "cards") return cardsHtml(token.tokens as Tokens.Generic[], (tokens) => this.parser.parseInline(tokens));
          const label = CALLOUTS[kind];
          if (!label) throw new Error(`No container ":::${kind}". Known: cards, ${Object.keys(CALLOUTS).join(", ")}.`);
          return `<aside class="callout ${kind}"><p class="callout-title">${label}</p>${this.parser.parse(token.tokens as Tokens.Generic[])}</aside>\n`;
        },
      },
    ],
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const base = slugify(inner);
        const count = used.get(base) ?? 0;
        used.set(base, count + 1);
        const heading = { depth, id: count === 0 ? base : `${base}-${count}`, text: inner.replace(/<[^>]+>/gu, "") };
        headings.push(heading);
        return `<h${depth} id="${heading.id}">${inner}<a class="anchor" href="#${heading.id}" aria-label="Link to this section">#</a></h${depth}>\n`;
      },
      code: ({ text, lang }) => codeHtml(text, lang ?? "text", highlight),
      table(token) {
        const cell = (cells: Tokens.TableCell[], tag: string) => cells.map((entry) => `<${tag}>${this.parser.parseInline(entry.tokens)}</${tag}>`).join("");
        const rows = token.rows.map((row) => `<tr>${cell(row, "td")}</tr>`).join("");
        return `<div class="table"><table><thead><tr>${cell(token.header, "th")}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
      },
      link({ href, tokens }) {
        const outside = /^https?:/u.test(href);
        return `<a href="${escapeHtml(href)}"${outside ? ' target="_blank" rel="noopener"' : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });

  const html = marked.parse(body, { async: false });
  // Search reads the rendered page without its code: headings split it.
  const text = html.replace(/<div class="code-head">[\s\S]*?Copy<\/button><\/div>|<pre [\s\S]*?<\/pre>/gu, " ");
  let at = 0;
  for (const heading of headings) {
    const start = text.indexOf(`id="${heading.id}"`, at);
    sections.at(-1)!.text = plain(text.slice(at, start));
    sections.push({ heading, text: "" });
    at = start;
  }
  sections.at(-1)!.text = plain(text.slice(at));
  return { html, headings, sections };
}

function plain(html: string): string {
  return html
    .replace(/^id="[^>]*>.*?<\/h\d>/u, "")
    .replace(/<[^>]*$/u, "")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

/** A list of `[Title](url) text` as cards. */
function cardsHtml(tokens: Tokens.Generic[], inline: (tokens: Tokens.Generic[]) => string): string {
  const list = tokens.find((token): token is Tokens.List => token.type === "list");
  if (!list) throw new Error('":::cards" holds a list of links.');
  const cards = list.items.map((item) => {
    const parts = (item.tokens[0] as Tokens.Text).tokens ?? [];
    const link = parts[0] as Tokens.Link;
    if (link?.type !== "link") throw new Error(`A card starts with a link: "${item.text}".`);
    return `<a class="card" href="${escapeHtml(link.href)}"><strong>${inline(link.tokens)}</strong><span>${inline(parts.slice(1)).trim()}</span></a>`;
  });
  return `<div class="cards">${cards.join("")}</div>\n`;
}

/**
 * The page as plain Markdown, for an agent or for "Copy as Markdown": every
 * sample as one fence per language, callouts as quotes, figures as their
 * captions, links absolute.
 */
export async function exportMarkdown(page: Page, body: string, samples: string, origin: string): Promise<string> {
  let text = body;
  for (const [line, reference] of body.matchAll(SAMPLE)) {
    const fences = (await loadSample(samples, reference!)).map(({ label, grammar, code }) => `${label}:\n\n\`\`\`${grammar}\n${code}\n\`\`\``);
    text = text.replace(line, () => fences.join("\n\n"));
  }
  text = text
    .replace(/<figure[\s\S]*?<figcaption>([\s\S]*?)<\/figcaption>\s*<\/figure>/gu, (_, caption: string) => caption.trim())
    .replace(/^::: cards\n([\s\S]*?)\n:::$/gmu, "$1")
    .replace(/^::: (\w+)\n([\s\S]*?)\n:::$/gmu, (_, kind: string, inner: string) => `**${CALLOUTS[kind]}**\n${inner}`.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n"))
    .replace(/\]\((\/[^)]*)\)/gu, (_, path: string) => `](${origin}${path})`);
  return `# ${page.title}\n\n> ${page.description}\n\n${text}\n`;
}

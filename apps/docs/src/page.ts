import type { Heading, Page } from "./markdown";
import { escapeHtml } from "./html";
import type { Endpoint } from "./reference";
import { fieldsHtml } from "./reference";
import { LANGUAGES, pageUrl, TABS } from "./site";
import type { Tab } from "./site";

export const ORIGIN = "https://rallywith.ai";
const GITHUB = "https://github.com/juno-ai-labs/avalon";

const icon = (path: string, size = 16) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const SEARCH = icon('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>');
const MENU = icon('<path d="M2 4h12M2 8h12M2 12h12"/>', 18);
const SUN = icon('<circle cx="8" cy="8" r="3"/><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1"/>', 14);
const MOON = icon('<path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z"/>', 14);
const SCREEN = icon('<rect x="1.5" y="2.5" width="13" height="9" rx="1.5"/><path d="M5.5 14h5M8 11.5V14"/>', 14);

/** Runs before the first paint, so the chosen theme and language never flash. */
const BOOT = `(()=>{const d=document.documentElement,s=localStorage;d.style.colorScheme={light:"light",dark:"dark"}[s.getItem("rally_theme")]||"light dark";const l=s.getItem("rally_docs_lang");d.dataset.lang=${JSON.stringify(LANGUAGES.map(({ id }) => id))}.includes(l)?l:"curl"})()`;

export interface PageHtml {
  page: Page;
  tab: Tab;
  section: string;
  content: string;
  headings: Heading[];
  /** The pages in reading order, for the sidebar and the previous and next links. */
  pages: Map<string, Page>;
  /** An endpoint page's method, path and fields. */
  endpoint: Endpoint | null;
  aside: string | null;
  methods: Map<string, string>;
  inline: (markdown: string) => string;
}

export function pageHtml(input: PageHtml): string {
  const { page, tab, section, content, headings, pages, endpoint, aside, inline } = input;
  const home = page.slug === "index";
  const title = home ? "Rally documentation" : `${page.title} | Rally docs`;
  const markdown = `${pageUrl(page.slug)}${home ? "index" : ""}.md`;
  const order = tab.sections.flatMap(({ pages: slugs }) => slugs);
  const at = order.indexOf(page.slug);
  const neighbour = (slug: string | undefined, label: string) => (slug ? `<a class="${label.toLowerCase()}" href="${pageUrl(slug)}"><span>${label}</span>${escapeHtml(pages.get(slug)!.label)}</a>` : "<span></span>");
  const toc = headings.filter(({ depth }) => depth === 2 || depth === 3);
  const reference = endpoint
    ? `<p class="endpoint"><span class="method ${endpoint.method.toLowerCase()}">${endpoint.method}</span><code>${escapeHtml(endpoint.path).replace(/\{\w+\}/gu, "<i>$&</i>")}</code><button class="copy" type="button" data-copy-text="${escapeHtml(`${ORIGIN}${endpoint.path}`)}">Copy</button></p>`
    : "";
  const groups = endpoint?.groups.map((group) => `<h2 id="${group.title.toLowerCase().replace(" ", "-")}">${group.title}</h2>${fieldsHtml(group.fields, inline)}`).join("") ?? "";

  // An endpoint's fields go between what the page says first and its first heading, "Returns".
  const split = endpoint ? content.search(/<h2 /u) : -1;
  const [intro, rest] = split < 0 ? [content, ""] : [content.slice(0, split), content.slice(split)];

  return `<!doctype html>
<html lang="en" data-lang="curl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(page.description)}">
<link rel="canonical" href="${ORIGIN}${pageUrl(page.slug)}">
<link rel="alternate" type="text/markdown" href="${markdown}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Rally">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(page.description)}">
<meta property="og:url" content="${ORIGIN}${pageUrl(page.slug)}">
<meta property="og:image" content="${ORIGIN}/mark.png">
<link rel="icon" href="/mark.png">
<script>${BOOT}</script>
<link rel="stylesheet" href="/console.css">
<link rel="stylesheet" href="/docs/docs.css">
<script type="module" src="/docs/docs.js"></script>
</head>
<body class="docs">
<a class="skip" href="#content">Skip to content</a>
<header class="docs-head">
<div class="docs-bar">
<button class="icon-button menu" type="button" data-menu aria-label="Menu" aria-expanded="false" aria-controls="sidebar">${MENU}</button>
<div class="docs-brand"><a class="brand" href="/"><span class="tile"><img src="/mark.png" alt=""></span>rally</a><a class="docs-word" href="/docs/">docs</a></div>
<button class="search-open" type="button" data-search aria-label="Search the docs">${SEARCH}<span>Search the docs</span><kbd data-key>Ctrl K</kbd></button>
<nav class="docs-links" aria-label="Site"><a href="${GITHUB}">GitHub</a><a class="button primary" href="/#/settings/keys">Get API key</a></nav>
</div>
<nav class="docs-tabs" aria-label="Documentation">${TABS.map((entry) => `<a href="${pageUrl(entry.sections[0]!.pages[0]!)}"${entry === tab ? ' aria-current="true"' : ""}>${entry.title}</a>`).join("")}</nav>
</header>
<div class="docs-body${aside === null ? "" : " reference"}">
<nav class="sidebar" id="sidebar" aria-label="Pages">${sidebar(input)}</nav>
<main id="content" class="${home ? "home" : ""}" tabindex="-1">
<div class="page-head">
${home ? "" : `<p class="crumb">${escapeHtml(section)}</p>`}
<h1>${escapeHtml(page.title)}</h1>
<p class="lead">${inline(page.description)}</p>
${home ? "" : `<p class="page-tools"><button type="button" data-copy-page="${markdown}">Copy as Markdown</button><a href="${markdown}">View as Markdown</a></p>`}
</div>
${reference}${aside === null ? "" : `<aside class="examples" aria-label="Example">${aside}</aside>`}
<div class="prose">${intro}${groups}${rest}</div>
<nav class="around" aria-label="Previous and next">${neighbour(order[at - 1], "Previous")}${neighbour(order[at + 1], "Next")}</nav>
</main>
${aside === null ? `<aside class="toc" aria-label="On this page">${toc.length > 1 ? `<p>On this page</p>${toc.map(({ id, text, depth }) => `<a class="d${depth}" href="#${id}">${text}</a>`).join("")}` : ""}</aside>` : ""}
</div>
${FOOTER}
<dialog class="search" id="search" aria-label="Search">
<div class="search-box">${SEARCH}<input type="search" role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false"><button type="button" data-close>Esc</button></div>
<div class="results" id="search-results" role="listbox" aria-label="Results"></div>
</dialog>
</body>
</html>
`;
}

function sidebar({ page, tab, pages, methods }: PageHtml): string {
  const tabs = `<div class="side-tabs">${TABS.map((entry) => `<a href="${pageUrl(entry.sections[0]!.pages[0]!)}"${entry === tab ? ' aria-current="true"' : ""}>${entry.title}</a>`).join("")}</div>`;
  return tabs + tab.sections.map((section) => `<div class="side-section"><p>${section.title}</p>${section.pages.map((slug) => {
    const method = methods.get(slug);
    return `<a href="${pageUrl(slug)}"${slug === page.slug ? ' aria-current="page"' : ""}><span>${escapeHtml(pages.get(slug)!.label)}</span>${method ? `<span class="method ${method.toLowerCase()}">${method === "DELETE" ? "DEL" : method}</span>` : ""}</a>`;
  }).join("")}</div>`).join("");
}

export function responseHtml(title: string, code: string): string {
  return code.replace('<div class="codeblock">', '<div class="codeblock response">').replace(/<span class="code-title">.*?<\/span>/u, `<span class="code-title">${escapeHtml(title)}</span>`);
}

const FOOTER = `<footer>
<div class="foot-brand"><a class="brand" href="/"><span class="tile"><img src="/mark.png" alt=""></span>rally</a><p>© 2026 Juno AI Labs Inc</p>
<div class="theme" role="radiogroup" aria-label="Theme"><button type="button" role="radio" data-theme="light" title="Light" aria-label="Light">${SUN}</button><button type="button" role="radio" data-theme="dark" title="Dark" aria-label="Dark">${MOON}</button><button type="button" role="radio" data-theme="system" title="System" aria-label="System">${SCREEN}</button></div></div>
<div class="foot-col"><p>Product</p><a href="/#pricing">Pricing</a><a href="/#/settings/keys">API keys</a><a href="/#/settings/credits">Credits</a></div>
<div class="foot-col"><p>Developers</p><a href="/docs/">Docs</a><a href="/docs/api">API reference</a><a href="/docs/self-hosting">Self-hosting</a><a href="/openapi.json">OpenAPI</a><a href="/llms.txt">llms.txt</a><a href="${GITHUB}">Source</a></div>
<div class="foot-col"><p>Legal</p><a href="/terms.html">Terms</a><a href="/privacy.html">Privacy</a><a href="/refunds.html">Refunds</a></div>
</footer>`;

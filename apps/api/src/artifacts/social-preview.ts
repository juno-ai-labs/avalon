import type { ArtifactSocialPreview } from "@rally/contracts";

import { htmlAttributes } from "../lib/html-metadata";

/** Build the complete crawler-facing metadata set for one successful page. */
export function socialPreviewMarkup(
  preview: ArtifactSocialPreview,
  requestUrl: URL,
  artifactVersion: number,
): string {
  const canonical = new URL(requestUrl);
  canonical.search = "";
  canonical.hash = "";
  const image = new URL(`/${preview.image.path}`, canonical.origin);
  image.searchParams.set("v", String(artifactVersion));
  const values = {
    title: escapeHtmlAttribute(preview.title),
    description: escapeHtmlAttribute(preview.description),
    canonical: escapeHtmlAttribute(canonical.href),
    image: escapeHtmlAttribute(image.href),
    imageType: escapeHtmlAttribute(preview.image.contentType),
    imageAlt: escapeHtmlAttribute(preview.image.alt),
  };
  return [
    `<link rel="canonical" href="${values.canonical}">`,
    `<meta name="description" content="${values.description}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Rally">`,
    `<meta property="og:title" content="${values.title}">`,
    `<meta property="og:description" content="${values.description}">`,
    `<meta property="og:url" content="${values.canonical}">`,
    `<meta property="og:image" content="${values.image}">`,
    `<meta property="og:image:secure_url" content="${values.image}">`,
    `<meta property="og:image:type" content="${values.imageType}">`,
    `<meta property="og:image:width" content="${preview.image.width}">`,
    `<meta property="og:image:height" content="${preview.image.height}">`,
    `<meta property="og:image:alt" content="${values.imageAlt}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${values.title}">`,
    `<meta name="twitter:description" content="${values.description}">`,
    `<meta name="twitter:image" content="${values.image}">`,
    `<meta name="twitter:image:alt" content="${values.imageAlt}">`,
  ].join("\n");
}

/**
 * Whether an authored tag says something Rally's markup also says, and so must
 * go. Publish already read these tags into the manifest, so Rally's set carries
 * the author's values with absolute URLs. Kept beside Rally's set, the authored
 * copy wins: crawlers take the first `og:image`, and Slack shows a blank image
 * for an authored relative one. Every `og:image:*` and `twitter:image:*` goes
 * with the image it describes.
 */
function isReplacedPreviewTag(
  tagName: string,
  attribute: (name: string) => string | null | undefined,
): boolean {
  const tag = tagName.toLowerCase();
  if (tag === "link") {
    return (attribute("rel") ?? "").toLowerCase().split(/\s+/u).includes("canonical");
  }
  if (tag !== "meta") return false;
  const keys = [attribute("property"), attribute("name")]
    .map((value) => (value ?? "").trim().toLowerCase())
    .filter(Boolean);
  return keys.some((key) => REPLACED_KEYS.has(key)
    || key.startsWith("og:image:")
    || key.startsWith("twitter:image:"));
}

const REPLACED_KEYS = new Set([
  "description",
  "og:type", "og:site_name", "og:title", "og:description", "og:url", "og:image",
  "twitter:card", "twitter:title", "twitter:description", "twitter:image",
]);

/** Drop authored tags Rally's markup replaces, looking only before `<body>`. */
function withoutReplacedPreviewTags(source: string): string {
  const body = /<body\b/iu.exec(source);
  const end = body?.index ?? source.length;
  const head = source.slice(0, end).replace(/<(meta|link)\b[^>]*>\s*/giu, (tag, name: string) => {
    const attributes = htmlAttributes(tag);
    return isReplacedPreviewTag(name, (key) => attributes.get(key)) ? "" : tag;
  });
  return head + source.slice(end);
}

/** Inject into bounded, published HTML bytes without depending on the runtime. */
export function injectSocialPreviewIntoHtml(authored: string, markup: string): string {
  const source = withoutReplacedPreviewTags(authored);
  const headEnd = /<\/head\s*>/iu.exec(source);
  if (headEnd?.index !== undefined) {
    return `${source.slice(0, headEnd.index)}${markup}\n${source.slice(headEnd.index)}`;
  }
  const headStart = /<head\b[^>]*>/iu.exec(source);
  if (headStart?.index !== undefined) {
    const body = /<body\b[^>]*>/iu.exec(source);
    const offset = body?.index ?? source.length;
    return `${source.slice(0, offset)}${markup}\n${source.slice(offset)}`;
  }
  const html = /<html\b[^>]*>/iu.exec(source);
  if (html?.index !== undefined) {
    const offset = html.index + html[0].length;
    return `${source.slice(0, offset)}<head>\n${markup}\n</head>${source.slice(offset)}`;
  }
  const doctype = /^\s*<!doctype\b[^>]*>/iu.exec(source);
  if (doctype) {
    const offset = doctype[0].length;
    return `${source.slice(0, offset)}\n<head>\n${markup}\n</head>${source.slice(offset)}`;
  }
  return `<head>\n${markup}\n</head>${source}`;
}

/**
 * Transform an active site's possibly-streaming HTML response. Only successful
 * HTML is touched, so a protected site's 401 and an API's JSON remain exact.
 */
export function injectSocialPreviewResponse(response: Response, markup: string): Response {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (response.status < 200 || response.status >= 300 || !contentType.startsWith("text/html")) {
    return response;
  }
  let injected = false;
  return new HTMLRewriter()
    .on("meta, link", {
      element(element) {
        if (isReplacedPreviewTag(element.tagName, (name) => element.getAttribute(name))) element.remove();
      },
    })
    .on("head", {
      element(element) {
        element.append(`\n${markup}`, { html: true });
        injected = true;
      },
    })
    .on("body", {
      element(element) {
        if (injected) return;
        element.before(`<head>\n${markup}\n</head>`, { html: true });
        injected = true;
      },
    })
    .on("*", {
      element(element) {
        if (injected || ["html", "head", "body"].includes(element.tagName)) return;
        element.before(`<head>\n${markup}\n</head>`, { html: true });
        injected = true;
      },
    })
    .onDocument({
      end(end) {
        if (!injected) end.append(`<head>\n${markup}\n</head>`, { html: true });
      },
    })
    .transform(response);
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

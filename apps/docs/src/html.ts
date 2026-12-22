export function escapeHtml(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

/** The id a heading is linked by, as GitHub makes it. */
export function slugify(text: string): string {
  return text.toLowerCase().replace(/<[^>]+>/gu, "").replace(/&[a-z#0-9]+;/gu, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/gu, "-");
}

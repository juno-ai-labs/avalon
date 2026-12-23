/** The tags Rally wraps trusted facts in. */
const TAG_NAMES = ["rally_author", "rally_roster", "rally_room", "rally_instructions", "rally_summary"];

/**
 * Invisible characters: format characters (Unicode category Cf: U+200B,
 * U+00AD, U+2061, U+FEFF and the rest) and every other default-ignorable code
 * point (variation selectors, U+034F, U+3164 and the rest). A model reads
 * `<\u200Brally_author>` and `<r\uFE0Fally_author>` as the tag, though `\s`
 * does not match them.
 */
const FORMAT = "\\p{Cf}\\p{Default_Ignorable_Code_Point}";

/** Each name with any run of format characters allowed between its letters. */
const NAMES = TAG_NAMES.map((name) => [...name].join(`[${FORMAT}]*`)).join("|");

const GAP = `[\\s${FORMAT}]*`;

/**
 * Rally's tags, neutralized wherever they occur in text a person typed or a
 * tool returned.
 *
 * The reader being defended against is a language model, not an XML parser, so the
 * opening bracket is escaped by lookahead: `<rally_author >`,
 * `< /rally_author>` and `<rally_author id="x">` all read as the block to a
 * model, and escaping the `<` is what makes the span stop looking like a tag
 * whatever follows the name. The gaps and the name allow format characters,
 * the fullwidth `\uFF1C` and small `\uFE64` open a tag as `<` does, and the
 * fullwidth `\uFF0F` closes one as `/` does, because a model reads them all as
 * the tag. The format characters are not stripped from the text
 * itself: U+200D joins emoji sequences a person typed.
 */
const RESERVED_TAGS = new RegExp(`[<\\uFF1C\\uFE64](?=${GAP}[\\/\\uFF0F]?${GAP}(?:${NAMES})\\b)`, "giu");

export function withoutForgedAttribution(text: string): string {
  return text.replace(RESERVED_TAGS, "&lt;");
}

/** Every text part of a message's content, escaped. Non-text parts pass unchanged. */
export function escapeContent(content: unknown): unknown {
  if (typeof content === "string") return withoutForgedAttribution(content);
  if (!Array.isArray(content)) return content;
  return content.map((part: unknown) => {
    if (typeof part !== "object" || part === null) return part;
    const record = part as Record<string, unknown>;
    if (typeof record.text === "string") return { ...record, text: withoutForgedAttribution(record.text) };
    if (typeof record.refusal === "string") return { ...record, refusal: withoutForgedAttribution(record.refusal) };
    return part;
  });
}

/** A person's content with a server-written block before what they wrote. */
export function prependBlock(content: unknown, block: string): unknown {
  if (typeof content === "string") return content.trim().length === 0 ? block : `${block}\n\n${content}`;
  if (Array.isArray(content)) return [{ type: "input_text", text: block }, ...content];
  return block;
}

/** The plain text of a message's content, for the decision model and summaries. */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => {
      if (typeof part !== "object" || part === null) return "";
      const text = (part as Record<string, unknown>).text;
      return typeof text === "string" ? text : "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

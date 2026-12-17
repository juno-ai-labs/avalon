/**
 * The tags Rally wraps trusted facts in, neutralized wherever they occur in
 * text a person typed or a tool returned.
 *
 * Carried over from the old product's `withoutForgedAttribution`
 * (apps/api/src/services/workstream-participant-model-message.ts). The reader
 * being defended against is a language model, not an XML parser, so the
 * opening bracket is escaped by lookahead: `<rally_author >`,
 * `< /rally_author>` and `<rally_author id="x">` all read as the block to a
 * model, and escaping the `<` is what makes the span stop looking like a tag
 * whatever follows the name.
 */
const RESERVED_TAGS = /<(?=\s*\/?\s*(?:rally_author|rally_roster|rally_room|rally_instructions|rally_summary)\b)/giu;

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
    return part;
  });
}

/** Content with a server-written trailer appended after what the person wrote. */
export function appendTrailer(content: unknown, trailer: string, role: "user" | "assistant" = "user"): unknown {
  const partType = role === "user" ? "input_text" : "output_text";
  if (typeof content === "string") return content.trim().length === 0 ? trailer : `${content}\n\n${trailer}`;
  if (Array.isArray(content)) return [...content, { type: partType, text: trailer }];
  return trailer;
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

import type { Item } from "@rally/contracts";
import { RallyError } from "./errors";

const PREFIX = "rally1.";

interface CompactionBody {
  v: 1;
  summary: string;
}

/**
 * A `compaction` item's `encrypted_content`: a version prefix and the summary
 * in base64url. Opaque by convention and not secret: the developer already
 * holds the transcript it was made from (PRD key design decision 18).
 */
export function encodeCompaction(summary: string): string {
  const body: CompactionBody = { v: 1, summary };
  return `${PREFIX}${toBase64Url(new TextEncoder().encode(JSON.stringify(body)))}`;
}

export function decodeCompaction(item: Item, param: string): { summary: string } {
  const content = item.encrypted_content;
  if (typeof content !== "string" || !content.startsWith(PREFIX)) {
    throw unreadable(param);
  }
  try {
    const body = JSON.parse(new TextDecoder().decode(fromBase64Url(content.slice(PREFIX.length)))) as Partial<CompactionBody>;
    if (body.v !== 1 || typeof body.summary !== "string") throw unreadable(param);
    return { summary: body.summary };
  } catch (error) {
    if (error instanceof RallyError) throw error;
    throw unreadable(param);
  }
}

function unreadable(param: string): RallyError {
  return new RallyError(
    400,
    "unreadable_compaction",
    `${param}: this compaction item was not made by Rally, so Rally cannot read it. Send the transcript it replaced, or compact with POST /v1/responses/compact.`,
    param,
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/gu, "+").replace(/_/gu, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

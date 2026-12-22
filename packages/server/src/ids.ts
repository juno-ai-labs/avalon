/** Rally's own ids: a prefix and 24 random base32 characters. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export function mintId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let out = "";
  for (const byte of bytes) out += ALPHABET[byte % 32];
  return `${prefix}_${out}`;
}

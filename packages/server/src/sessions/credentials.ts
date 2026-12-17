import { RallyError } from "../errors";

/** What a developer sends with an MCP entry and Rally never returns. */
export interface McpSecret {
  authorization?: string | undefined;
  headers?: Record<string, string> | undefined;
}

const VERSION = "v1";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Imported keys by their base64 text. The key is the deployment's, the same
 * for every request, and not extractable, so importing it once per isolate
 * saves the import on every seal and open. A failed import is not kept.
 */
const imported = new Map<string, Promise<CryptoKey>>();

function importKey(secret: string | undefined): Promise<CryptoKey> {
  const known = secret ? imported.get(secret) : undefined;
  if (known) return known;
  const key = importKeyOnce(secret);
  if (secret) {
    imported.set(secret, key);
    key.catch(() => imported.delete(secret));
  }
  return key;
}

async function importKeyOnce(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) {
    throw new RallyError(
      500,
      "credential_key_missing",
      "This deployment has no credential key, so it cannot store an MCP token. Set credentialKey in createRallyServer.",
    );
  }
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromBase64Url(secret.trim());
  } catch {
    raw = new Uint8Array(0);
  }
  if (raw.length !== 32) {
    throw new RallyError(500, "credential_key_invalid", "The credential key must be 32 bytes, base64 encoded.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * Where a credential belongs: the row it is stored in and the server it is
 * sent to. It is the AES-GCM additional data, so a ciphertext copied to
 * another session, owner or server URL by someone with write access to the
 * store fails to decrypt rather than sending one person's token to another
 * person's turn or to a server the token was never meant for.
 */
export interface SecretBinding {
  accountId: string;
  sessionId: string;
  owner: string | null;
  serverLabel: string;
  serverUrl: string;
}

function additionalData(binding: SecretBinding): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([binding.accountId, binding.sessionId, binding.owner, binding.serverLabel, binding.serverUrl]),
  );
}

/**
 * Encrypts an entry's token and headers above the store, so the store only
 * ever holds ciphertext (design: "Tokens are encrypted above the store").
 * Returns null for an entry with neither.
 */
export async function sealSecret(secret: McpSecret, key: string | undefined, binding: SecretBinding): Promise<string | null> {
  if (secret.authorization === undefined && secret.headers === undefined) return null;
  const cryptoKey = await importKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ authorization: secret.authorization, headers: secret.headers }));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(binding) }, cryptoKey, plain),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(sealed)}`;
}

export async function openSecret(ciphertext: string | null, key: string | undefined, binding: SecretBinding): Promise<McpSecret> {
  if (ciphertext === null) return {};
  const [version, iv, sealed] = ciphertext.split(".");
  if (version !== VERSION || !iv || !sealed) {
    throw new RallyError(500, "credential_unreadable", "A stored credential is not in a format this server reads.");
  }
  const cryptoKey = await importKey(key);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64Url(iv), additionalData: additionalData(binding) },
      cryptoKey,
      fromBase64Url(sealed),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as McpSecret;
  } catch {
    throw new RallyError(500, "credential_unreadable", "A stored credential could not be decrypted with this deployment's key.");
  }
}

/** The request headers an MCP call carries for an entry. */
export function secretHeaders(secret: McpSecret): Record<string, string> {
  const headers: Record<string, string> = { ...secret.headers };
  if (secret.authorization !== undefined) headers.authorization = `Bearer ${secret.authorization}`;
  return headers;
}

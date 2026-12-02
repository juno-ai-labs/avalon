/**
 * Allocate and materialize one reactive artifact's public hostname stub.
 *
 * The dedicated platform D1 row is both collision authority and serving index.
 * It contains no product or user data, so the isolated serving Worker can read
 * it without receiving either region's product database.
 */
import {
  ArtifactHostnameStubSchema,
  type ArtifactHostnameStub,
} from "@rally/contracts";
import { nowIso } from "@rally/db";

import type { Env } from "../env";

/**
 * LIMIT UNSET — open, enforcing nothing. Awaiting a value from the team; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: D1 collision attempts while reserving one artifact hostname.
 * Without it: a corrupted or adversarially saturated route table can keep one
 *   authenticated publish/open request issuing paid D1 writes indefinitely.
 *   No upstream bound limits those attempts.
 * Direction: upper bound; the open value is +Infinity.
 * Trips: allocation fails with `artifact_hostname_exhausted`; no product or
 *   WorkspaceDO row points at an unreserved hostname.
 * Derive from: the acceptable D1 cost and request duration for one publish,
 *   weighed against the collision probability of 36^8 random stubs.
 */
export const MAXIMUM_HOSTNAME_ALLOCATION_ATTEMPTS = Number.POSITIVE_INFINITY;

const STUB_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/**
 * Raise this if collisions grow common; the parser, schema and database checks
 * already accept 8 to 62 characters, since the region suffix is always the
 * host label's last character.
 */
const STUB_LENGTH = 8;
/** The largest multiple of 36 a byte can hold; bytes at or above it are redrawn so every character is equally likely. */
const UNBIASED_BYTE_LIMIT = 256 - (256 % STUB_ALPHABET.length);

/** Eight random lowercase letters and digits. */
export function randomArtifactHostnameStub(): ArtifactHostnameStub {
  let stub = "";
  while (stub.length < STUB_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(STUB_LENGTH * 2))) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      stub += STUB_ALPHABET[byte % STUB_ALPHABET.length];
      if (stub.length === STUB_LENGTH) break;
    }
  }
  return ArtifactHostnameStubSchema.parse(stub);
}

async function existingHostname(env: Env, artifactId: string): Promise<ArtifactHostnameStub | null> {
  const row = await env.PLATFORM_DB.prepare(
    `SELECT hostname_stub FROM artifact_hostname_routes
      WHERE region = ? AND artifact_id = ?`,
  ).bind(env.AVALON_REGION, artifactId)
    .first<{ hostname_stub: string }>();
  return row ? ArtifactHostnameStubSchema.parse(row.hostname_stub) : null;
}

/**
 * Reserve one region-wide hostname, idempotently, drawing a fresh stub after a
 * collision.
 *
 * `UNIQUE (region, artifact_id)` makes concurrent callers for one artifact
 * converge: the loser's insert does nothing and its re-read returns the
 * winner's stub. A stub another artifact holds leaves the re-read empty, so the
 * loop draws again.
 */
export async function ensureArtifactHostname(
  env: Env,
  input: { artifactId: string },
  maximumAttempts = MAXIMUM_HOSTNAME_ALLOCATION_ATTEMPTS,
  candidate: () => ArtifactHostnameStub = randomArtifactHostnameStub,
): Promise<ArtifactHostnameStub> {
  const existing = await existingHostname(env, input.artifactId);
  if (existing) return existing;

  const createdAt = nowIso();
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    await env.PLATFORM_DB.prepare(
      `INSERT INTO artifact_hostname_routes
       (hostname_stub, region, artifact_id, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    ).bind(candidate(), env.AVALON_REGION, input.artifactId, createdAt).run();
    const reserved = await existingHostname(env, input.artifactId);
    if (reserved) return reserved;
  }
  throw new Error("artifact_hostname_exhausted");
}

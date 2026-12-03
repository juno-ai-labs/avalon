import { z } from "zod";
import { deferredZodSchema } from "./deferred-zod-schema";

/**
 * Unclaimed accounts on the Expo client (`docs/unclaimed-accounts.md`).
 *
 * The device holds a random secret in the iOS Keychain. Its first use creates
 * an unclaimed account with an Organization; every later use restores that
 * account's session. Creation also carries what Apple can prove about the
 * device, all bound into the App Attest attestation's client data, so a proxy
 * between the app and Rally cannot drop or swap one of them.
 */

const Base64Schema = z.string().min(1).max(16_384).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const Base64UrlSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const CompactJwsSchema = z.string().min(1).max(16_384).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);

/**
 * An unclaimed account's address: `<user id>@rallywithai.internal`. ICANN
 * reserves `.internal` for private use, so it never resolves and nobody can
 * receive mail there or prove they own it.
 */
export const UNCLAIMED_EMAIL_DOMAIN = "rallywithai.internal";
/** What to show for an address: an unclaimed account's placeholder is not one a person would know. */
export function shownAddress(email: string): string {
  return isUnclaimedEmail(email) ? "Not signed in" : email;
}
export function isUnclaimedEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${UNCLAIMED_EMAIL_DOMAIN}`);
}

/** One App Attest key's attestation, generated for this request's client data. */
export const MobileAppAttestationSchema = deferredZodSchema(() => z.strictObject({
  /** The key identifier `DCAppAttestService.generateKey` returned, base64. */
  keyId: Base64Schema,
  /** The CBOR attestation object `attestKey` returned, base64. */
  object: Base64Schema,
}));
export type MobileAppAttestation = z.infer<typeof MobileAppAttestationSchema>;

/**
 * What the Expo client sends to `POST /browser/mobile/device`. A known secret
 * restores its account and the rest is ignored. An unknown secret creates an
 * account, and the deployment's policy decides which proofs that needs.
 */
export const MobileDeviceSignInSchema = deferredZodSchema(() => z.strictObject({
  /** 32 random bytes, base64url without padding. */
  secret: Base64UrlSecretSchema,
  attestation: MobileAppAttestationSchema.optional(),
  /** `DCDevice.generateToken`, base64. */
  deviceCheckToken: Base64Schema.optional(),
  /** StoreKit `AppTransaction.shared`'s `jwsRepresentation`. */
  appTransaction: CompactJwsSchema.optional(),
}));
export type MobileDeviceSignIn = z.infer<typeof MobileDeviceSignInSchema>;

/**
 * The exact text whose SHA-256 is the App Attest client data hash. The device
 * hashes it before `attestKey`, and the server hashes the request's own fields
 * the same way, so the attestation vouches for the secret and for every other
 * proof sent beside it. Absent proofs are empty lines, so dropping one changes
 * the hash.
 */
export function mobileDeviceClientData(input: Pick<MobileDeviceSignIn, "secret" | "deviceCheckToken" | "appTransaction">): string {
  return ["rally.mobile-device.v1", input.secret, input.deviceCheckToken ?? "", input.appTransaction ?? ""].join("\n");
}

/**
 * The device or Apple Account already made an unclaimed account, so this one
 * must sign in. Native retires the device on it. Distinct from
 * `sign_in_required`, which says an action needs a real identity.
 */
export const DEVICE_ALREADY_USED = "device_already_used";

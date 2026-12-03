import { compactVerify, decodeProtectedHeader, importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import { codeShaped, zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import { ApiError } from "../lib/api-error";

/**
 * Server verification of what an iOS device can prove about itself to Apple:
 * an App Attest key attestation, the DeviceCheck two bits, and StoreKit's
 * signed `AppTransaction`.
 *
 * Everything here runs on WebCrypto alone, so it behaves the same on workerd
 * and in the Node suite. X.509 and CBOR are read by the small DER and CBOR
 * readers below rather than by a library: the certificates involved are a
 * fixed two-link chain under a pinned Apple root, and the readers only need
 * the handful of fields those checks use.
 */

/** Apple App Attestation Root CA, from apple.com/certificateauthority. SHA-256 1CB9823B…62 42 C9 32. */
export const APPLE_APP_ATTESTATION_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`;

/** Apple Root CA - G3, from apple.com/certificateauthority (DER converted to PEM). SHA-256 63343ABF…65 3E 91 79. */
export const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

// ---------------------------------------------------------------------------
// Bytes

const encoder = new TextEncoder();

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  return base64ToBytes(pem.replace(/-----(BEGIN|END) CERTIFICATE-----/gu, "").replace(/\s+/gu, ""));
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

// ---------------------------------------------------------------------------
// DER

interface Tlv {
  tag: number;
  /** Offset of the tag byte: `bytes.subarray(start, end)` is the whole element. */
  start: number;
  contentStart: number;
  end: number;
}

class DerError extends Error {}

function readTlv(bytes: Uint8Array, offset: number, limit = bytes.length): Tlv {
  if (offset + 2 > limit) throw new DerError("truncated");
  const tag = bytes[offset]!;
  if ((tag & 0x1f) === 0x1f) throw new DerError("high_tag");
  let length = bytes[offset + 1]!;
  let contentStart = offset + 2;
  if (length & 0x80) {
    const lengthBytes = length & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4) throw new DerError("length");
    if (contentStart + lengthBytes > limit) throw new DerError("truncated");
    length = 0;
    for (let index = 0; index < lengthBytes; index += 1) length = length * 256 + bytes[contentStart + index]!;
    contentStart += lengthBytes;
  }
  const end = contentStart + length;
  if (end > limit) throw new DerError("truncated");
  return { tag, start: offset, contentStart, end };
}

function derChildren(bytes: Uint8Array, parent: Tlv): Tlv[] {
  const children: Tlv[] = [];
  let offset = parent.contentStart;
  while (offset < parent.end) {
    const child = readTlv(bytes, offset, parent.end);
    children.push(child);
    offset = child.end;
  }
  return children;
}

function derContent(bytes: Uint8Array, tlv: Tlv): Uint8Array {
  return bytes.subarray(tlv.contentStart, tlv.end);
}

function expectTag(tlv: Tlv | undefined, tag: number): Tlv {
  if (!tlv || tlv.tag !== tag) throw new DerError("unexpected_tag");
  return tlv;
}

function present(tlv: Tlv | undefined): Tlv {
  if (!tlv) throw new DerError("missing");
  return tlv;
}

function decodeOid(content: Uint8Array): string {
  if (content.length === 0) throw new DerError("oid");
  const arcs: number[] = [];
  let value = 0;
  for (const byte of content) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      arcs.push(value);
      value = 0;
    }
  }
  const first = arcs.shift()!;
  const head = first < 40 ? [0, first] : first < 80 ? [1, first - 40] : [2, first - 80];
  return [...head, ...arcs].join(".");
}

function decodeTime(bytes: Uint8Array, tlv: Tlv): Date {
  const text = new TextDecoder().decode(derContent(bytes, tlv));
  const match = tlv.tag === 0x17
    ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/u.exec(text)
    : tlv.tag === 0x18 ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/u.exec(text) : null;
  if (!match) throw new DerError("time");
  let year = Number(match[1]);
  // RFC 5280 §4.1.2.5.1: a two-digit UTCTime year below 50 is 20YY.
  if (tlv.tag === 0x17) year += year < 50 ? 2000 : 1900;
  return new Date(Date.UTC(year, Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])));
}

// ---------------------------------------------------------------------------
// X.509

const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1";
const NAMED_CURVES: Record<string, { name: "P-256" | "P-384"; size: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", size: 48 },
};
const SIGNATURE_HASHES: Record<string, "SHA-256" | "SHA-384"> = {
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
};
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
/** Apple's App Attest nonce extension on the credential certificate. */
const OID_APP_ATTEST_NONCE = "1.2.840.113635.100.8.2";
/** Apple's marker on a certificate that signs App Store data (StoreKit, App Store Server API). */
const OID_APP_STORE_RECEIPT_SIGNING = "1.2.840.113635.100.6.11.1";
/** Apple's marker on the Worldwide Developer Relations intermediate that issues those. */
const OID_APPLE_WWDR_INTERMEDIATE = "1.2.840.113635.100.6.2.1";

interface Certificate {
  der: Uint8Array;
  tbs: Uint8Array;
  signatureHash: "SHA-256" | "SHA-384";
  signature: Uint8Array;
  issuer: Uint8Array;
  subject: Uint8Array;
  notBefore: Date;
  notAfter: Date;
  /** The SubjectPublicKeyInfo, DER, as WebCrypto imports it. */
  spki: Uint8Array;
  curve: { name: "P-256" | "P-384"; size: number };
  /** The public key's EC point as the certificate carries it: uncompressed, 0x04 ‖ X ‖ Y. */
  publicKeyPoint: Uint8Array;
  isCa: boolean;
  extensions: Map<string, Uint8Array>;
}

function parseCertificate(der: Uint8Array): Certificate {
  const certificate = expectTag(readTlv(der, 0), 0x30);
  if (certificate.end !== der.length) throw new DerError("trailing");
  const [tbsTlv, signatureAlgorithm, signatureValue] = derChildren(der, certificate);
  const tbs = expectTag(tbsTlv, 0x30);
  const hashOid = decodeOid(derContent(der, expectTag(derChildren(der, expectTag(signatureAlgorithm, 0x30))[0], 0x06)));
  const signatureHash = SIGNATURE_HASHES[hashOid];
  if (!signatureHash) throw new DerError("signature_algorithm");
  const signatureBits = derContent(der, expectTag(signatureValue, 0x03));
  if (signatureBits[0] !== 0) throw new DerError("signature_bits");

  const fields = derChildren(der, tbs);
  let index = fields[0]?.tag === 0xa0 ? 1 : 0;
  index += 2; // serialNumber, signature
  const issuer = expectTag(fields[index++], 0x30);
  const validity = derChildren(der, expectTag(fields[index++], 0x30));
  const subject = expectTag(fields[index++], 0x30);
  const spki = expectTag(fields[index++], 0x30);
  const [spkiAlgorithm, spkiKey] = derChildren(der, spki);
  const [algorithmOid, curveOid] = derChildren(der, expectTag(spkiAlgorithm, 0x30));
  if (decodeOid(derContent(der, expectTag(algorithmOid, 0x06))) !== OID_EC_PUBLIC_KEY) throw new DerError("key_algorithm");
  const curve = NAMED_CURVES[decodeOid(derContent(der, expectTag(curveOid, 0x06)))];
  if (!curve) throw new DerError("curve");
  const keyBits = derContent(der, expectTag(spkiKey, 0x03));
  if (keyBits[0] !== 0) throw new DerError("key_bits");

  const extensions = new Map<string, Uint8Array>();
  const extensionsWrapper = fields.slice(index).find((field) => field.tag === 0xa3);
  if (extensionsWrapper) {
    const list = expectTag(derChildren(der, extensionsWrapper)[0], 0x30);
    for (const extension of derChildren(der, list)) {
      const parts = derChildren(der, expectTag(extension, 0x30));
      const oid = decodeOid(derContent(der, expectTag(parts[0], 0x06)));
      extensions.set(oid, derContent(der, expectTag(parts[parts.length - 1], 0x04)));
    }
  }
  let isCa = false;
  const basicConstraints = extensions.get(OID_BASIC_CONSTRAINTS);
  if (basicConstraints) {
    const sequence = expectTag(readTlv(basicConstraints, 0), 0x30);
    const first = derChildren(basicConstraints, sequence)[0];
    isCa = first?.tag === 0x01 && basicConstraints[first.contentStart] !== 0;
  }

  return {
    der,
    tbs: der.subarray(tbs.start, tbs.end),
    signatureHash,
    signature: signatureBits.subarray(1),
    issuer: der.subarray(issuer.start, issuer.end),
    subject: der.subarray(subject.start, subject.end),
    notBefore: decodeTime(der, present(validity[0])),
    notAfter: decodeTime(der, present(validity[1])),
    spki: der.subarray(spki.start, spki.end),
    curve,
    publicKeyPoint: keyBits.subarray(1),
    isCa,
    extensions,
  };
}

/** An ECDSA-Sig-Value (DER SEQUENCE of r and s) as the fixed-width r ‖ s WebCrypto verifies. */
function ecdsaSignatureToRaw(signature: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const sequence = expectTag(readTlv(signature, 0), 0x30);
  const [r, s] = derChildren(signature, sequence);
  const raw = new Uint8Array(size * 2);
  for (const [position, integer] of [[0, r], [1, s]] as const) {
    let content = derContent(signature, expectTag(integer, 0x02));
    while (content.length > size && content[0] === 0) content = content.subarray(1);
    if (content.length > size) throw new DerError("signature_integer");
    raw.set(content, position * size + size - content.length);
  }
  return raw;
}

function importEcKey(certificate: Certificate): Promise<CryptoKey> {
  return crypto.subtle.importKey("spki", new Uint8Array(certificate.spki), { name: "ECDSA", namedCurve: certificate.curve.name }, false, ["verify"]);
}

async function signedBy(subject: Certificate, issuer: Certificate): Promise<boolean> {
  if (!bytesEqual(subject.issuer, issuer.subject)) return false;
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = ecdsaSignatureToRaw(subject.signature, issuer.curve.size);
  } catch {
    return false;
  }
  return crypto.subtle.verify({ name: "ECDSA", hash: subject.signatureHash }, await importEcKey(issuer), raw, new Uint8Array(subject.tbs));
}

/**
 * Verifies `chain` (leaf first, then intermediates; the root itself may end
 * it) up to the pinned `rootPem`, every certificate valid at `now`, every
 * issuer a CA. Answers the parsed chain without the root, or a code-shaped
 * reason naming the failed step.
 */
async function verifyCertificateChain(
  chainDer: Uint8Array[],
  rootPem: string,
  now: Date,
): Promise<{ ok: true; chain: Certificate[] } | { ok: false; reason: string }> {
  let root: Certificate;
  let chain: Certificate[];
  try {
    root = parseCertificate(pemToDer(rootPem));
    chain = chainDer.map(parseCertificate);
  } catch {
    return { ok: false, reason: "certificate_malformed" };
  }
  if (chain.length > 1 && bytesEqual(chain[chain.length - 1]!.der, root.der)) chain = chain.slice(0, -1);
  if (chain.length < 2) return { ok: false, reason: "chain_too_short" };
  for (const [position, certificate] of [...chain, root].entries()) {
    if (now < certificate.notBefore) return { ok: false, reason: `certificate_${position}_not_yet_valid` };
    if (now > certificate.notAfter) return { ok: false, reason: `certificate_${position}_expired` };
  }
  for (let position = 0; position < chain.length; position += 1) {
    const issuer = chain[position + 1] ?? root;
    if (!issuer.isCa) return { ok: false, reason: `certificate_${position + 1}_not_ca` };
    if (!(await signedBy(chain[position]!, issuer))) {
      return { ok: false, reason: position === chain.length - 1 ? "untrusted_root" : `certificate_${position}_signature_invalid` };
    }
  }
  return { ok: true, chain };
}

// ---------------------------------------------------------------------------
// CBOR (RFC 8949), the subset an attestation object uses: unsigned and
// negative integers, byte and text strings, arrays, maps, and simple values.

type CborValue = number | Uint8Array | string | CborValue[] | Map<CborValue, CborValue> | boolean | null | undefined;

class CborError extends Error {}

function decodeCbor(bytes: Uint8Array): CborValue {
  let offset = 0;
  const take = (count: number): Uint8Array => {
    if (offset + count > bytes.length) throw new CborError("truncated");
    const slice = bytes.subarray(offset, offset + count);
    offset += count;
    return slice;
  };
  const readArgument = (info: number): number => {
    if (info < 24) return info;
    const width = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (width === 0) throw new CborError("indefinite_or_reserved");
    let value = 0;
    for (const byte of take(width)) value = value * 256 + byte;
    if (!Number.isSafeInteger(value)) throw new CborError("integer_range");
    return value;
  };
  const readItem = (): CborValue => {
    const initial = take(1)[0]!;
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) return undefined;
      throw new CborError("simple_value");
    }
    const argument = readArgument(info);
    switch (major) {
      case 0: return argument;
      case 1: return -1 - argument;
      case 2: return take(argument);
      case 3: return new TextDecoder("utf-8", { fatal: true }).decode(take(argument));
      case 4: {
        // Grown as items parse, never sized from the declared length: each
        // item takes at least one byte, so a short input ends the loop.
        const items: CborValue[] = [];
        for (let index = 0; index < argument; index += 1) items.push(readItem());
        return items;
      }
      case 5: {
        const map = new Map<CborValue, CborValue>();
        for (let index = 0; index < argument; index += 1) {
          const key = readItem();
          map.set(key, readItem());
        }
        return map;
      }
      default: throw new CborError("tag");
    }
  };
  const value = readItem();
  if (offset !== bytes.length) throw new CborError("trailing");
  return value;
}

// ---------------------------------------------------------------------------
// App Attest

export type AppleEnvironment = "production" | "development";

const AAGUID: Record<AppleEnvironment, Uint8Array> = {
  development: encoder.encode("appattestdevelop"),
  production: concat(encoder.encode("appattest"), new Uint8Array(7)),
};

function attestationRejected(code: string, message: string, diagnosticCode?: string): ApiError {
  return new ApiError(401, code, message, undefined, diagnosticCode === undefined ? undefined : codeShaped(diagnosticCode));
}

export interface VerifiedAppAttestation {
  keyId: string;
  /** The attested key's EC P-256 point, uncompressed (0x04 ‖ X ‖ Y): what later assertions verify against. */
  publicKey: Uint8Array;
  /** Apple's attestation receipt, unverified: what a later fraud-metric request to Apple sends. */
  receipt: Uint8Array;
}

/**
 * Apple's server-side attestation check, in the order Apple documents it
 * ("Validating apps that connect to your server", Verify the attestation).
 * Each failed step throws a 401 `ApiError` naming that step. The receipt is
 * returned, not validated.
 */
export async function verifyAppAttestation(input: {
  keyId: string;
  object: string;
  clientDataHash: Uint8Array;
  /** `<TEAMID>.<bundleId>`. */
  appId: string;
  environment: AppleEnvironment;
  now?: Date;
  /** PEM. Defaults to Apple App Attestation Root CA. */
  trustedRoot?: string;
}): Promise<VerifiedAppAttestation> {
  let keyIdBytes: Uint8Array;
  let attestation: CborValue;
  try {
    keyIdBytes = base64ToBytes(input.keyId);
  } catch {
    throw attestationRejected("app_attest_key_id_invalid", "The App Attest key identifier is not base64");
  }
  try {
    attestation = decodeCbor(base64ToBytes(input.object));
  } catch (error) {
    throw attestationRejected("app_attest_object_invalid", "The App Attest attestation could not be read",
      error instanceof CborError ? `cbor_${error.message}` : "base64");
  }
  if (!(attestation instanceof Map)) throw attestationRejected("app_attest_object_invalid", "The App Attest attestation is not a map", "root");
  if (attestation.get("fmt") !== "apple-appattest") {
    throw attestationRejected("app_attest_format_unsupported", "The attestation is not an App Attest attestation", "fmt");
  }
  const statement = attestation.get("attStmt");
  const authData = attestation.get("authData");
  if (!(statement instanceof Map)) throw attestationRejected("app_attest_object_invalid", "The attestation statement is missing", "attStmt");
  if (!(authData instanceof Uint8Array)) throw attestationRejected("app_attest_object_invalid", "The authenticator data is missing", "authData");
  const x5c = statement.get("x5c");
  const receipt = statement.get("receipt");
  if (!Array.isArray(x5c) || !x5c.every((entry): entry is Uint8Array => entry instanceof Uint8Array)) {
    throw attestationRejected("app_attest_object_invalid", "The attestation certificates are missing", "attStmt.x5c");
  }
  if (!(receipt instanceof Uint8Array)) throw attestationRejected("app_attest_object_invalid", "The attestation receipt is missing", "attStmt.receipt");

  // 1. The certificate chain, leaf and intermediate, up to Apple's App Attestation root.
  const verified = await verifyCertificateChain(x5c, input.trustedRoot ?? APPLE_APP_ATTESTATION_ROOT_CA_PEM, input.now ?? new Date());
  if (!verified.ok) throw attestationRejected("app_attest_chain_invalid", "The attestation certificate chain is not Apple's", verified.reason);
  const credential = verified.chain[0]!;

  // 2–4. nonce = SHA256(authData ‖ clientDataHash) must be the credential certificate's nonce extension.
  const nonce = await sha256Bytes(concat(authData, input.clientDataHash));
  const extension = credential.extensions.get(OID_APP_ATTEST_NONCE);
  if (!extension) throw attestationRejected("app_attest_nonce_missing", "The attestation certificate carries no nonce");
  let certifiedNonce: Uint8Array;
  try {
    // Sequence { [1] EXPLICIT OCTET STRING nonce }
    const sequence = expectTag(readTlv(extension, 0), 0x30);
    const tagged = expectTag(derChildren(extension, sequence)[0], 0xa1);
    certifiedNonce = derContent(extension, expectTag(derChildren(extension, tagged)[0], 0x04));
  } catch {
    throw attestationRejected("app_attest_nonce_missing", "The attestation certificate's nonce could not be read", "nonce_extension");
  }
  if (!bytesEqual(nonce, certifiedNonce)) throw attestationRejected("app_attest_nonce_mismatch", "The attestation was made for other client data");

  // 5. The key identifier is the SHA-256 of the credential's public key.
  const publicKey = credential.publicKeyPoint;
  if (credential.curve.name !== "P-256" || !bytesEqual(await sha256Bytes(publicKey), keyIdBytes)) {
    throw attestationRejected("app_attest_key_id_mismatch", "The attested key is not the key identified");
  }

  // authenticatorData: rpIdHash(32) flags(1) signCount(4) aaguid(16) credentialIdLength(2) credentialId(L) …
  if (authData.length < 55) throw attestationRejected("app_attest_object_invalid", "The authenticator data is truncated", "authData");
  const credentialIdLength = authData[53]! * 256 + authData[54]!;
  if (authData.length < 55 + credentialIdLength) throw attestationRejected("app_attest_object_invalid", "The authenticator data is truncated", "authData");

  // 6. The relying party is this app.
  if (!bytesEqual(authData.subarray(0, 32), await sha256Bytes(encoder.encode(input.appId)))) {
    throw attestationRejected("app_attest_app_id_mismatch", "The attestation was made for another app");
  }
  // 7. A fresh key has signed nothing.
  const counter = ((authData[33]! << 24) >>> 0) + (authData[34]! << 16) + (authData[35]! << 8) + authData[36]!;
  if (counter !== 0) throw attestationRejected("app_attest_counter_nonzero", "The attested key has already been used");
  // 8. The environment the key was made in.
  if (!bytesEqual(authData.subarray(37, 53), AAGUID[input.environment])) {
    throw attestationRejected("app_attest_environment_mismatch", "The attestation was made in another App Attest environment", input.environment);
  }
  // 9. The credential is the key identified.
  if (!bytesEqual(authData.subarray(55, 55 + credentialIdLength), keyIdBytes)) {
    throw attestationRejected("app_attest_credential_id_mismatch", "The attested credential is not the key identified");
  }
  return { keyId: input.keyId, publicKey: new Uint8Array(publicKey), receipt: new Uint8Array(receipt) };
}

// ---------------------------------------------------------------------------
// DeviceCheck two bits

export interface DeviceCheckConfig {
  teamId: string;
  /** The key identifier of the `.p8` DeviceCheck key. */
  keyId: string;
  /** The `.p8` key, PKCS #8 PEM. */
  privateKey: string;
  environment: AppleEnvironment;
}

export type DeviceCheckBits = { bit0: boolean; bit1: boolean; lastUpdateTime?: string } | { unset: true };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const DEVICE_CHECK_HOSTS: Record<AppleEnvironment, string> = {
  production: "https://api.devicecheck.apple.com",
  development: "https://api.development.devicecheck.apple.com",
};
/** Apple's 200 answer for a device whose bits were never set. */
const DEVICE_CHECK_UNSET = "Failed to find bit state";

const DeviceCheckQueryResponseSchema = z.object({
  bit0: z.boolean(),
  bit1: z.boolean(),
  last_update_time: z.string().optional(),
});

async function deviceCheckRequest(
  config: DeviceCheckConfig,
  path: "/v1/query_two_bits" | "/v1/update_two_bits",
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<string> {
  let key: CryptoKey;
  try {
    key = await importPKCS8(config.privateKey, "ES256");
  } catch {
    throw new ApiError(503, "device_check_key_invalid", "DeviceCheck is not configured correctly");
  }
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt()
    .sign(key);
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(`${DEVICE_CHECK_HOSTS[config.environment]}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, transaction_id: crypto.randomUUID(), timestamp: Date.now() }),
    });
    text = await response.text();
  } catch {
    // DNS, a reset or a dropped body: Apple was not reached, which is no proof either way.
    throw new ApiError(502, "device_check_request_failed", "Apple DeviceCheck did not answer", undefined, "fetch_failed");
  }
  if (!response.ok) {
    // Apple answers 400 for a device token it does not recognize — the proof
    // failed — and 401/403/5xx for a fault on Rally's or Apple's side. The
    // body is Apple's prose and stays out of the code.
    if (response.status === 400) {
      throw new ApiError(401, "device_check_token_rejected", "Apple did not accept the DeviceCheck token", undefined, "http_400");
    }
    throw new ApiError(502, "device_check_request_failed", "Apple DeviceCheck did not answer", undefined, codeShaped(`http_${response.status}`));
  }
  return text;
}

/** Reads the device's two DeviceCheck bits; `{ unset: true }` when Apple has never stored any. */
export async function queryDeviceCheckBits(
  config: DeviceCheckConfig,
  deviceToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<DeviceCheckBits> {
  const text = await deviceCheckRequest(config, "/v1/query_two_bits", { device_token: deviceToken }, fetchImpl);
  if (text.trim() === DEVICE_CHECK_UNSET) return { unset: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(502, "device_check_response_invalid", "Apple DeviceCheck answered unreadably", undefined, "device_check_query_not_json");
  }
  const result = DeviceCheckQueryResponseSchema.safeParse(parsed);
  if (!result.success) {
    throw new ApiError(502, "device_check_response_invalid", "Apple DeviceCheck answered unreadably", undefined,
      zodDiagnosticCode(result.error, "device_check_query") ?? undefined);
  }
  return {
    bit0: result.data.bit0,
    bit1: result.data.bit1,
    ...(result.data.last_update_time === undefined ? {} : { lastUpdateTime: result.data.last_update_time }),
  };
}

/** Stores the device's two DeviceCheck bits. */
export async function setDeviceCheckBits(
  config: DeviceCheckConfig,
  deviceToken: string,
  bits: { bit0: boolean; bit1: boolean },
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  await deviceCheckRequest(config, "/v1/update_two_bits", { device_token: deviceToken, bit0: bits.bit0, bit1: bits.bit1 }, fetchImpl);
}

// ---------------------------------------------------------------------------
// StoreKit AppTransaction

const AppTransactionPayloadSchema = z.object({
  bundleId: z.string(),
  /** iOS 18.4 and later. */
  appTransactionId: z.string().optional(),
  /** `Production`, `Sandbox` or `Xcode`. */
  receiptType: z.string(),
  originalPurchaseDate: z.number().optional(),
});

export interface VerifiedAppTransaction {
  /** Null before iOS 18.4, which is when StoreKit started including it. */
  appTransactionId: string | null;
  bundleId: string;
  /** The payload's `receiptType`: `Production`, `Sandbox` or `Xcode`. */
  environment: string;
  /** Milliseconds since the epoch. */
  originalPurchaseDate?: number;
}

function transactionRejected(code: string, message: string, diagnosticCode?: string): ApiError {
  return new ApiError(401, code, message, undefined, diagnosticCode === undefined ? undefined : codeShaped(diagnosticCode));
}

/**
 * Verifies StoreKit's `AppTransaction.shared.jwsRepresentation`: its `x5c`
 * chain up to Apple Root CA - G3 with Apple's App Store signing markers on the
 * leaf and intermediate, its ES256 signature by that leaf, and its bundle.
 */
export async function verifyAppTransaction(input: {
  jws: string;
  bundleId: string;
  now?: Date;
  /** PEM. Defaults to Apple Root CA - G3. */
  trustedRoot?: string;
}): Promise<VerifiedAppTransaction> {
  let x5c: unknown;
  try {
    const header = decodeProtectedHeader(input.jws);
    if (header.alg !== "ES256") throw transactionRejected("app_transaction_invalid", "The app transaction is not ES256-signed", "alg");
    x5c = header.x5c;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw transactionRejected("app_transaction_invalid", "The app transaction could not be read", "protected_header");
  }
  if (!Array.isArray(x5c) || x5c.length === 0 || !x5c.every((entry) => typeof entry === "string")) {
    throw transactionRejected("app_transaction_invalid", "The app transaction carries no certificate chain", "x5c");
  }
  let chainDer: Uint8Array[];
  try {
    chainDer = x5c.map((entry: string) => base64ToBytes(entry));
  } catch {
    throw transactionRejected("app_transaction_invalid", "The app transaction's certificates are not base64", "x5c");
  }
  const verified = await verifyCertificateChain(chainDer, input.trustedRoot ?? APPLE_ROOT_CA_G3_PEM, input.now ?? new Date());
  if (!verified.ok) throw transactionRejected("app_transaction_chain_invalid", "The app transaction's certificate chain is not Apple's", verified.reason);
  const [leaf, intermediate] = verified.chain;
  // Root CA - G3 anchors much more than the App Store; these two markers are
  // what Apple's own App Store Server Library checks to confine it.
  if (!leaf!.extensions.has(OID_APP_STORE_RECEIPT_SIGNING)) {
    throw transactionRejected("app_transaction_chain_invalid", "The app transaction is not signed by the App Store", "leaf_marker_missing");
  }
  if (verified.chain.length !== 2 || !intermediate!.extensions.has(OID_APPLE_WWDR_INTERMEDIATE)) {
    throw transactionRejected("app_transaction_chain_invalid", "The app transaction is not signed by the App Store", "intermediate_marker_missing");
  }

  let payloadBytes: Uint8Array;
  try {
    ({ payload: payloadBytes } = await compactVerify(input.jws, await importEcKey(leaf!), { algorithms: ["ES256"] }));
  } catch {
    throw transactionRejected("app_transaction_signature_invalid", "The app transaction's signature does not verify");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    throw transactionRejected("app_transaction_invalid", "The app transaction's payload is not JSON", "payload");
  }
  const result = AppTransactionPayloadSchema.safeParse(payload);
  if (!result.success) {
    throw transactionRejected("app_transaction_invalid", "The app transaction's payload is incomplete",
      zodDiagnosticCode(result.error, "app_transaction") ?? undefined);
  }
  if (result.data.bundleId !== input.bundleId) {
    throw transactionRejected("app_transaction_bundle_mismatch", "The app transaction belongs to another app");
  }
  return {
    appTransactionId: result.data.appTransactionId ?? null,
    bundleId: result.data.bundleId,
    environment: result.data.receiptType,
    ...(result.data.originalPurchaseDate === undefined ? {} : { originalPurchaseDate: result.data.originalPurchaseDate }),
  };
}

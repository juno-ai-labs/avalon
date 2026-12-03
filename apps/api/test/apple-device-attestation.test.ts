import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactSign, decodeProtectedHeader, exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { ApiError } from "../src/lib/api-error";
import {
  queryDeviceCheckBits,
  setDeviceCheckBits,
  verifyAppAttestation,
  verifyAppTransaction,
} from "../src/services/apple-device-attestation";

// Apple's own roots cannot sign anything here, so every test builds a
// throwaway chain of the same shape — a P-384 root and intermediate signing
// with SHA-384, a P-256 leaf — and passes its root as `trustedRoot`. Leaving
// `trustedRoot` out checks the same chain against the embedded Apple root,
// which must refuse it. Nothing here has been checked against an attestation
// a real device produced.

// ---------------------------------------------------------------------------
// DER and CBOR writers, just enough to build the fixtures.

const text = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function lengthBytes(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

const der = (tag: number, ...contents: Uint8Array[]) => {
  const content = concat(...contents);
  return concat(Uint8Array.of(tag), lengthBytes(content.length), content);
};
const seq = (...contents: Uint8Array[]) => der(0x30, ...contents);
const octets = (bytes: Uint8Array) => der(0x04, bytes);
const bits = (bytes: Uint8Array) => der(0x03, Uint8Array.of(0), bytes);
const explicit = (tagNumber: number, content: Uint8Array) => der(0xa0 + tagNumber, content);
const integer = (bytes: Uint8Array) => der(0x02, bytes[0]! & 0x80 ? concat(Uint8Array.of(0), bytes) : bytes);
const utcTime = (date: Date) => der(0x17, text.encode(`${date.toISOString().slice(2, 19).replace(/[-:T]/gu, "")}Z`));

function oid(dotted: string): Uint8Array {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const body: number[] = [first! * 40 + second!];
  for (const arc of rest) {
    const groups = [arc & 0x7f];
    for (let value = Math.floor(arc / 128); value > 0; value = Math.floor(value / 128)) groups.unshift(0x80 | (value & 0x7f));
    body.push(...groups);
  }
  return der(0x06, Uint8Array.from(body));
}

const name = (commonName: string) => seq(der(0x31, seq(oid("2.5.4.3"), der(0x0c, text.encode(commonName)))));

function cbor(value: unknown): Uint8Array {
  const head = (major: number, length: number) => length < 24
    ? Uint8Array.of((major << 5) | length)
    : length < 256 ? Uint8Array.of((major << 5) | 24, length) : Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff);
  if (typeof value === "number") return head(0, value);
  if (typeof value === "string") {
    const bytes = text.encode(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  if (Array.isArray(value)) return concat(head(4, value.length), ...value.map(cbor));
  const entries = Object.entries(value as Record<string, unknown>);
  return concat(head(5, entries.length), ...entries.flatMap(([key, entry]) => [cbor(key), cbor(entry)]));
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));

// ---------------------------------------------------------------------------
// Certificates

type CurveName = "P-256" | "P-384";
const ecKey = (namedCurve: CurveName) =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;

interface Issued { der: Uint8Array; keys: CryptoKeyPair; commonName: string }

const notBefore = new Date("2026-01-01T00:00:00Z");
const notAfter = new Date("2027-01-01T00:00:00Z");
const now = new Date("2026-06-01T00:00:00Z");

/** The CA (or, without one, a self-signed root) issues a certificate for `keys`. */
async function issue(input: {
  commonName: string;
  keys: CryptoKeyPair;
  issuer?: Issued;
  ca: boolean;
  extensions?: Array<[string, Uint8Array]>;
}): Promise<Issued> {
  const signer = input.issuer?.keys ?? input.keys;
  const signerCurve = (signer.privateKey.algorithm as EcKeyAlgorithm).namedCurve as CurveName;
  const hash = signerCurve === "P-384" ? "SHA-384" : "SHA-256";
  const algorithm = seq(oid(hash === "SHA-384" ? "1.2.840.10045.4.3.3" : "1.2.840.10045.4.3.2"));
  const extensions = [
    seq(oid("2.5.29.19"), der(0x01, Uint8Array.of(0xff)), octets(input.ca ? seq(der(0x01, Uint8Array.of(0xff))) : seq())),
    ...(input.extensions ?? []).map(([id, value]) => seq(oid(id), octets(value))),
  ];
  const tbs = seq(
    explicit(0, integer(Uint8Array.of(2))),
    integer(crypto.getRandomValues(new Uint8Array(8))),
    algorithm,
    name(input.issuer?.commonName ?? input.commonName),
    seq(utcTime(notBefore), utcTime(notAfter)),
    name(input.commonName),
    new Uint8Array(await crypto.subtle.exportKey("spki", input.keys.publicKey)),
    explicit(3, seq(...extensions)),
  );
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash }, signer.privateKey, tbs));
  const half = raw.length / 2;
  const trim = (part: Uint8Array) => {
    let index = 0;
    while (index < part.length - 1 && part[index] === 0) index += 1;
    return part.subarray(index);
  };
  const signature = seq(integer(trim(raw.subarray(0, half))), integer(trim(raw.subarray(half))));
  return { der: seq(tbs, algorithm, bits(signature)), keys: input.keys, commonName: input.commonName };
}

const pem = (certificate: Issued) =>
  `-----BEGIN CERTIFICATE-----\n${base64(certificate.der).replace(/(.{64})/gu, "$1\n")}\n-----END CERTIFICATE-----\n`;

async function caPair(prefix: string, intermediateExtensions: Array<[string, Uint8Array]> = []) {
  const root = await issue({ commonName: `${prefix} Root`, keys: await ecKey("P-384"), ca: true });
  const intermediate = await issue({ commonName: `${prefix} Intermediate`, keys: await ecKey("P-384"), issuer: root, ca: true, extensions: intermediateExtensions });
  return { root, intermediate };
}

// ---------------------------------------------------------------------------
// App Attest

const appId = "ABCDE12345.com.juno.rally";
const clientDataHash = await sha256(text.encode("rally.mobile-device.v1\nsecret\n\n"));
const AAGUID_DEVELOPMENT = text.encode("appattestdevelop");
const AAGUID_PRODUCTION = concat(text.encode("appattest"), new Uint8Array(7));
const attestCas = await caPair("Test App Attestation");

async function attestation(overrides: {
  aaguid?: Uint8Array;
  rpId?: string;
  counter?: number;
  cas?: { root: Issued; intermediate: Issued };
  credentialId?: Uint8Array;
  /** Who signs the leaf, when not the intermediate; and what sits between them in `x5c`. */
  leafIssuer?: Issued;
  between?: Issued[];
} = {}) {
  const cas = overrides.cas ?? attestCas;
  const keys = await ecKey("P-256");
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const keyId = await sha256(point);
  const credentialId = overrides.credentialId ?? keyId;
  const counter = overrides.counter ?? 0;
  const authData = concat(
    await sha256(text.encode(overrides.rpId ?? appId)),
    Uint8Array.of(0x40),
    Uint8Array.of(counter >>> 24, (counter >> 16) & 0xff, (counter >> 8) & 0xff, counter & 0xff),
    overrides.aaguid ?? AAGUID_DEVELOPMENT,
    Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff),
    credentialId,
    // The COSE key; nothing reads it.
    Uint8Array.of(0xa0),
  );
  const nonce = await sha256(concat(authData, clientDataHash));
  const leaf = await issue({
    commonName: "credential", keys, issuer: overrides.leafIssuer ?? cas.intermediate, ca: false,
    extensions: [["1.2.840.113635.100.8.2", seq(explicit(1, octets(nonce)))]],
  });
  const object = cbor({
    fmt: "apple-appattest",
    attStmt: { x5c: [leaf.der, ...(overrides.between ?? []).map((certificate) => certificate.der), cas.intermediate.der], receipt: text.encode("receipt") },
    authData,
  });
  return { keyId: base64(keyId), object: base64(object), point };
}

async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ApiError);
  const { status, code, diagnosticCode } = error as ApiError;
  return { status, code, diagnosticCode };
}

const verifyInput = async (attested: { keyId: string; object: string }) => ({
  ...attested, clientDataHash, appId, environment: "development" as const, now, trustedRoot: pem(attestCas.root),
});

describe("verifyAppAttestation", () => {
  it("accepts a development attestation and returns the attested key", async () => {
    const attested = await attestation();
    const verified = await verifyAppAttestation(await verifyInput(attested));
    expect(verified.keyId).toBe(attested.keyId);
    expect(verified.publicKey).toEqual(attested.point);
    expect(new TextDecoder().decode(verified.receipt)).toBe("receipt");
  });

  it("accepts a production attestation in production", async () => {
    const attested = await attestation({ aaguid: AAGUID_PRODUCTION });
    const verified = await verifyAppAttestation({ ...(await verifyInput(attested)), environment: "production" });
    expect(verified.keyId).toBe(attested.keyId);
  });

  it("refuses an attestation made for other client data", async () => {
    const input = await verifyInput(await attestation());
    expect(await rejection(verifyAppAttestation({ ...input, clientDataHash: await sha256(text.encode("other")) })))
      .toEqual({ status: 401, code: "app_attest_nonce_mismatch", diagnosticCode: undefined });
  });

  it("refuses an attestation made for another app", async () => {
    const input = await verifyInput(await attestation({ rpId: "ABCDE12345.com.example.other" }));
    expect(await rejection(verifyAppAttestation(input)))
      .toEqual({ status: 401, code: "app_attest_app_id_mismatch", diagnosticCode: undefined });
  });

  it("refuses a development key where production is required, and the reverse", async () => {
    const development = await verifyInput(await attestation());
    expect(await rejection(verifyAppAttestation({ ...development, environment: "production" })))
      .toEqual({ status: 401, code: "app_attest_environment_mismatch", diagnosticCode: "production" });
    const production = await verifyInput(await attestation({ aaguid: AAGUID_PRODUCTION }));
    expect(await rejection(verifyAppAttestation(production)))
      .toEqual({ status: 401, code: "app_attest_environment_mismatch", diagnosticCode: "development" });
  });

  it("refuses a key identifier that is not the attested key's", async () => {
    const input = await verifyInput(await attestation());
    expect(await rejection(verifyAppAttestation({ ...input, keyId: base64(new Uint8Array(32).fill(7)) })))
      .toEqual({ status: 401, code: "app_attest_key_id_mismatch", diagnosticCode: undefined });
  });

  it("refuses a credential id that is not the key identifier", async () => {
    const input = await verifyInput(await attestation({ credentialId: new Uint8Array(32).fill(9) }));
    expect(await rejection(verifyAppAttestation(input)))
      .toEqual({ status: 401, code: "app_attest_credential_id_mismatch", diagnosticCode: undefined });
  });

  it("refuses a key that has already signed", async () => {
    const input = await verifyInput(await attestation({ counter: 1 }));
    expect(await rejection(verifyAppAttestation(input)))
      .toEqual({ status: 401, code: "app_attest_counter_nonzero", diagnosticCode: undefined });
  });

  it("refuses a chain from another root, including against the embedded Apple root", async () => {
    const forged = await verifyInput(await attestation({ cas: await caPair("Forged") }));
    expect(await rejection(verifyAppAttestation(forged)))
      .toEqual({ status: 401, code: "app_attest_chain_invalid", diagnosticCode: "untrusted_root" });
    const againstApple: Partial<Awaited<ReturnType<typeof verifyInput>>> = await verifyInput(await attestation());
    delete againstApple.trustedRoot;
    expect(await rejection(verifyAppAttestation(againstApple as Awaited<ReturnType<typeof verifyInput>>)))
      .toEqual({ status: 401, code: "app_attest_chain_invalid", diagnosticCode: "untrusted_root" });
  });

  it("refuses a leaf beside Apple's intermediate that the intermediate did not sign", async () => {
    // The intermediate is public; a leaf naming it as issuer, signed by another key, is a forgery.
    const impostor = { ...attestCas.intermediate, keys: await ecKey("P-384") };
    expect(await rejection(verifyAppAttestation(await verifyInput(await attestation({ leafIssuer: impostor })))))
      .toEqual({ status: 401, code: "app_attest_chain_invalid", diagnosticCode: "certificate_0_signature_invalid" });
  });

  it("refuses a leaf signed by a certificate that is not a CA", async () => {
    const notCa = await issue({ commonName: "Ordinary", keys: await ecKey("P-256"), issuer: attestCas.intermediate, ca: false });
    expect(await rejection(verifyAppAttestation(await verifyInput(await attestation({ leafIssuer: notCa, between: [notCa] })))))
      .toEqual({ status: 401, code: "app_attest_chain_invalid", diagnosticCode: "certificate_1_not_ca" });
  });

  it("refuses a chain outside its validity", async () => {
    const input = await verifyInput(await attestation());
    expect(await rejection(verifyAppAttestation({ ...input, now: new Date("2027-02-01T00:00:00Z") })))
      .toEqual({ status: 401, code: "app_attest_chain_invalid", diagnosticCode: "certificate_0_expired" });
  });

  it("names the field an unreadable attestation is missing", async () => {
    const input = await verifyInput(await attestation());
    const object = base64(cbor({ fmt: "apple-appattest", attStmt: { receipt: text.encode("r") }, authData: new Uint8Array(40) }));
    expect(await rejection(verifyAppAttestation({ ...input, object })))
      .toEqual({ status: 401, code: "app_attest_object_invalid", diagnosticCode: "attStmt.x5c" });
    const packed = base64(cbor({ fmt: "packed", attStmt: {}, authData: new Uint8Array(40) }));
    expect(await rejection(verifyAppAttestation({ ...input, object: packed })))
      .toEqual({ status: 401, code: "app_attest_format_unsupported", diagnosticCode: "fmt" });
  });

  it("refuses an attestation that declares more items than it holds", async () => {
    const input = await verifyInput(await attestation());
    // An array header claiming 2^53 - 1 items, followed by nothing.
    const object = base64(new Uint8Array([0x9b, 0x00, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    expect(await rejection(verifyAppAttestation({ ...input, object })))
      .toMatchObject({ status: 401, diagnosticCode: "cbor_truncated" });
  });
});

// ---------------------------------------------------------------------------
// DeviceCheck

const deviceCheckKeys = await generateKeyPair("ES256", { extractable: true });
const deviceCheckConfig = {
  teamId: "ABCDE12345",
  keyId: "DCKEY12345",
  privateKey: await exportPKCS8(deviceCheckKeys.privateKey),
  environment: "development" as const,
};

function fakeFetch(response: () => Response) {
  const calls: Array<{ url: string; authorization: string; body: Record<string, unknown> }> = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({
      url,
      authorization: new Headers(init.headers).get("authorization") ?? "",
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    });
    return response();
  };
  return { calls, fetchImpl };
}

describe("DeviceCheck two bits", () => {
  afterEach(() => vi.useRealTimers());

  it("queries the development host with a signed token and reads the bits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    const { calls, fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ bit0: true, bit1: false, last_update_time: "2026-05" })));
    expect(await queryDeviceCheckBits(deviceCheckConfig, "device-token", fetchImpl))
      .toEqual({ bit0: true, bit1: false, lastUpdateTime: "2026-05" });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.url).toBe("https://api.development.devicecheck.apple.com/v1/query_two_bits");
    expect(call!.body).toEqual({ device_token: "device-token", transaction_id: expect.stringMatching(/^[0-9a-f-]{36}$/u), timestamp: 1780315200000 });
    const token = call!.authorization.replace(/^Bearer /u, "");
    expect(decodeProtectedHeader(token)).toEqual({ alg: "ES256", kid: "DCKEY12345" });
    const { payload } = await jwtVerify(token, deviceCheckKeys.publicKey);
    expect(payload).toEqual({ iss: "ABCDE12345", iat: 1780315200 });
  });

  it("reads Apple's never-set answer as unset", async () => {
    const { fetchImpl } = fakeFetch(() => new Response("Failed to find bit state", { status: 200 }));
    expect(await queryDeviceCheckBits(deviceCheckConfig, "device-token", fetchImpl)).toEqual({ unset: true });
  });

  it("updates the bits on the production host", async () => {
    const { calls, fetchImpl } = fakeFetch(() => new Response(null, { status: 200 }));
    await setDeviceCheckBits({ ...deviceCheckConfig, environment: "production" }, "device-token", { bit0: false, bit1: true }, fetchImpl);
    expect(calls.map(({ url, body }) => ({ url, device_token: body.device_token, bit0: body.bit0, bit1: body.bit1 }))).toEqual([
      { url: "https://api.devicecheck.apple.com/v1/update_two_bits", device_token: "device-token", bit0: false, bit1: true },
    ]);
  });

  it("names the status Apple refused with", async () => {
    const unavailable = fakeFetch(() => new Response("Service Unavailable", { status: 503 }));
    expect(await rejection(queryDeviceCheckBits(deviceCheckConfig, "device-token", unavailable.fetchImpl)))
      .toEqual({ status: 502, code: "device_check_request_failed", diagnosticCode: "http_503" });
    const badToken = fakeFetch(() => new Response("Missing or incorrectly formatted device token payload", { status: 400 }));
    expect(await rejection(setDeviceCheckBits(deviceCheckConfig, "device-token", { bit0: true, bit1: true }, badToken.fetchImpl)))
      .toEqual({ status: 401, code: "device_check_token_rejected", diagnosticCode: "http_400" });
  });

  it("names a request that never reached Apple", async () => {
    const unreachable = (() => Promise.reject(new TypeError("network"))) as unknown as typeof fetch;
    expect(await rejection(queryDeviceCheckBits(deviceCheckConfig, "token", unreachable)))
      .toEqual({ status: 502, code: "device_check_request_failed", diagnosticCode: "fetch_failed" });
  });

  it("names the field of a query answer it cannot read", async () => {
    const { fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ bit0: "yes", bit1: false })));
    expect(await rejection(queryDeviceCheckBits(deviceCheckConfig, "device-token", fetchImpl)))
      .toEqual({ status: 502, code: "device_check_response_invalid", diagnosticCode: "device_check_query_invalid:bit0:invalid_type" });
  });
});

// ---------------------------------------------------------------------------
// AppTransaction

const NULL_VALUE = Uint8Array.of(0x05, 0x00);
const storeCas = await caPair("Test Store", [["1.2.840.113635.100.6.2.1", NULL_VALUE]]);

async function appTransaction(payload: Record<string, unknown>, cas = storeCas,
  options: { leafMarker?: boolean; between?: Issued; alg?: "ES256" | "ES384" } = {}) {
  const keys = await ecKey(options.alg === "ES384" ? "P-384" : "P-256");
  const leaf = await issue({
    commonName: "Test StoreKit Signing", keys, issuer: options.between ?? cas.intermediate, ca: false,
    extensions: options.leafMarker === false ? [] : [["1.2.840.113635.100.6.11.1", NULL_VALUE]],
  });
  const chain = [leaf, ...(options.between ? [options.between] : []), cas.intermediate, cas.root];
  return new CompactSign(text.encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: options.alg ?? "ES256", x5c: chain.map((certificate) => base64(certificate.der)) })
    .sign(keys.privateKey);
}

const transactionPayload = {
  appTransactionId: "704289572311347985",
  bundleId: "com.juno.rally",
  receiptType: "Sandbox",
  originalPurchaseDate: 1780000000000,
  originalApplicationVersion: "1",
};

describe("verifyAppTransaction", () => {
  it("accepts a transaction signed under the trusted root", async () => {
    const jws = await appTransaction(transactionPayload);
    expect(await verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })).toEqual({
      appTransactionId: "704289572311347985",
      bundleId: "com.juno.rally",
      environment: "Sandbox",
      originalPurchaseDate: 1780000000000,
    });
  });

  it("answers a null transaction id before iOS 18.4", async () => {
    const older: Record<string, unknown> = { ...transactionPayload };
    delete older.appTransactionId;
    const jws = await appTransaction(older);
    expect(await verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })).toEqual({
      appTransactionId: null,
      bundleId: "com.juno.rally",
      environment: "Sandbox",
      originalPurchaseDate: 1780000000000,
    });
  });

  it("refuses another app's transaction", async () => {
    const jws = await appTransaction(transactionPayload);
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.example.other", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_bundle_mismatch", diagnosticCode: undefined });
  });

  it("refuses a chain from another root, including against the embedded Apple root", async () => {
    const forged = await appTransaction(transactionPayload, await caPair("Forged Store", [["1.2.840.113635.100.6.2.1", NULL_VALUE]]));
    expect(await rejection(verifyAppTransaction({ jws: forged, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_chain_invalid", diagnosticCode: "untrusted_root" });
    const jws = await appTransaction(transactionPayload);
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.juno.rally", now })))
      .toEqual({ status: 401, code: "app_transaction_chain_invalid", diagnosticCode: "untrusted_root" });
  });

  it("refuses an intermediate without Apple's developer-relations marker", async () => {
    const unmarked = await caPair("Unmarked Store");
    const jws = await appTransaction(transactionPayload, unmarked);
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(unmarked.root) })))
      .toEqual({ status: 401, code: "app_transaction_chain_invalid", diagnosticCode: "intermediate_marker_missing" });
  });

  it("refuses a leaf without the App Store's signing marker", async () => {
    const jws = await appTransaction(transactionPayload, storeCas, { leafMarker: false });
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_chain_invalid", diagnosticCode: "leaf_marker_missing" });
  });

  it("refuses a longer chain, even of marked CAs, under the root", async () => {
    const between = await issue({ commonName: "Extra CA", keys: await ecKey("P-384"), issuer: storeCas.intermediate, ca: true,
      extensions: [["1.2.840.113635.100.6.2.1", NULL_VALUE]] });
    const jws = await appTransaction(transactionPayload, storeCas, { between });
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_chain_invalid", diagnosticCode: "intermediate_marker_missing" });
  });

  it("refuses a transaction signed with anything but ES256", async () => {
    const jws = await appTransaction(transactionPayload, storeCas, { alg: "ES384" });
    expect(await rejection(verifyAppTransaction({ jws, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_invalid", diagnosticCode: "alg" });
  });

  it("refuses a payload altered after signing", async () => {
    const [header, , signature] = (await appTransaction(transactionPayload)).split(".");
    const altered = Buffer.from(JSON.stringify({ ...transactionPayload, bundleId: "com.juno.rally", receiptType: "Production" })).toString("base64url");
    expect(await rejection(verifyAppTransaction({ jws: `${header}.${altered}.${signature}`, bundleId: "com.juno.rally", now, trustedRoot: pem(storeCas.root) })))
      .toEqual({ status: 401, code: "app_transaction_signature_invalid", diagnosticCode: undefined });
  });
});

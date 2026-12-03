import { CryptoDigestAlgorithm, digest, getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { mobileDeviceClientData, type MobileAppAttestation, type MobileDeviceSignIn } from '@rally/contracts/mobile-device';
import { codeShaped } from '@rally/contracts/zod-diagnostics';
import NativeIntegrity from '../modules/rally-device-integrity/src/RallyDeviceIntegrityModule';
import { recordFailure } from './diagnostics';

/** What Apple could prove about this device, for `MobileDeviceSignIn`. */
export type DeviceProofs = { attestation?: MobileAppAttestation; deviceCheckToken?: string; appTransaction?: string };

const SECRET_KEY = 'rally-device-secret';
// This device only, readable after first unlock: never in an iCloud Keychain
// sync or a backup restored onto another device, and readable while a
// background task runs.
const SECRET_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** A failed proof is left out; the server's policy decides whether that is enough. */
async function attempt<T>(step: string, call: () => Promise<T | null>): Promise<T | undefined> {
  try { return (await call()) ?? undefined; } catch (error: unknown) {
    // Native rejections carry a code-shaped `code` (`app_attest_failed`); the
    // message may hold Apple's own text, so it is not recorded.
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? codeShaped(error.code) : step;
    recordFailure('device_integrity_failed', code);
    return undefined;
  }
}

/**
 * Asks Apple for every proof this device can give. The App Attest client data
 * binds the secret and the other two proofs, so those are gathered first.
 */
export async function collectDeviceProofs(secret: string): Promise<DeviceProofs> {
  const native = NativeIntegrity;
  if (!native) return {};
  const [deviceCheckToken, appTransaction] = await Promise.all([
    attempt('device_check_failed', () => native.deviceCheckToken()),
    attempt('app_transaction_failed', () => native.appTransaction()),
  ]);
  const attestation = await attempt('app_attest_failed', async () => {
    const clientData = new TextEncoder().encode(mobileDeviceClientData({ secret, deviceCheckToken, appTransaction }));
    const hash = await digest(CryptoDigestAlgorithm.SHA256, clientData);
    return native.appAttest(base64(new Uint8Array(hash)));
  });
  return {
    ...(attestation ? { attestation } : {}),
    ...(deviceCheckToken ? { deviceCheckToken } : {}),
    ...(appTransaction ? { appTransaction } : {}),
  };
}

let loading: Promise<{ secret: string; created: boolean }> | null = null;

/** The device's sign-in secret, created (32 random bytes, base64url) on first use. */
export function loadOrCreateDeviceSecret(): Promise<{ secret: string; created: boolean }> {
  // Concurrent callers share one read, so they cannot each create a secret.
  loading ??= (async () => {
    const saved = await SecureStore.getItemAsync(SECRET_KEY, SECRET_OPTIONS);
    if (saved) return { secret: saved, created: false };
    const secret = base64(getRandomBytes(32)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
    await SecureStore.setItemAsync(SECRET_KEY, secret, SECRET_OPTIONS);
    return { secret, created: true };
  })().finally(() => { loading = null; });
  return loading;
}

export async function forgetDeviceSecret(): Promise<void> {
  await SecureStore.deleteItemAsync(SECRET_KEY, SECRET_OPTIONS);
}

/** Set once this device signs in to a real account, or its unclaimed account was claimed or refused: it never makes another. */
const RETIRED_KEY = 'rally-device-account-retired';

/**
 * What to send `POST /browser/mobile/device`, or null when this device makes no
 * unclaimed account and the person signs in instead (`docs/unclaimed-accounts.md`).
 * The secret goes alone first, so a restore, or a deployment that makes no
 * accounts, never waits on Apple. Proofs are gathered only when the server
 * asks for them (`forceProofs`); a device that can give none answers null.
 */
export async function deviceSignInRequest(forceProofs = false): Promise<MobileDeviceSignIn | null> {
  const [saved, retired] = await Promise.all([
    SecureStore.getItemAsync(SECRET_KEY, SECRET_OPTIONS),
    SecureStore.getItemAsync(RETIRED_KEY, SECRET_OPTIONS),
  ]);
  if (!saved && retired) return null;
  const { secret } = await loadOrCreateDeviceSecret();
  if (!forceProofs) return { secret };
  const proofs = await collectDeviceProofs(secret);
  return proofs.attestation ? { secret, ...proofs } : null;
}

let signedInMarked = false;

/**
 * A real account signed in on this device: it never makes a new unclaimed
 * account. A secret it already holds is kept, because its account may still
 * hold work that only that secret reaches; a claim, a switch or a refusal
 * drops it (`retireDeviceAccount`).
 */
export async function markSignedInDevice(): Promise<void> {
  if (signedInMarked) return;
  signedInMarked = true;
  await SecureStore.setItemAsync(RETIRED_KEY, '1', SECRET_OPTIONS);
}

/** After a claim, a switch or a refusal: drop the secret, and make no account on this device again. */
export async function retireDeviceAccount(): Promise<void> {
  await SecureStore.setItemAsync(RETIRED_KEY, '1', SECRET_OPTIONS);
  await forgetDeviceSecret();
}

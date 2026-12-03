import { CryptoDigestAlgorithm, digest, getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { mobileDeviceClientData, type MobileAppAttestation } from '@rally/contracts/mobile-device';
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

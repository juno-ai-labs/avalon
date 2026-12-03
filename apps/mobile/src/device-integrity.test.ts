import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ appAttest: vi.fn(), deviceCheckToken: vi.fn(), appTransaction: vi.fn() }));
const keychain = vi.hoisted(() => new Map<string, { value: string; options: unknown }>());
const randomBytes = vi.hoisted(() => ({ next: new Uint8Array(32) }));

vi.mock('../modules/rally-device-integrity/src/RallyDeviceIntegrityModule', () => ({ default: native }));
vi.mock('./diagnostics', () => ({ recordFailure: vi.fn() }));
vi.mock('expo-crypto', async () => {
  const { createHash: hash } = await import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    getRandomBytes: (count: number) => randomBytes.next.slice(0, count),
    digest: async (algorithm: string, data: Uint8Array) => {
      if (algorithm !== 'SHA-256') throw new Error(`unexpected ${algorithm}`);
      const bytes = hash('sha256').update(data).digest();
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
});
vi.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after-first-unlock-this-device-only',
  getItemAsync: async (key: string) => keychain.get(key)?.value ?? null,
  setItemAsync: async (key: string, value: string, options: unknown) => { keychain.set(key, { value, options }); },
  deleteItemAsync: async (key: string) => { keychain.delete(key); },
}));

const { collectDeviceProofs, deviceSignInRequest, forgetDeviceSecret, loadOrCreateDeviceSecret, markSignedInDevice, retireDeviceAccount } = await import('./device-integrity');
const { recordFailure } = await import('./diagnostics');

const secret = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const jws = 'eyJhbGciOiJFUzI1NiJ9.eyJidW5kbGVJZCI6ImFpLnJhbGx5d2l0aC5tb2JpbGUifQ.c2ln';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');

beforeEach(() => {
  vi.clearAllMocks();
  keychain.clear();
  native.appAttest.mockResolvedValue({ keyId: 'a2V5', object: 'b2JqZWN0' });
  native.appTransaction.mockResolvedValue(jws);
});

it('attests over the SHA-256 of the client data that binds every gathered proof', async () => {
  native.deviceCheckToken.mockResolvedValue('ZGV2aWNlLWNoZWNr');
  const proofs = await collectDeviceProofs(secret);
  expect(native.appAttest.mock.calls).toEqual([[sha256(`rally.mobile-device.v1\n${secret}\nZGV2aWNlLWNoZWNr\n${jws}`)]]);
  expect(proofs).toEqual({ attestation: { keyId: 'a2V5', object: 'b2JqZWN0' }, deviceCheckToken: 'ZGV2aWNlLWNoZWNr', appTransaction: jws });
});

it('omits a failed DeviceCheck token and hashes its absence', async () => {
  native.deviceCheckToken.mockRejectedValue(Object.assign(new Error('Apple said something'), { code: 'device_check_failed' }));
  const proofs = await collectDeviceProofs(secret);
  expect(native.appAttest.mock.calls).toEqual([[sha256(`rally.mobile-device.v1\n${secret}\n\n${jws}`)]]);
  expect(proofs).toEqual({ attestation: { keyId: 'a2V5', object: 'b2JqZWN0' }, appTransaction: jws });
  expect(vi.mocked(recordFailure).mock.calls).toEqual([['device_integrity_failed', 'device_check_failed']]);
});

it('returns the other proofs when App Attest fails or is unsupported', async () => {
  native.deviceCheckToken.mockResolvedValue(null);
  native.appAttest.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'app_attest_failed' }));
  expect(await collectDeviceProofs(secret)).toEqual({ appTransaction: jws });
  native.appAttest.mockResolvedValueOnce(null);
  expect(await collectDeviceProofs(secret)).toEqual({ appTransaction: jws });
});

it('creates a 43-character base64url secret kept on this device only', async () => {
  randomBytes.next = Uint8Array.from({ length: 32 }, (_, index) => 255 - index * 4);
  expect(await loadOrCreateDeviceSecret()).toEqual({ secret: '__v38-_r5-Pf29fTz8vHw7-7t7Ovq6ejn5uXk4-Lh4M', created: true });
  expect(keychain.get('rally-device-secret')).toEqual({
    value: '__v38-_r5-Pf29fTz8vHw7-7t7Ovq6ejn5uXk4-Lh4M',
    options: { keychainAccessible: 'after-first-unlock-this-device-only' },
  });
});

it('returns an existing secret without creating one, until it is forgotten', async () => {
  keychain.set('rally-device-secret', { value: secret, options: {} });
  expect(await loadOrCreateDeviceSecret()).toEqual({ secret, created: false });
  await forgetDeviceSecret();
  randomBytes.next = Uint8Array.from({ length: 32 }, (_, index) => index);
  expect(await loadOrCreateDeviceSecret()).toEqual({ secret, created: true });
});

it('sends the secret alone, and asks Apple only when the server wants proofs', async () => {
  randomBytes.next = new Uint8Array(32);
  native.deviceCheckToken.mockResolvedValue('ZGV2aWNlLWNoZWNr');
  expect(await deviceSignInRequest()).toEqual({ secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
  expect(native.appAttest).not.toHaveBeenCalled();
  expect(await deviceSignInRequest(true)).toEqual({ secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    attestation: { keyId: 'a2V5', object: 'b2JqZWN0' }, deviceCheckToken: 'ZGV2aWNlLWNoZWNr', appTransaction: jws });
  // A device that cannot attest has nothing more to send: the person signs in.
  native.appAttest.mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'app_attest_unsupported' }));
  expect(await deviceSignInRequest(true)).toBeNull();
});

it('keeps a held secret when a real account signs in, and makes no new one after', async () => {
  const { secret: held } = await loadOrCreateDeviceSecret();
  await markSignedInDevice();
  // Its account may still hold work only this secret reaches.
  expect(await deviceSignInRequest()).toEqual({ secret: held });
  await forgetDeviceSecret();
  expect(await deviceSignInRequest()).toBeNull();
});

it('makes no account again on a device whose account was claimed or refused', async () => {
  await loadOrCreateDeviceSecret();
  await retireDeviceAccount();
  expect(keychain.has('rally-device-secret')).toBe(false);
  expect(keychain.get('rally-device-account-retired')).toEqual({ value: '1', options: { keychainAccessible: 'after-first-unlock-this-device-only' } });
  expect(await deviceSignInRequest()).toBeNull();
  expect(native.appAttest).not.toHaveBeenCalled();
});

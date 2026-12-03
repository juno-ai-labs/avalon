// The development browser preview has no Keychain and no Apple device proofs.
import type { DeviceProofs } from './device-integrity';
export type { DeviceProofs } from './device-integrity';

export const collectDeviceProofs: (secret: string) => Promise<DeviceProofs> = async () => ({});
export async function loadOrCreateDeviceSecret(): Promise<{ secret: string; created: boolean }> {
  throw new Error('device_secret_unavailable');
}
export async function forgetDeviceSecret(): Promise<void> {}
/** The preview makes no unclaimed account: it signs in like the browser. */
export async function deviceSignInRequest(): Promise<null> { return null; }
export async function retireDeviceAccount(): Promise<void> {}

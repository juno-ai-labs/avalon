import { NativeModule, requireOptionalNativeModule } from 'expo';

/**
 * Apple's device-integrity proofs (`ios/RallyDeviceIntegrityModule.swift`).
 * Each resolves null where the device cannot produce that proof, and rejects
 * with a code-shaped `code` (`app_attest_failed`, ...) when Apple's call fails.
 */
declare class RallyDeviceIntegrityModule extends NativeModule {
  /** A fresh App Attest key attested over the base64 SHA-256 client data hash. */
  appAttest(clientDataHashBase64: string): Promise<{ keyId: string; object: string } | null>;
  /** `DCDevice.generateToken`, base64. */
  deviceCheckToken(): Promise<string | null>;
  /** StoreKit `AppTransaction.shared`'s JWS, verified or not; null on failure. */
  appTransaction(): Promise<string | null>;
}
export default requireOptionalNativeModule<RallyDeviceIntegrityModule>('RallyDeviceIntegrity');

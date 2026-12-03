import DeviceCheck
import ExpoModulesCore
import Foundation
import StoreKit

// What Apple can prove about this device and install, for device sign-in
// (`@rally/contracts/mobile-device`). The server verifies every proof; this
// module only asks Apple for them. A proof the device cannot produce resolves
// nil. A failing Apple call rejects with a code-shaped `code` JavaScript can
// record; the Apple error's domain and number go only in the message.
private func integrityFailure(_ code: String, _ error: Error) -> Exception {
  let apple = error as NSError
  return Exception(name: "DeviceIntegrityError", description: "\(code) (\(apple.domain) \(apple.code))", code: code)
}

public class RallyDeviceIntegrityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RallyDeviceIntegrity")

    // A fresh key every call: the server stores each key id once, so a key is
    // never reused for a second attestation or for assertions.
    AsyncFunction("appAttest") { (clientDataHashBase64: String) async throws -> [String: String]? in
      let service = DCAppAttestService.shared
      guard service.isSupported else { return nil }
      guard let clientDataHash = Data(base64Encoded: clientDataHashBase64) else {
        throw Exception(name: "DeviceIntegrityError", description: "client_data_hash_invalid", code: "client_data_hash_invalid")
      }
      let keyId: String
      do { keyId = try await service.generateKey() }
      catch { throw integrityFailure("app_attest_key_failed", error) }
      do {
        let attestation = try await service.attestKey(keyId, clientDataHash: clientDataHash)
        return ["keyId": keyId, "object": attestation.base64EncodedString()]
      } catch { throw integrityFailure("app_attest_failed", error) }
    }

    AsyncFunction("deviceCheckToken") { () async throws -> String? in
      let device = DCDevice.current
      guard device.isSupported else { return nil }
      do { return try await device.generateToken().base64EncodedString() }
      catch { throw integrityFailure("device_check_failed", error) }
    }

    // Verified or not, the JWS goes to the server, which verifies it itself.
    // Unavailable (older OS, no App Store receipt in some development
    // installs) is nil, not a rejection.
    AsyncFunction("appTransaction") { () async -> String? in
      guard #available(iOS 16.0, tvOS 16.0, *) else { return nil }
      do { return try await AppTransaction.shared.jwsRepresentation }
      catch { return nil }
    }
  }
}

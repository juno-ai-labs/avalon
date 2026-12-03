import { bodyLimit } from "hono/body-limit";
import { ApiError } from "../lib/api-error";

export const authBodyLimit = bodyLimit({
  maxSize: 4 * 1024,
  onError: () => {
    throw new ApiError(413, "payload_too_large", "The authentication request body is too large");
  },
});

/**
 * `POST /browser/mobile/device` carries Apple's proofs, which do not fit the
 * limit above: an App Attest attestation (two certificates and a receipt) is
 * about 6 to 9 KiB as base64, and an AppTransaction JWS with its three
 * certificates about 5 to 7 KiB. The schema caps each at 16 KiB; this is two
 * of those. The figure is arithmetic on Apple's formats, not a measured
 * ceiling, and the team's to change (docs/unclaimed-accounts.md).
 */
export const deviceProofBodyLimit = bodyLimit({
  maxSize: 32 * 1024,
  onError: () => {
    throw new ApiError(413, "payload_too_large", "The device sign-in request body is too large");
  },
});

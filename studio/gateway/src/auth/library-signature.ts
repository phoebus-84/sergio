// A signed address of a library file, as the gateway makes and checks it
// (ADR-0071, #221). The recipe is the contracts' (src/library-signature.mjs),
// which a client holding the token follows with Web Crypto; this is the same
// with Node's crypto, synchronous, so a request is checked without awaiting.
// test/library-signature.test.ts holds the two to one another.

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  LIBRARY_SIGNATURE_CLOCK_SLACK_SECONDS,
  LIBRARY_SIGNATURE_CONTEXT,
  LIBRARY_SIGNATURE_MAX_LIFE_SECONDS,
  isLibraryExpiry,
  librarySignatureMessage,
} from "@studio/contracts/src/library-signature.mjs";

/** Why a signature opens nothing: said to the client in `details.reason`. */
export type SignatureRefusal = "SIGNATURE_INVALID" | "SIGNATURE_EXPIRED" | "SIGNATURE_TOO_LONG";

export interface LibrarySigner {
  /** The signature of a canonical path (`canonicalLibraryPath`) until `exp`, Unix seconds. */
  sign(canonicalPath: string, exp: number): string;
  /**
   * Whether `sig` opens `canonicalPath` until `exp` at `now` (Unix seconds):
   * null when it does, else why not. The signature is compared in constant
   * time, and is checked before the time, so a forged one learns nothing of
   * the clock.
   */
  check(canonicalPath: string, exp: string, sig: string, now: number): SignatureRefusal | null;
}

/** A signer keyed with the key derived from `token`; the token itself is kept by nothing here. */
export function createLibrarySigner(token: string): LibrarySigner {
  const key = createHmac("sha256", token).update(LIBRARY_SIGNATURE_CONTEXT).digest();
  const sign = (canonicalPath: string, exp: number | string) =>
    createHmac("sha256", key).update(librarySignatureMessage(canonicalPath, String(exp))).digest("base64url");
  return {
    sign,
    check(canonicalPath, exp, sig, now) {
      if (!isLibraryExpiry(exp)) return "SIGNATURE_INVALID";
      const expected = Buffer.from(sign(canonicalPath, exp));
      const given = Buffer.from(sig);
      // Lengths differ only for a value that is no signature at all; the
      // comparison is still made, against itself, so the time taken does
      // not say which.
      const same = given.length === expected.length ? timingSafeEqual(given, expected) : !timingSafeEqual(expected, expected);
      if (!same) return "SIGNATURE_INVALID";
      const expiry = Number(exp);
      if (expiry <= now) return "SIGNATURE_EXPIRED";
      if (expiry > now + LIBRARY_SIGNATURE_MAX_LIFE_SECONDS + LIBRARY_SIGNATURE_CLOCK_SLACK_SECONDS) return "SIGNATURE_TOO_LONG";
      return null;
    },
  };
}

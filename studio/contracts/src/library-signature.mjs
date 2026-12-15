// ---------------------------------------------------------------------------
// A signed address of a library file (ADR-0071, #221)
// ---------------------------------------------------------------------------
// The gateway serves the library's files under `/library/<path>` only to a
// request that carries a credential. A `<video>`, an `<img>` or an `<audio>`
// cannot send a header, so the credential they carry is a signature in the
// address, for one path and a short time:
//
//   /library/<path>?exp=<unix seconds>&sig=<signature>
//
// This module is the recipe, written once for the gateway that checks a
// signature and for a client that holds the gateway's token and makes one
// itself. It reads no file, imports nothing from Node, and signs with Web
// Crypto: it runs in a browser and in Node ≥ 20 alike.
// ---------------------------------------------------------------------------

/** What the signing key is derived for: the key is HMAC-SHA256(token, this). */
export const LIBRARY_SIGNATURE_CONTEXT = "sergio/library-signature/v1";

/** The prefix every signed path has. */
export const LIBRARY_PREFIX = "/library/";

/** The longest a signature may live, in seconds: its `exp` at most this far from the gateway's clock. */
export const LIBRARY_SIGNATURE_MAX_LIFE_SECONDS = 12 * 60 * 60;

/** How far ahead of the gateway's clock a client's may be, in seconds, before a signature of the longest life is refused. */
export const LIBRARY_SIGNATURE_CLOCK_SLACK_SECONDS = 60;

/** The life the gateway's signing route gives when it is not asked for another, in seconds. */
export const LIBRARY_SIGNATURE_DEFAULT_LIFE_SECONDS = 60 * 60;

/** An `exp`: Unix seconds, a decimal integer without a sign or leading zero. */
const EXPIRY = /^[1-9][0-9]{0,11}$/;

/**
 * The path a signature is made for, from an address's path (what comes before
 * `?`, as sent: percent-encoded), or null when the address names no file the
 * mount could serve.
 *
 * Each segment after `/library/` is percent-decoded once. Refused: a path
 * outside `/library/`, one that holds a `?` or a `#` (an address, not a
 * path: a name with one is written `%3F`, `%23`), no segment, an empty segment (a doubled slash, a
 * trailing slash), `.` or `..` (whether written so or encoded, `%2e%2e`), a
 * segment that does not decode, and one that holds, once decoded, a `/`, a
 * `\` or a NUL. The path signed is `/library/` and the decoded segments
 * joined by `/`: `/library/a%20b.mp4` and `/library/a b.mp4` are one path,
 * `/library/A.mp4` and `/library/a.mp4` two. No other normalisation (of case,
 * of Unicode) is made.
 */
export function canonicalLibraryPath(urlPath) {
  if (typeof urlPath !== "string" || !urlPath.startsWith(LIBRARY_PREFIX) || /[?#]/.test(urlPath)) return null;
  const raw = urlPath.slice(LIBRARY_PREFIX.length).split("/");
  const segments = [];
  for (const part of raw) {
    let segment;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment === "" || segment === "." || segment === ".." || /[/\\\0]/.test(segment)) return null;
    segments.push(segment);
  }
  return LIBRARY_PREFIX + segments.join("/");
}

/** Whether `exp` is written as the recipe writes one. */
export function isLibraryExpiry(exp) {
  return typeof exp === "string" && EXPIRY.test(exp);
}

/** What is signed: the expiry, a line feed, and the path as `canonicalLibraryPath` gives it. */
export function librarySignatureMessage(canonicalPath, exp) {
  return `${exp}\n${canonicalPath}`;
}

const encoder = new TextEncoder();

function base64url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(keyBytes, message) {
  const key = await globalThis.crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(message));
}

/**
 * The signing key, from the gateway's token: HMAC-SHA256 keyed with the
 * token's UTF-8 bytes over LIBRARY_SIGNATURE_CONTEXT. The token itself is
 * never in an address, and a signature tells nothing of it.
 */
export async function librarySigningKey(token) {
  if (typeof token !== "string" || token === "") throw new Error("a library signature needs the gateway's token");
  return new Uint8Array(await hmac(encoder.encode(token), LIBRARY_SIGNATURE_CONTEXT));
}

/**
 * The signature of `urlPath` until `exp` (Unix seconds): base64url, without
 * padding, of HMAC-SHA256 keyed with `librarySigningKey(token)` over
 * `librarySignatureMessage`. Throws when the path is none the mount serves.
 */
export async function signLibraryPath(token, urlPath, exp) {
  const path = canonicalLibraryPath(urlPath);
  if (!path) throw new Error("not a path the library mount serves");
  const expiry = String(exp);
  if (!isLibraryExpiry(expiry)) throw new Error("an expiry is a whole number of Unix seconds");
  return base64url(await hmac(await librarySigningKey(token), librarySignatureMessage(path, expiry)));
}

/**
 * The address of `urlPath` signed until `exp`: the path as given, then
 * `?exp=<exp>&sig=<signature>`.
 */
export async function signedLibraryUrl(token, urlPath, exp) {
  const sig = await signLibraryPath(token, urlPath, exp);
  return `${urlPath}?exp=${String(exp)}&sig=${sig}`;
}

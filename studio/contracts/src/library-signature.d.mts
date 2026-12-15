// Type declarations for a signed address of a library file (ADR-0071, #221).

/** What the signing key is derived for: the key is HMAC-SHA256(token, this). */
export declare const LIBRARY_SIGNATURE_CONTEXT: "sergio/library-signature/v1";

/** The prefix every signed path has. */
export declare const LIBRARY_PREFIX: "/library/";

/** The longest a signature may live, in seconds. */
export declare const LIBRARY_SIGNATURE_MAX_LIFE_SECONDS: number;

/** How far ahead of the gateway's clock a client's may be, in seconds. */
export declare const LIBRARY_SIGNATURE_CLOCK_SLACK_SECONDS: number;

/** The life the gateway's signing route gives when it is not asked for another, in seconds. */
export declare const LIBRARY_SIGNATURE_DEFAULT_LIFE_SECONDS: number;

/** The path a signature is made for, from an address's percent-encoded path, or null when the mount would serve no file there. */
export declare function canonicalLibraryPath(urlPath: string): string | null;

/** Whether `exp` is written as the recipe writes one: Unix seconds, no sign, no leading zero. */
export declare function isLibraryExpiry(exp: unknown): exp is string;

/** What is signed: the expiry, a line feed, and the canonical path. */
export declare function librarySignatureMessage(canonicalPath: string, exp: string): string;

/** The signing key derived from the gateway's token. */
export declare function librarySigningKey(token: string): Promise<Uint8Array>;

/** The signature of `urlPath` until `exp` (Unix seconds), base64url without padding. */
export declare function signLibraryPath(token: string, urlPath: string, exp: number | string): Promise<string>;

/** `urlPath?exp=<exp>&sig=<signature>`. */
export declare function signedLibraryUrl(token: string, urlPath: string, exp: number | string): Promise<string>;

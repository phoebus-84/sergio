/**
 * - `host-refused`: the address, or one it was sent on to, may not be asked;
 * - `too-many-redirects`: more than were allowed, or one to nowhere;
 * - `too-large`: the answer is more than may be read;
 * - `bad-status`: the answer's status is not one HTTP has;
 * - `unresolved`: the host's name did not resolve (`cause` is the resolver's own error).
 */
export type PublicFetchErrorCode = "host-refused" | "too-many-redirects" | "too-large" | "bad-status" | "unresolved";

/** What was refused is said by its host: never what a name resolved to, nor what is asked in an address. */
export class PublicFetchError extends Error {
  constructor(readonly code: PublicFetchErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PublicFetchError";
  }
}

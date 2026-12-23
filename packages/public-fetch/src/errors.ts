/**
 * - `host-refused`: the address, or one it was sent on to, may not be asked;
 * - `too-many-redirects`: more than were allowed, or one to nowhere;
 * - `too-large`: the answer is more than may be read.
 */
export type PublicFetchErrorCode = "host-refused" | "too-many-redirects" | "too-large";

/** What was refused is said by its host: never what a name resolved to, nor what is asked in an address. */
export class PublicFetchError extends Error {
  constructor(readonly code: PublicFetchErrorCode, message: string) {
    super(message);
    this.name = "PublicFetchError";
  }
}

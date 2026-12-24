export type ArchiveErrorCode =
  | "provider-unknown" | "provider-disabled" | "not-found" | "http" | "bad-response"
  | "licence-refused" | "too-small" | "wrong-type" | "too-large" | "no-file"
  /** The address asked, or one it redirected to, is not one that may be asked. */
  | "host-refused";

export class ArchiveError extends Error {
  constructor(readonly code: ArchiveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ArchiveError";
  }
}

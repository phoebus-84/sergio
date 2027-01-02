// Type declarations for the kinds of file a level holds (held-files.mjs).

export type HeldKind = "settings" | "pipeline" | "manifest" | "style" | "template" | "who" | "record" | "spec" | "assets" | "cut" | "journal" | "media";

/** Each kind of file: what it is, where it is kept in its level, and the most bytes it is read for. */
export declare const HELD_FILES: Readonly<Record<HeldKind, { what: string; at: readonly string[]; most: number }>>;
export declare function mostOf(kind: HeldKind): number;
/** How much of a journal is read for an answer. */
export declare const JOURNAL_LONGEST: number;

/** What the file of `kind` at `file` holds, at once: a regular file, opened without waiting, no longer than its kind may be. Throws the system's own error, or one of `code` NOT_A_REGULAR_FILE or FILE_TOO_LARGE. The path is trusted. */
export declare function readHeldSync(kind: HeldKind, file: string): Buffer;
export declare function readHeldTextSync(kind: HeldKind, file: string): string;
/** The same, for code that can wait. */
export declare function readHeld(kind: HeldKind, file: string): Promise<Buffer>;
export declare function readHeldText(kind: HeldKind, file: string): Promise<string>;

/** A file that is there and cannot be read: `message` names it, says why, and what a person does. */
export declare class HeldUnread extends Error {
  constructor(shown: string, cause: unknown);
  readonly code: "HELD_UNREAD";
  /** What the file is called in `message`. */
  readonly shown: string;
}
/** What a file holds, called `shown` in what is said of it: null where there is none; throws HeldUnread where there is one that cannot be read. */
export declare function askHeldSync(kind: HeldKind, file: string, shown: string): Buffer | null;
/** The same, as text. */
export declare function askHeldTextSync(kind: HeldKind, file: string, shown: string): string | null;
/** The same, for code that can wait. */
export declare function askHeld(kind: HeldKind, file: string, shown: string): Promise<Buffer | null>;
/** The same of a file that must be there: HeldUnread says that it is not. */
export declare function needHeldSync(kind: HeldKind, file: string, shown: string): Buffer;
export declare function needHeld(kind: HeldKind, file: string, shown: string): Promise<Buffer>;
/** Its sha256 in hex, a piece at a time. */
export declare function needHeldHash(kind: HeldKind, file: string, shown: string, options?: { signal?: AbortSignal }): Promise<string>;

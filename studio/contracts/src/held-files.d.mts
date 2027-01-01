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

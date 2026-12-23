// The temporary file a text is written through (#211).
// Kept alongside write-temporary.mjs so TypeScript consumers get the same contract.

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export declare function temporaryFor(target: string): string;
/** A fresh path beside `target` for it to be moved to as it is deleted: `.<name>.<pid>.<n>.sergio-removed`. */
export declare function removedFor(target: string): string;
/** Which file a name temporaryFor or removedFor makes is of, and which of the two; null for any other name. */
export declare function temporaryOf(name: string): { of: string; what: "write" | "removed" } | null;
/** Whether a path (or a name) is one temporaryFor or removedFor makes. */
export declare function isWriteTemporary(file: string): boolean;

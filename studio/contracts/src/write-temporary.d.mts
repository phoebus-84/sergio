// The temporary file a text is written through (#211).
// Kept alongside write-temporary.mjs so TypeScript consumers get the same contract.

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export declare function temporaryFor(target: string): string;
/** A fresh path beside `target` for it to be moved to as it is deleted, to be put back unless the delete stands: `.<name>.<pid>.<n>.sergio-removing`. */
export declare function removingFor(target: string): string;
/** A fresh path beside `target` for what was there, deleted for good: `.<name>.<pid>.<n>.sergio-removed`. */
export declare function removedFor(target: string): string;
/** Which of the three a name made here is, and the file it is of (null when that name was too long to say); null for any other name. */
export declare function temporaryOf(name: string): { of: string | null; what: "write" | "removing" | "removed" } | null;
/** Whether a name made here is of the file called `file`, compared as a file system that folds case or not does. */
export declare function isTemporaryOf(name: string, file: string, folds: boolean): boolean;
/** Whether a path (or a name) is one made here. */
export declare function isWriteTemporary(file: string): boolean;

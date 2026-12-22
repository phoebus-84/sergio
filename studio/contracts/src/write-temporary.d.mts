// The temporary file a text is written through (#211).
// Kept alongside write-temporary.mjs so TypeScript consumers get the same contract.

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export declare function temporaryFor(target: string): string;
/** Whether a path (or a name) is one temporaryFor makes. */
export declare function isWriteTemporary(file: string): boolean;

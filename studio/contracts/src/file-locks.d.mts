// One file, one lock (#239, #251).
// Kept alongside file-locks.mjs so TypeScript consumers get the same contract.

/** Run `work` once no change asked before it holds one of `keys` or a folder of one; release them however it ends. */
export declare function withFileLocks<T>(keys: readonly string[], work: () => Promise<T>): Promise<T>;
/** How many changes hold or wait for a lock now: none once every request has ended. */
export declare function fileLocksAsked(): number;

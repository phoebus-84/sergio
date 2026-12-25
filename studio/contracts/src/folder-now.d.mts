// A folder of work that is written in after a while.
// Kept alongside folder-now.mjs so TypeScript consumers get the same contract.

/** The folder of work `dir` as it is now: the function answered does its `work`, at once, by a look taken then, and only while `dir` is the same folder; else FilesBusyError, with nothing written. */
export declare function folderNow(dir: string, root?: string): (<T>(work: () => T) => Promise<Awaited<T>>) & { isStill(): boolean };

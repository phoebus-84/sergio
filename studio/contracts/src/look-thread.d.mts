// The thread a look at a library asks the disk by.
// Kept alongside look-thread.mjs so TypeScript consumers get the same contract: a test's own threads.

/** Answers what a look asks, one at a time. `beat` is called before each call on the disk. */
export declare function answering(beat?: () => void): (question: unknown) => unknown;

// Type declarations for cited-by-cut.mjs.

/** How to tell whether the cut of the unit at `dir` cites a file of it, by its path in the unit, there or not; null when the cut is there and cannot be read. A unit with no cut cites none. */
export declare function citedInCut(dir: string): Promise<((file: string) => Promise<boolean>) | null>;

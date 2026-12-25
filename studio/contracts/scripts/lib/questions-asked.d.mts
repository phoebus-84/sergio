/** Counts from now on: `of(work)` answers the path of each call on the disk that the looks of this process make while it is done. */
export declare function askedOfTheDisk(): { of(work: () => unknown): Promise<string[]>; end(): void };
/** The calls of one look for each project of a library, at most. */
export declare const A_LOOK: number;
/** How many projects of a library are put beside, and how they are called. */
export declare const BESIDE: number;
export declare function beside(i: number): string;
/** The calls made for each of those, of all that were asked. */
export declare function forEach(asked: readonly string[]): number;

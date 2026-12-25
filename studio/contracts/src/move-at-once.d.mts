// A move of the library made at once, told to every process of the engine.
// Kept alongside move-at-once.mjs so TypeScript consumers get the same contract.

/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export declare function movesOf(root: string): string;
/** Move, take away or link something of the library at `root` by `work`, at once, and tell of it; `moved` is handed the count to go on by, for whoever had read `before`. */
export declare function movedAt<T>(root: string, before: string, work: () => T, moved: (count: string) => void): T;
/** The library a file is in, by its channel or its film; null when it is in none. */
export declare function libraryOf(file: string): string | null;
/** Move, take away or link the file or folder at `file` by `work`, at once, telling its library, `root` where the caller knows it: for what moves one beside guarded-write.mjs. */
export declare function movingIn<T>(file: string, work: () => T, root?: string): T;

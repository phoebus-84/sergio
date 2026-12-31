// The count of a library's moves, for every process of the engine.
// Kept alongside library-moves.mjs so TypeScript consumers get the same contract.

/** The file, in the library's `.locks`: one of the engine's own records. */
export declare const MOVES_FILE: "moves";
/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export declare function movesRead(root: string, named?: string): Promise<string>;
/** Move, or take away, something of the library at `root` by `work`, and tell of it; `moved` is handed the count to go on by, for whoever had read `before`. */
export declare function movedLater<T>(root: string, before: string, work: () => Promise<T>, moved: (count: string) => void, how?: { judged?: false }): Promise<T>;
/** The same, only where nothing else was told of since `before`: else OVERTAKEN, and nothing is done. */
export declare function movedLater<T>(root: string, before: string, work: () => Promise<T>, moved: (count: string) => void, how: { judged: boolean }): Promise<T | typeof OVERTAKEN>;
/** What is answered in place of a move that was not made, as another was told of since it was judged. */
export declare const OVERTAKEN: unique symbol;

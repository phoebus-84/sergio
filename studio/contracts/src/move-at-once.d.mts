// A move of the library made at once, told to every process of the engine.
// Kept alongside move-at-once.mjs so TypeScript consumers get the same contract.

import type { OVERTAKEN } from "./library-moves.mjs";

/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export declare function movesOf(root: string): string;
/** Move, take away or link something of the library at `root` by `work`, at once, and tell of it; `moved` is handed the count to go on by, for whoever had read `before`. */
export declare function movedAt<T>(root: string, before: string, work: () => T, moved: (count: string) => void, how?: { judged?: false }): T;
/** The same, only where nothing else was told of since `before`: else OVERTAKEN, and nothing is done. */
export declare function movedAt<T>(root: string, before: string, work: () => T, moved: (count: string) => void, how: { judged: boolean }): T | typeof OVERTAKEN;
/** Move, take away or link the file or folder at `file` by `work`, at once, telling the library at `root`: for what moves one beside guarded-write.mjs. Throws, and does nothing, when no library is given. */
export declare function movingIn<T>(file: string, work: () => T, root: string): T;

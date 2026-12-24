// Changes of one library, judged as if one were made after the other.
// Kept alongside one-at-a-time.mjs so TypeScript consumers get the same contract.

/** How many changes were made: moves and deletes, and writes. */
export interface MadeSoFar {
  alone: number;
  beside: number;
}
/** What was changed in the library at `root` until now. */
export declare function madeSoFar(root: string): MadeSoFar;
/** Say that a change of the library at `root` is made at once, by what does not make it here; `alone`, one that moves or takes something away. */
export declare function madeAtOnce(root: string, how?: { alone?: boolean }): void;
/** Make a change of the library at `root` (its real path); `alone`: nothing else is made meanwhile. */
export declare function madeInTurn<T>(root: string, how: { alone?: boolean }, work: () => Promise<T>): Promise<T>;

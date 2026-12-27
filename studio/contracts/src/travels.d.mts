// What of a channel stays on the machine it was made on (ADR-0045).
// Kept alongside travels.mjs so TypeScript consumers get the same contract.

/** What stays: how it is said, the rules of git's that leave it out, in their order, and a path that is of it. */
export interface LocalPlace {
  readonly place: string;
  readonly rules: readonly string[];
  readonly example: string;
}
export declare const LOCAL_PLACES: readonly LocalPlace[];
/** A path that travels though the folder it is in stays. */
export declare const TRAVELLING_EXAMPLE: string;
/** The place a file of a channel is in that stays on the machine, as LOCAL_PLACES names it; null for one that travels. */
export declare function localPlaceOf(path: string): string | null;
/** The work a channel is shared for, one path of each sort. */
export declare const WORK_EXAMPLES: readonly string[];
/** Whether a file is of that work, by its names. */
export declare function isWork(path: string): boolean;

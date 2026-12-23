// What was made and could not be put in its unit (ADR-0088).
// Kept alongside recovered.mjs so TypeScript consumers get the same contract.

/** What became of a file that could not be put in its unit: where it is kept, or that it is nowhere, and why. */
export type Rescued = { path: string; at: string } | { path: string; at: null; why: string };

/** Keep files outside their places, each under the unit at `dir` or in the next place that can hold it (the levels above, the library, the system's temporary folder); what became of each, in their order. */
export declare function keepRecovered(
  for_: { root: string; dir: string; run?: string | undefined; step?: string | undefined },
  files: readonly { path: string; content?: Uint8Array | string; temporary?: string }[],
): Promise<Rescued[]>;

/** What a level's recovered files take. */
export interface RecoveredFiles {
  count: number;
  bytes: number;
  /** When the oldest was written, as an ISO date; null when there is none. */
  oldest: string | null;
}
/** Measure what a level's `.cache/recovered/` holds; follows no link and removes nothing. */
export declare function recoveredFiles(levelDir: string): Promise<RecoveredFiles>;

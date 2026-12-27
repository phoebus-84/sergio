// Type declarations for candidates and take selection (avg-qr4.6).
// Kept alongside takes.mjs so TypeScript consumers get the same contract the
// runtime relies on at runtime.

import type { Decider, Judge } from "./people.mjs";
import type { JournalActor, JournalEvent } from "./journal.mjs";
import type { ArtifactHash, ReviewOrigin } from "./gate-review.mjs";

export declare const ATTEMPTS_DIR: "attempts";

export declare function candidatePath(stageId: string, attemptNumber: number, relative?: string): string;

/** A completion whose files were kept, read-only, under `attempts/`. */
export interface Candidate {
  attemptNumber: number;
  leaseId: string;
  at: string;
  outputs: ArtifactHash[];
}

export interface SelectedTake {
  attemptNumber: number;
  leaseId: string;
  origin: ReviewOrigin;
  at: string;
  /** Null for a completion from before candidates were kept: nothing to restore or compare. */
  outputs: ArtifactHash[] | null;
  /** The files this take is made of, relative to the episode. */
  paths: string[];
  /** The operator selected it, and nothing shows the selection forged. */
  locked: boolean;
  /** Whether an operator's signature verified; null when nothing was checked. */
  verified: boolean | null;
  /** Whose the selection is, in a shared channel. */
  who?: Decider;
  /** It is held by a receipt that this reader cannot check. */
  unsure?: true;
}

/** A record that would have displaced the operator's take, and did not. */
export interface RefusedSelection {
  type: string;
  attemptNumber: number;
  at: string;
  reason: string;
}

export interface StageTakes {
  stageId: string;
  candidates: Candidate[];
  selected: SelectedTake | null;
  /** The attempts that may be the stage's take, where that turns on a receipt this reader cannot check: `selected` is then null. */
  undecided?: number[];
  /** Records after the operator's selection that only the operator could have made count; in file order. */
  refused: RefusedSelection[];
}

/** Said where which take is a stage's turns on a receipt that the reader cannot check. */
export declare const UNDECIDED: string;

export interface TakeSelection {
  stageId: string;
  decision: "selected";
  origin: ReviewOrigin;
  actor: JournalActor;
  at: string;
  episode: string;
  binding: { attemptNumber: number; leaseId: string; outputs: ArtifactHash[] };
  previous: number | null;
  signature?: string;
}

export declare function buildTakeSelection(input: {
  stageId: string;
  origin: ReviewOrigin;
  actor: JournalActor;
  attemptNumber: number;
  leaseId: string;
  outputs: ArtifactHash[];
  episode: string;
  previous?: number | null;
  at?: string;
  /** Files the attempt named that were left as they were: a person's, or the engine's records. */
  left?: readonly string[];
}): TakeSelection;

export declare function deriveTakes(
  events: JournalEvent[],
  stageIds: string[],
  opts?: { /** Whose each decision is (people.mjs); absent, `key` alone tells. */ people?: Judge; key?: string | null; episode?: string },
): Map<string, StageTakes>;

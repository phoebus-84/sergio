import type { Judge } from "./people.mjs";
import type { JournalEvent } from "./journal.d.mts";

export type StageStatus = "pending" | "running" | "completed" | "failed";

export interface StageAttempt {
  number: number;
  leaseId: string;
  startedAt: string;
  endedAt?: string;
  /** `released`: the claim was given back (#237); not a failure, and not counted toward the retry limit. */
  outcome?: "success" | "failure" | "timeout" | "released";
  error?: string;
  /** Why the claim was given back, when its holder said (`released` only). */
  reason?: string;
  retryable?: boolean;
  ttlMs?: number;
  expiresAt?: string;
  holder?: string;
  /** The operator took this attended stage for the agent to perform (#216, ADR-0068). Absent otherwise. */
  forAgent?: true;
  /**
   * `false` when this attempt's `stage-started` event never landed and replay
   * inferred the step from the terminal event that followed it. Absent on a
   * healthy attempt — the field marks the exception, not the rule.
   *
   * Says whether one specific event was recorded, and nothing else. It is not
   * a health score for the attempt; `outcome` already says how it ended.
   */
  startRecorded?: boolean;
}

/**
 * A deliberate SUBSET of the engine's `StageInstance`
 * (studio/runtime/src/engine/types.ts), not an interchangeable copy of it.
 * `deriveExecutionState` receives only stage ids, so it cannot invent a
 * human-readable `name` — this type omits it, where the engine's requires
 * it. `createdAt` is also nullable here (a stage the journal never mentions
 * has none), where the engine's is a non-nullable `string`. A
 * `Map<string, StageInstance>` built here does NOT structurally satisfy the
 * engine's `ExecutionContext.stages` — a consumer bridging the two must
 * supply the missing `name` and settle the nullability of `createdAt`
 * itself.
 */
export interface StageInstance {
  stageId: string;
  status: StageStatus;
  attempts: StageAttempt[];
  outputArtifacts: string[];
  createdAt: string | null;
  /** What of it is in the journals set aside alone (ADR-0142). Absent where none was. */
  before?: LeftBehind;
}

/** How many attempts, and tries (attempts not given back), the highest number one had, and how many takes. */
export interface LeftBehind { attempts: number; tries: number; highest: number; takes: number }

/** The number of a stage's next attempt: one past the highest any has had, in this journal or in one set aside. */
export declare function nextAttempt(instance: { attempts: readonly { number?: number }[]; before?: LeftBehind }): number;

/**
 * The transition table replay enforces.
 *
 * Exported so the engine's copy (studio/runtime/src/engine/types.ts) can be
 * pinned equal to it by a test. Both tables are consulted on every claim —
 * this one during replay, the engine's during `sm.transition` — and two
 * copies of one meaning drift.
 */
export declare const VALID_TRANSITIONS: Readonly<Record<StageStatus, StageStatus[]>>;

export declare function deriveExecutionState(
  events: JournalEvent[],
  stageIds: string[],
  now?: Date,
  channel?: { people?: Judge | null; episode?: string },
): Map<string, StageInstance>;

export interface LeaseState {
  state: "none" | "live" | "expired";
  holder?: string;
  expiresAt?: string;
  /** The open attempt was taken by the operator for the agent (#216). */
  forAgent?: true;
}

export declare function leaseState(instance: StageInstance, now?: Date): LeaseState;

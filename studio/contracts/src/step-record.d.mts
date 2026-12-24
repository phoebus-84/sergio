// What a step of several files is about to do, written before it does it (ADR-0106).
// Kept alongside step-record.mjs so TypeScript consumers get the same contract.

/** A step a process was stopped in. */
export interface UnfinishedStep {
  step: string;
  /** A result chosen, a step undone, or the first of several results put in place by its run. */
  what: "choice" | "undo" | "result";
  /** Who asked for it. */
  by: "human" | "agent";
  at: string;
  /** Each file: made, still to be, or changed by something else since. */
  files: { path: string; state: "done" | "owed" | "changed" }[];
  /** What a person is told of it: how each file stands, and what comes next. */
  message: string;
  /** No file was changed by something else: it can be finished. */
  finishable: boolean;
}

/** The steps of the unit at `dir` a process was stopped in, oldest first; none that is under way. */
export declare function unfinishedSteps(dir: string): Promise<UnfinishedStep[]>;

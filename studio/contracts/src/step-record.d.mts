// What a step of several files is about to do, written before it does it (ADR-0106).
// Kept alongside step-record.mjs so TypeScript consumers get the same contract.

/** A step a process was stopped in. */
export interface UnfinishedStep {
  /** Its id; of one whose record cannot be read, the record's name. */
  step: string;
  /** A result chosen, a step undone, the first of several results put in place by its run, or a record that cannot be read. */
  what: "choice" | "undo" | "result" | "unreadable";
  /** Who asked for it, and when it began; null when its record cannot be read. */
  by: "human" | "agent" | null;
  at: string | null;
  /** Each file: made; still to be; still to be, and what it was to hold is no longer kept; or changed by something else since. */
  files: { path: string; state: "done" | "owed" | "lost" | "changed" }[];
  /** What a person is told of it: how each file stands, and what comes next. */
  message: string;
  /** Every file is made, or can be: it can be finished. */
  finishable: boolean;
}

/** The most steps left undone that a unit keeps. */
export declare const MOST_LEFT: number;
/** The steps of the unit at `dir`, of the library at `root`, a process was stopped in, oldest first; none that is under way. Throws EngineFolderRefused when their folder is not the unit's own. */
export declare function unfinishedSteps(root: string, dir: string): Promise<UnfinishedStep[]>;
/** The key of the lock the steps of a unit are made under; null when none can be made there, since `journal/` leads out of the unit. */
export declare function stepsLock(dir: string): Promise<string | null>;

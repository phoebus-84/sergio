// A result of an asset put in place, and a step undone as one (ADR-0106).
// Kept alongside generation-results.mjs so TypeScript consumers get the same contract.

import type { ToolRunStartedData } from "../bindings/ts/journal-event.ts";
import type { ChangedFile, FileHistory, FileToChange, FilesChanged, giveUpStep } from "./file-history.mjs";
import type { EpisodeRef, JournalEvent } from "./journal.mjs";

/** The lines of a step in the journal of the unit at `dir`, in order, and the runs that began in that journal and have no end there, by their ids. */
export declare function readSteps(dir: string, step: string): Promise<{ lines: JournalEvent[]; open: Map<string, JournalEvent> }>;

/** A file as a run left it. */
export interface MadeFile {
  path: string;
  revision: string;
}

/** One result of a run: its files, the first of which it is told by; the record beside them; and what else was made for it. */
export interface MadeResult {
  files: MadeFile[];
  record: MadeFile | null;
  beside: MadeFile[];
}

/** The results a run left for an asset, by its lines, in the order it made them: a result's number is its place, from 1. One with no file is of a run that found the same there: its record says it. */
export declare function resultsOfRun(lines: readonly { type: string; data: Record<string, unknown> }[], asset: string): MadeResult[];

type Unit = FileHistory & { unit: EpisodeRef };
/** What last changed a file, by the unit's journal: null when no line says it. */
export interface ChangedBy { step: string | null; origin: "human" | "agent" | "unknown"; at: string }
type Refused = Exclude<FilesChanged, { outcome: "changed" | "same" | "stale" }> | (Extract<FilesChanged, { outcome: "stale" }> & { by: ChangedBy | null });

export type ResultChosen<S = never> =
  | { outcome: "chosen"; step: string; files: ChangedFile[]; path: string; revision: string; said?: S }
  /** It was in place, with its record: nothing changed. */
  | { outcome: "in-place" }
  /** The run has no such result of the asset: it has `results`. */
  | { outcome: "no-result"; results: number; aside?: boolean }
  /** A file of it is neither in place nor kept. */
  | { outcome: "not-kept"; path: string }
  /** `run` is at work, and makes the asset. */
  | { outcome: "making"; run: string }
  | Refused;

/** Put a result of `run` in place as the asset's, with its record, as one step. */
export declare function chooseResult<S = never>(history: Unit, choice: {
  asset: string;
  run: string;
  /** Its number in the run, from 1 (by default). */
  result?: number | undefined;
  /** What the asset's file in place held when the caller read it; null, none; undefined, no guard. */
  expected?: string | null | undefined;
  /** Whether the run that began with this line is asked for the asset. */
  makes: (started: ToolRunStartedData) => boolean;
  /** What else the step changes: handed the file as it is (null when there is none) and as it will be, and its record's, by where their bytes are. */
  alongside?: (at: { dir: string; asset: string; file: { path: string; now: string | null; to: string }; record: string | null }) => Promise<{ changes: FileToChange[]; said: S } | null>;
}): Promise<ResultChosen<S>>;

export type StepUndone =
  | { outcome: "undone"; step: string; files: ChangedFile[] }
  /** The unit's journal has no such step. */
  | { outcome: "no-step"; aside?: boolean }
  /** It changed no file, or each holds already what it held before. */
  | { outcome: "nothing" }
  /** Something it changed was not kept, or is no file. */
  | { outcome: "not-undoable"; path?: string; why: string }
  | { outcome: "making"; run: string }
  /** Takes the step made were aligned, or changed, since: the earlier result of the line is chosen instead. */
  | (Extract<Refused, { outcome: "stale" }> & { takes?: string[]; aligned?: boolean })
  /** The step itself was stopped before it was made whole: it is finished first. */
  | { outcome: "unfinished"; path?: string; step: string; waiting?: number }
  | Refused;

/** Put back every file a step changed, together or not at all, as a step of its own: undone in turn, it makes the first again. */
export declare function undoStep(history: Unit, step: string): Promise<StepUndone>;

/** Finish a step a process was stopped in, under its own id; `no-step` when none of that id was left. */
export declare function finishStep(history: Unit, step: string): Promise<{ outcome: "finished"; step: string; files: ChangedFile[] } | { outcome: "no-step" } | (Extract<Refused, { outcome: "stale" | "not-kept" }> & { message?: string }) | Refused>;

/** Drop a step left undone that can be finished no more, or a record that cannot be read, by its name: no file is changed, and the journal says what it had made. */
export declare function dropStep(history: Unit, step: string): ReturnType<typeof giveUpStep>;

/** Why a result was not put in place, or a step not undone, in words a person can be shown. */
export declare function whyNot(refused: Exclude<ResultChosen<unknown>, { outcome: "chosen" | "in-place" }> | Exclude<StepUndone, { outcome: "undone" }>): string;

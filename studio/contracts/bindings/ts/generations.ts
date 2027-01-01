/**
 * TypeScript bindings generated from generations.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/generations.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Money } from "./identity.js";
import type { Origin, WaitsFor, AssetKind } from "./journal-event.js";
import type { ToolName } from "./tool-runs.js";
import type { UnitKey } from "./agent-session.js";
import type { JournalAside, UnfinishedStep } from "./journal-answers.js";
import type { GatewayError } from "./gateway-error.js";

export type AssetName = string;

export type GenerationState = "running" | "completed" | "failed" | "cancelled" | "unknown";

export interface GenerationPrompt {
  /** The words, the text or the code, as sent. Null when it is too long to be here (`textLeftOut`), when nothing says it, and, for one read from its file, when that version is no longer kept. */
  text: string | null;
  /** The file of the unit that has it: `prompts/<asset>.txt`, or a piece's code. Null when the run used none (one made before there were any). */
  path: string | null;
  /** The version of that file this run wrote; null when it wrote none, the file holding that text already. */
  revision: string | null;
  /** The version of that file that is the text sent, whoever wrote it: its bytes' revision, as the file's `GET …/revisions` names each. Null when the run used no file. */
  textRevision: string | null;
  /** It is over 16 KiB and is not here: read it at `path`, in the file when `keptId` is null, else as `GET {unit}/revisions?path=&id=<keptId>`. */
  textLeftOut: boolean;
  /** How long it is; null when nothing says it. */
  textBytes: number | null;
  /** Where that version of the file is when the file holds another: null when it holds this one, and when it is not to be had (`available`). */
  keptId: string | null;
  /** Whether that version can be read, from the file or from what is kept. False when the run used no file. */
  available: boolean;
}

export interface GenerationReference {
  /** By its path in the unit, or as the tool was given it. */
  path: string;
  /** The file's hash when it was used, where the record says it. */
  sha256: string | null;
}

export interface KeptState {
  /** The file, in the unit. */
  path: string;
  /** What the file held: the first 16 hex digits of its bytes' SHA-256. Null when nothing says it. */
  revision: string | null;
  /** Where those bytes are when they are not in the file any more: the id `GET {unit}/revisions?path=&id=` answers them by. */
  keptId: string | null;
  /** Whether the bytes can still be had, from the file or from what is kept. A person who frees space drops kept ones (ADR-0094). */
  available: boolean;
  /** Whether the file holds those bytes now. */
  inPlace: boolean;
  /** Where the gateway serves those bytes, with ranges, in place or kept (ADR-0106): signed, or with a credential in the header, as any file of the library is (ADR-0071). It changes when they are put in place, or are no longer there. Null when they cannot be had. */
  address: string | null;
}

export interface GenerationResult {
  /** The file, in the unit. */
  path: string;
  /** What the file held: the first 16 hex digits of its bytes' SHA-256. Null when nothing says it. */
  revision: string | null;
  /** Where those bytes are when they are not in the file any more: the id `GET {unit}/revisions?path=&id=` answers them by. */
  keptId: string | null;
  /** Whether the bytes can still be had, from the file or from what is kept. A person who frees space drops kept ones (ADR-0094). */
  available: boolean;
  /** Whether the file holds those bytes now. */
  inPlace: boolean;
  /** Where the gateway serves those bytes, with ranges, in place or kept (ADR-0106): signed, or with a credential in the header, as any file of the library is (ADR-0071). It changes when they are put in place, or are no longer there. Null when they cannot be had. */
  address: string | null;
  /** What the tool wrote of it beside it, as that run left it; null when it wrote none. */
  record: KeptState | null;
  /** Which of the run's results for the asset it is, from 1 in the order they were made: what a choice names. A result of several files (a piece in two formats) has an entry for each, of one number. */
  result: number;
  /** The seed it was made with; null when it has none, or nothing says it. */
  seed: number | null;
  /** What was put aside for this one; null when nothing was, when its price was not known, and when nothing says which of the run's spends is its own. */
  reserved: Money | null;
  /** What this one cost; null as `reserved` is, and while it is open. */
  settled: Money | null;
  /** Whether `POST {unit}/generations/choose` can put it in place: its bytes and its record's can be had, and it is not in place already. A run at work on the asset refuses it all the same, until it ends. */
  choosable: boolean;
}

export interface Generation {
  /** The run's id: the `correlationId` of its lines in the journal, and, of a person's, the id of `{unit}/tool-runs/:run`. A run that makes several assets has a generation for each. */
  run: string;
  /** Null when a run ended before it could say which: only a failed one of a workflow, whose folder it had not told. */
  asset: AssetName | null;
  kind: AssetKind;
  /** Null when nothing says it: the agent's, made before its runs were journaled. */
  tool: ToolName | null;
  /** Who asked for it: a person, or the agent. */
  by: Origin;
  /** When it began: of one that only its lines tell, the first of them. */
  at: string;
  /** Null while it runs, and when nothing says it. Of one stopped before it said its end (`afterStop`), when what it was putting in place was finished. */
  endedAt: string | null;
  /** On a `completed` one whose process stopped before it said how it ended (#430). What is read is the journal: its lines say that the asset's file was put in place, with its record or by who finished the step, and no step of the run is left to finish. It is not a lost one, to be made again. Whether the file is on the disk now is not asked here: a result's `inPlace` tells it. Absent of any other. What of its cost was never learned stays so: `settled` is null while what was put aside is open. */
  afterStop?: {
    /** Who finished it; null when no line says so: it was finished by an engine that did not say it, or nothing was left to finish. */
    by: Origin | null;
    /** How many results the run was asked for: with fewer in `results`, the others were not made, and `notMade` does not know why. Null when nothing says it. */
    asked: number | null;
  };
  state: GenerationState;
  /** Why it did not complete: this asset's own reason when it has one, else the run's. Of a rented run that was not started, what is to be approved. */
  error: string | null;
  /** Null for what is made from no text. */
  prompt: GenerationPrompt | null;
  /** The tool's parameters as they were sent, those that name the unit left out; of a run that makes several assets, this one's. Null when nothing says them. */
  params: Record<string, unknown> | null;
  /** The seed it was made with, chosen or picked; null when it has none, or nothing says it. */
  seed: number | null;
  /** What it was made after; empty when it was made from the text alone, or nothing says it. The first 100. */
  references: GenerationReference[];
  /** Which model did it and why, as its record or its line on the ledger says it (`ModelBinding` in model-profile.schema.json, open here: an older record's is shown as it is). Null too when it is over 8 KiB. */
  binding: Record<string, unknown> | null;
  /** What was put aside for it; null when nothing was, and when the price was not known. */
  reserved: Money | null;
  /** What it cost, as the ledger closed it; null when it has nothing there, and while what was put aside is open. */
  settled: Money | null;
  /** What `reserved` and `settled` are of: this asset, or the whole run, when it paid for several together (a rented machine) or does not say which. Null when it has nothing on the ledger. */
  spendOf: "asset" | "run" | null;
  /** What it made, in order; empty when it made nothing, or nothing says it. Of a run asked for several (ADR-0106), each: the first made is put in place, and the others are kept, to choose among. */
  results: GenerationResult[];
  /** What of `params` is too long to be here; empty when they are whole. Of a run of several assets, this one's and what the call says for all. */
  paramsLeftOut: ParamLeftOut[];
  waitsFor?: WaitsFor;
  /** Of a run asked for several results: those that were not made, each with its reason and its cost. Empty for any other, whose `state` and `error` say it. */
  notMade: GenerationNotMade[];
}

export interface PromptFile {
  path: string;
  revision: string;
  /** Null when it is too long to be here (over 16 KiB, or this page has many): read the file. */
  text: string | null;
}

export interface PlanText {
  /** The plan's file, in the unit. */
  path: string;
  /** Null when it is too long to be here, as a prompt's. */
  text: string | null;
  /** Whether the asset's prompt file holds another text. Null when it has none. */
  differs: boolean | null;
}

export interface GeneratedAsset {
  asset: AssetName;
  kind: AssetKind;
  /** Its files there are now, by their paths in the unit. */
  files: string[];
  /** It has several files of one name (`s1.jpg` and `s1.png`): which one is read differs by who reads (a series' compiler refuses both, others take the first by extension). One is to be removed. */
  twin: boolean;
  /** Null when it has no prompt file. */
  prompt: PromptFile | null;
  /** Null when no plan the engine can read names a text for it: a series' spec and a shot's plan do not say one asset by asset. */
  plan: PlanText | null;
  /** What the first of `files` holds now: the `expectedRevision` of a choice. Null when it has none. */
  revision: string | null;
}

export interface GenerationsQuery {
  /** Only this asset's. */
  asset?: AssetName;
  /** Only those of assets of this kind. */
  kind?: AssetKind;
  /** How many generations at most; 20 when it is not said. A page may hold fewer, or none, and name more in `earlier`. */
  limit?: number;
  /** The page after this place, older: what `earlier` named. */
  before?: GenerationCursor;
}

export type GenerationCursor = string;

export interface Generations {
  unit: UnitKey;
  /** Newest first, by when each began: one keeps its place when it ends. */
  generations: Generation[];
  /** The assets of this page's generations as they stand, by name; with `asset`, that one, whether or not it was ever generated: so a prompt prepared for it is here. */
  assets: GeneratedAsset[];
  /** Ask `before` with it for older ones; null when there are none. Not null means that the journal goes on, not that this page is full: a page ends too once it has looked at so many lines of the journal, or holds half a mebibyte, so one asked by `asset` or `kind` can be empty and have more after it. */
  earlier: GenerationCursor | null;
  /** How many lines of the unit's journal are no event this version reads. */
  malformed: number;
  /** The units whose journal could not be read for what was spent (a shot pays on its film's ledger): `reserved` and `settled` may then be null for that alone. */
  unread: UnitKey[];
  /** The unit's journals that a person set aside (ADR-0142): how an asset was made before is there, read at the unit's journal with `aside`, and is in no page of this list. Absent when there is none. */
  aside?: JournalAside[];
  /** The steps of the unit a process was stopped in before they were made whole (ADR-0106), as the unit's journal says them: a picture may be in place beside the record of another until the step is finished. Empty when there is none. */
  unfinished: UnfinishedStep[];
}

export interface GenerationNotMade {
  state: "failed" | "cancelled";
  error: string;
  /** What was put aside for it; null when nothing was. */
  reserved: Money | null;
  /** What it cost all the same: zero when what was put aside was given back. */
  settled: Money | null;
}

export interface GenerationChoice {
  asset: AssetName;
  /** The run that made it. */
  run: string;
  /** Which of its results, by its number; 1 when it is not said. */
  result?: number;
  /** What the asset's file held when it was read (`revision` of the asset in the listing), null for none: refused when it holds something else now. */
  expectedRevision: string | null;
}

export interface ChangedFile {
  path: string;
  /** What it holds now; null when it was taken away. */
  revision: string | null;
  /** The id what it held is kept under; null when nothing was there. */
  previous: string | null;
}

export interface GenerationChosen {
  asset: AssetName;
  run: string;
  result: number;
  /** The step it is, which `POST {unit}/generations/undo` takes; null when it was in place already and nothing changed. */
  step: string | null;
  /** Every file it changed: the result, its record, what was made beside it, and what they took the place of. */
  files: ChangedFile[];
  /** Of a line of narration: the takes that were the line in place, and are this one now. Their timing is dropped: they are to be aligned again. */
  takes: string[];
  /** Why the takes that were the line in place could not follow it; null when they did, and when there was none. */
  takesLeft: string | null;
}

export interface StepToUndo {
  /** The step: a run's id, the `step` of a choice, or that of an undo, which makes the first again. The `correlationId` of its lines in the journal. */
  step: string;
}

export interface StepUndone {
  undone: string;
  /** The step this undo is: undone in turn, it makes the first again. */
  step: string;
  files: ChangedFile[];
}

export interface StepFinished {
  step: string;
  files: ChangedFile[];
}

export interface StepDropped {
  step: string;
  /** Each file of the step as it stands, by what `unfinished` said of it; none of one whose record could not be read. */
  files: ({
    path: string;
    state: "done" | "owed" | "lost" | "changed";
  })[];
}

export type GenerationsErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "JOURNAL_UNREADABLE" | "OPERATOR_REQUIRED" | "RESULT_NOT_FOUND" | "STEP_NOT_FOUND" | "CONFLICT" | "REVISION_NOT_KEPT" | "REVISION_DAMAGED" | "STEP_UNFINISHED" | "TOOL_RUNNING" | "NOTHING_TO_UNDO" | "NOT_UNDOABLE" | "FILE_BUSY" | "FORBIDDEN" | "ENGINE_RECORD" | "ENGINE_FOLDER";

export type GenerationsRefusal = GatewayError & {
  error?: GenerationsErrorCode;
};

export interface ParamLeftOut {
  /** Its place in the parameters of the whole call: `$.instruct`, `$.images[1].prompt`; `$` for all of them, as JSON. */
  at: string;
  bytes: number;
  /** The file of the unit that has it. Null when none does: an older run's is whole in its line of the journal, and one that could not be kept is nowhere. */
  path: string | null;
  keptId: string | null;
  /** Whether that version can be read, from the file or from what is kept. */
  available: boolean;
}

export interface StepToFinish {
  step: string;
}

export interface StepToDrop {
  step: string;
}

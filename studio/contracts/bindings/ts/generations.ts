/**
 * TypeScript bindings generated from generations.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/generations.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Origin, WaitsFor, AssetKind } from "./journal-event.js";
import type { ToolName } from "./tool-runs.js";
import type { Money } from "./identity.js";
import type { UnitKey } from "./agent-session.js";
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
  /** What the tool wrote of it beside it, as that run left it; null when it wrote none. */
  record: KeptState | null;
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
  /** Null while it runs, and when nothing says it. */
  endedAt: string | null;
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
  /** What it made for the asset, in the order it was put there. Empty for one that made nothing. */
  results: GenerationResult[];
  /** What of `params` is too long to be here; empty when they are whole. Of a run of several assets, this one's and what the call says for all. */
  paramsLeftOut: ParamLeftOut[];
  waitsFor?: WaitsFor;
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
}

export type GenerationsErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "JOURNAL_UNREADABLE";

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

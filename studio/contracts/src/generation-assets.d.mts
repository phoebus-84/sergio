// Type declarations for how an asset of a unit is named, and where its prompt is (ADR-0105).

export type AssetKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "unknown";

export declare const PROMPTS_DIR: "prompts";

/** Whether a name is one a generating tool takes for what it makes: letters, digits, `_` and `-`. */
export declare function isGivenName(name: unknown, most?: number): name is string;

/** Whether a text names an asset of a unit: a path from its folder with no extension, never a way out. */
export declare function isAsset(asset: unknown): asset is string;

/** The asset a file is of: its path without its extension. */
export declare function assetOfFile(path: string): string;

/** Where an asset's prompt is, in its unit: `prompts/<asset>.txt`. */
export declare function promptPathOf(asset: string): string;

/** The asset a path under `prompts/` is the prompt of; null when it is none. */
export declare function assetOfPrompt(path: string): string | null;

/** The name held while a run works (`withNameHeld`). */
export declare function runName(id: string): string;

/** The asset a record is of, when a path is a generation's record; null when it is none. */
export declare function assetOfRecord(path: string): string | null;

/** What an asset is, by where it is and its files' extensions (with no dot). */
export declare function kindOfAsset(asset: string, extensions?: readonly string[]): AssetKind;

/** The longest text a line of the journal keeps of a run's parameters, in bytes. */
export declare const MAX_LINE_TEXT: number;
/** The most a run's parameters take in a line, as JSON, in bytes. */
export declare const MAX_LINE_PARAMS: number;

/** A run's parameters as a line keeps them, and the texts left out for their length, each by its place (`$.images[0].prompt`), with themselves in `texts`. */
export declare function boundedParams(params: Record<string, unknown>): { params: Record<string, unknown>; left: { at: string; bytes: number; sha256: string }[]; texts: Map<string, string> };

export interface LedgerMoney {
  currency: string;
  micros: number;
}

/** What a run's lines on the ledger add up to: put aside, and settled (null while something is `open`, or not known). */
export declare function moneyOfSpends(events: readonly { type: string; data: Record<string, unknown> }[]): { reserved: LedgerMoney | null; settled: LedgerMoney | null; open: boolean };

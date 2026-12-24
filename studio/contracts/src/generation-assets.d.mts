// Type declarations for how an asset of a unit is named, and where its prompt is (ADR-0105).

export type AssetKind = "image" | "video" | "voice" | "music" | "sound" | "model3d";

export declare const PROMPTS_DIR: "prompts";

/** Whether a text names an asset of a unit: a path from its folder with no extension, never a way out. */
export declare function isAsset(asset: unknown): asset is string;

/** The asset a file is of: its path without its extension. */
export declare function assetOfFile(path: string): string;

/** Where an asset's prompt is, in its unit: `prompts/<asset>.txt`. */
export declare function promptPathOf(asset: string): string;

/** The asset a path under `prompts/` is the prompt of; null when it is none. */
export declare function assetOfPrompt(path: string): string | null;

/** The asset a record is of, when a path is a generation's record; null when it is none. */
export declare function assetOfRecord(path: string): string | null;

/** What an asset is, by where it is and its files' extensions (with no dot). */
export declare function kindOfAsset(asset: string, extensions?: readonly string[]): AssetKind;

export interface LedgerMoney {
  currency: string;
  micros: number;
}

/** What a run's lines on the ledger add up to: put aside, and settled (null while something is `open`, or not known). */
export declare function moneyOfSpends(events: readonly { type: string; data: Record<string, unknown> }[]): { reserved: LedgerMoney | null; settled: LedgerMoney | null; open: boolean };

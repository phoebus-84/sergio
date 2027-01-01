// Type declarations for the review of a layout sheet (avg-3th.2).

import type { Decider, Judge } from "./people.mjs";
import type { GateReview } from "./gate-review.mjs";

export declare const SHEET_REVIEW_STAGE: "layout-sheet";
export declare const LAYOUT_SHEET_DIR: "artifacts/layout-sheet";
export declare const LAYOUT_SHEET_REPORT: "artifacts/layout-sheet/sheet.json";
export declare const SHEET_REVIEW_FILE: "review.json";
export declare const SHEET_REVIEW_PATH: "artifacts/layout-sheet/review.json";

/** Who stands for the reading of a sheet: the operator's signed review ("review"), or the agent's (`sheet.approval: auto`). */
export interface SheetApprovalPolicy {
  approval: "review" | "auto";
  /** The settings.yaml that set it, or null for the default. */
  from: string | null;
}

/** The series' (else the channel's) `sheet.approval`; never the episode's own. Unreadable or invalid settings require human review. */
export declare function sheetApprovalPolicy(episodeDir: string, parse: (text: string) => unknown): SheetApprovalPolicy;
/** The same by the settings `files`, nearest first, with `read` in place of the disk (an absent file throws an error whose `code` is "ENOENT"), and what is wrong with the one that says it, where a person reviews for that. */
export declare function sheetApprovalOfFiles<F>(files: readonly F[], parse: (text: string) => unknown, read?: (file: F) => string): { approval: "review" | "auto"; from: F | null; why: string | null };

export interface SheetReviewFile {
  path: string;
  /** "sha256:<hex>" or bare hex. */
  hash: string;
}

export declare function buildSheetReview(input: {
  episode: string;
  inputsHash: string;
  sheet: SheetReviewFile;
  report: SheetReviewFile;
  decision: "approved" | "rejected";
  note?: string;
  at?: string;
  /** "policy": the agent's reading under `sheet.approval: auto`, unsigned. Default "human". */
  origin?: "human" | "policy";
}): GateReview;

export type SheetReviewState = "approved" | "rejected" | "stale" | "invalid";

export interface SheetReviewVerdict {
  state: SheetReviewState;
  /** true or false when checked with the operator key; null without it. */
  verified: boolean | null;
  /** Whose the review is, in a shared channel. */
  who?: Decider;
  problem?: { code: string; message: string };
}

export declare function verifySheetReview(input: {
  review: unknown;
  key: string | null;
  /** Whose the review is (people.mjs); absent, `key` alone tells. */
  people?: Judge;
  episode: string;
  inputsHash: string;
  sheetHash: string;
  reportHash: string;
  /** The series' `sheet.approval`; only "auto" accepts a review of origin "policy". Default "review". */
  policy?: "review" | "auto";
}): SheetReviewVerdict;

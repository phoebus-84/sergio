// Type declarations for a spec a person sent back (ADR-0107). See spec-hold.mjs.

import type { Judge } from "./people.mjs";
import type { GateReview } from "./gate-review.mjs";

/** The code of every refusal by a spec sent back. */
export declare const SPEC_SENT_BACK: "spec-sent-back";
/** The stage whose decision holds, and frees. */
export declare const SPEC_STAGE: "spec";

/** When a decision says it was made, in milliseconds; null when it says no time a clock gives. */
export declare function decidedAtMs(decision: { at?: unknown } | null | undefined): number | null;

/**
 * The person's rejection of the spec that stands: signed by a person, with no
 * approval signed by a person later than it. `key`, when the caller holds the
 * operator's: an approval that does not verify then frees nothing.
 */
export declare function personsRejection(events: readonly unknown[], input: { unit: string; key?: string | null; people?: Judge }): GateReview | null;

/** Why a person's approval given since does not count: its signature does not verify, or it was given under another name of the episode (`as`). */
export type ApprovalLapsed = { why: "unverified" } | { why: "renamed"; as: string };

/**
 * That rejection with what is said of it: what is held, why, what became of
 * an approval since that does not count here, and how a person frees it.
 */
export declare function sentBack(events: readonly unknown[], input: { unit: string; key?: string | null; people?: Judge }): { rejection: GateReview; lapsed?: ApprovalLapsed; message: string } | null;

/** When a person's decision on the spec made now is dated: now, or just after the latest in the journal when that is later. */
export declare function decisionTime(events: readonly unknown[], now?: number, channel?: { shared?: boolean }): string;

/** Refused before anything was written: a person sent the episode's spec back. */
export declare class SpecSentBackError extends Error {
  constructor(unit: string, found: { rejection: GateReview; message: string });
  readonly code: "spec-sent-back";
  /** "channel/series/episode" */
  readonly unit: string;
  readonly rejection: GateReview;
}

export declare function isSpecSentBack(error: unknown): error is SpecSentBackError;

/** A unit's journal, a line that cannot be read passed over; none where there is no journal. */
export declare function journalLines(episodeDir: string): unknown[];

/** Throws SpecSentBackError when a person's rejection of the episode's spec stands: what each function that builds asks before it writes. */
export declare function requireNotSentBack(episodeDir: string, ref: { channel: string; series: string; episode: string }): void;

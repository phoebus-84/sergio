// The journal of a channel's and of a series' own files.
// Kept alongside level-journal.mjs so TypeScript consumers get the same contract.

import type { EpisodeRef, JournalActor, JournalEventType } from "./journal.mjs";

/** The kinds of line a level's journal takes. */
export declare const LEVEL_EVENTS: readonly JournalEventType[];
/** What is in the place of a level's journal is no journal of its own: it was neither opened nor written. `reason` names no path. */
export declare class LevelJournalRefused extends Error {
  readonly code: "LEVEL_JOURNAL";
  readonly reason: string;
}
/** The journal of the level at `dir`: its path, and whether it is there. Throws LevelJournalRefused for anything but a regular file in a real folder. */
export declare function levelJournal(dir: string): Promise<{ file: string; isThere: boolean }>;
/** The folder of the channel itself (`<channel>/_/_`) or the series itself (`<channel>/<series>/_`) that a reference names; null for a unit, and when it is not there. */
export declare function levelItself(root: string, ref: EpisodeRef): Promise<string | null>;
/** Append one line to the journal of the level itself that `ref` names. Throws for a kind it does not take, for a level that is not there and for what is no journal in its place; answers null when the disk would not. */
export declare function appendLevelEvent(root: string, ref: EpisodeRef, event: { type: string; actor: JournalActor; data: Record<string, unknown>; correlationId?: string | undefined }): Promise<object | null>;

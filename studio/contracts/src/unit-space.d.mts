// What a unit takes on disk beside its files, and freeing it (ADR-0094).
// Kept alongside unit-space.mjs so TypeScript consumers get the same contract.

import type { SpaceFreeRequest, SpaceFreed, UnitSpace } from "../bindings/ts/unit-space.ts";
import type { Origin } from "../bindings/ts/journal-event.ts";
import type { UnitRef } from "./file-history.mjs";
import { FilesBusyError } from "./file-locks.mjs";

/** What a person who names no rule asks. */
export declare const FREE_SPACE_DEFAULTS: Readonly<{ olderThanDays: number; keepLast: number }>;
/** Said on the line and the answer of what was freed. */
export declare const FREED_FOR_GOOD: string;

/** Another run is freeing space of the same channel or film: nothing was dropped. */
export declare class FreeingUnderWay extends FilesBusyError {
  constructor();
}

/** The unit is a link to a folder of no channel or film of this library: it is measured, and never freed. */
export declare class UnitElsewhere extends Error {
  constructor(unit: string, link?: string);
  readonly code: "UNIT_ELSEWHERE";
  /** The unit asked, by its key. */
  readonly unit: string;
  /** The link of another channel that leaves the library and leads back to the unit, when that is why. */
  readonly link?: string;
}

/** What a link leads to could not be told, or a disk did not answer, and the message says why and what to do. */
export declare class LinkUntold extends Error {
  constructor(unit: string, untold: { message: string; link: string; remedy?: string }, after?: LinkUntold["after"]);
  readonly code: "LINK_NOT_TOLD";
  readonly unit: string;
  readonly link: string;
  /** What had gone when a disk that does not answer ended a drop: absent when nothing had. `removing`: what it was asked to remove and did not confirm. */
  readonly after?: { count: number; others: number; journaled: boolean; removing?: string };
}

/** What a reference may name: a `unit` alone, or a `level` itself (a channel's or a series' own files, `<channel>/_/_` and `<channel>/<series>/_`, with all below it); either when it is not said. */
export type SpaceOf = "unit" | "level";

/** What a unit and every unit below it take, and whether each can be made again; null when the unit is not in the library. Reads only. */
export declare function unitSpace(root: string, ref: UnitRef, options?: { as?: SpaceOf }): Promise<UnitSpace | null>;
/** The same of a channel's source, which is no unit. */
export declare function sourceSpace(root: string, channel: string, source: string): Promise<UnitSpace>;

/**
 * Drop the kept versions past a rule and, when asked, what can be made again;
 * with `dryRun`, only say what would go. Null when the unit is not in the
 * library. Throws, with nothing dropped, for a drop whose `origin` is not
 * `human`, FreeingUnderWay, UnitElsewhere, LinkUntold, and RecordUnreadable (kept-pointers.mjs) when a
 * record that may point at a version cannot be read.
 */
export declare function freeSpace(root: string, ref: UnitRef, request: SpaceFreeRequest, by?: {
  /** What `ref` may name. */
  as?: SpaceOf;
  /** Who asks: only `human` drops. */
  origin?: Origin;
  /** The step the line is part of. */
  correlationId?: string;
  /** The engine's YAML parser, for the records that are YAML: needed unless `keptVersions` is false. */
  parseYaml?: (text: string) => unknown;
  /** Remove the media index in a folder, under its own lock: needed for a drop that asks it. An error whose `code` is `busy` is said as such. */
  removeMediaIndex?: (dir: string) => Promise<void>; // on a thread of its own: it takes no place of the gate (disk.mjs, removeApart)
  /** Stops it after the file it is at; what went until then is said. A dry run is ended with its reason. */
  signal?: AbortSignal;
  /** How long a disk is waited for, for a test: ANSWER_MS of disk-gate.mjs. */
  answerMs?: number;
  warn?: (message: string) => void;
  /** The time, for a test. */
  now?: () => number;
}): Promise<SpaceFreed | null>;

/** Say in their journals what runs that were killed had dropped; how many are left, being still at work or impossible to say now. */
export declare function sayLeftFreeing(root: string, options?: { warn?: (message: string) => void; answerMs?: number }): Promise<number>;

/**
 * TypeScript bindings generated from unit-space.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/unit-space.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey } from "./agent-session.js";
import type { GatewayError } from "./gateway-error.js";

export type SpaceKey = UnitKey;

export type SpaceLevel = "episode" | "film" | "scene" | "shot" | "source" | "channel" | "series";

export interface Again {
  possible: boolean;
  /** How, and what it costs in money and time; or why it cannot. A sentence a person reads. */
  how: string;
}

export interface KeptFile {
  /** The unit whose file it is. */
  unit: SpaceKey;
  /** The file, in its unit. It may not be there any more. */
  path: string;
  count: number;
  bytes: number;
  /** When the one kept longest was kept: when the file stopped holding it, not when it was written. */
  oldest: string;
  newest: string;
  /** Where its unit really is, when the unit is a link: the folder's path in the library, which can be another channel's; null when it is out of the library, where it is measured and never freed. Absent when the unit is at its address. */
  folder?: string | null;
  /** Present on a record whose history another guarantee reads (ADR-0095): none of its versions is ever freed. Only in `UnitSpace`: they are never among what goes. */
  why?: "history";
}

export interface NotMeasured {
  what: "cutPieces" | "levelFiles" | "otherCaches";
  /** What it is. A sentence a person reads. */
  why: string;
}

export interface Stray {
  /** Whose folder it is in. */
  what: "keptVersions" | "previews" | "mediaIndex" | "proxies" | "mediaMeasures" | "cutHistory" | "sections";
  /** The unit, by its key; or the channel or the film, or another folder of the library, whose folder it is. */
  of: string;
  /** The file, from there. */
  path: string;
}

export interface SectionFile {
  unit: SpaceKey;
  path: string;
}

export interface UnitSpace {
  unit: SpaceKey;
  level: SpaceLevel;
  /** All that is measured here together, which is not all the unit takes beside its files: `notMeasured` says what is left out, and is to be shown with it. The channel's index is counted whole for each of its episodes. */
  bytes: number;
  /** The earlier contents of the files, which undo, redo and restore put back. Bytes are the contents' sizes: a file system that shares blocks between copies may have less on disk. */
  keptVersions: {
    count: number;
    bytes: number;
    oldest: string | null;
    /** The largest first. */
    files: KeptFile[];
    again: Again;
  };
  /** The frames an editor was shown of the units' cuts (`.cache/previews/`). */
  previews: {
    files: number;
    bytes: number;
    again: Again;
  };
  /** The index by which media are found by what they show (`.cache/media-index/`). */
  mediaIndex: {
    /** The channel or the film whose index it is: one, for all its units. */
    of: string;
    files: number;
    bytes: number;
    again: Again;
  };
  /** The proxies of the files, the light copies a page scrubs and plays a cut's draft from (`.cache/media/<hash>/proxy.mp4`, ADR-0111). */
  proxies: {
    /** The channel or the film whose proxies they are: kept by a file's bytes, so one for all its units. */
    of: string;
    files: number;
    bytes: number;
    /** Those being made now, and those a gateway that was killed left: counted in the unit's `bytes` and not in `files` and `bytes` here, never freed by asking. What was left is removed when a gateway starts. */
    halfMade: {
    files: number;
    bytes: number;
  };
    again: Again;
  };
  /** What is measured of the files and what they are drawn small by: a poster, a contact sheet, the drawing of a sound (`.cache/media/<hash>/`, ADR-0081). */
  mediaMeasures: {
    /** The channel or the film whose files they are of: kept by a file's bytes, so one for all its units. */
    of: string;
    files: number;
    bytes: number;
    /** Those being made now, and those a gateway that was killed left: counted in the unit's `bytes` and not in `files` and `bytes` here, never freed by asking. What was left is removed when a gateway starts. */
    halfMade: {
    files: number;
    bytes: number;
  };
    again: Again;
  };
  /** The cuts that the units' cuts replaced, which an undo and a redo put back (`.cut/history/`, ADR-0112): the last 200 steps of each. Never freed: without them nothing done to a cut can be taken back. */
  cutHistory: {
    files: number;
    bytes: number;
    again: Again;
  };
  /** The files the sections of an episode were rendered to (`output/sections/`, ADR-0117), by their bytes: one put there by hand, or written over since, is among `strays`. Those of sections the episode no longer has among them. The records of what each was made from are small, stay, and are not counted. None in a film. */
  sections: {
    files: number;
    bytes: number;
    /** How many of them their episode's cut cites, which freeing space keeps unless a person asks for them too. Null when it is not known: a cut that is there cannot be read (`unread`). */
    citedByCut: number | null;
    /** Those files, in order. */
    cited: SectionFile[];
    /** The episodes whose cut is there and cannot be read: which of their files it cites is not known, and each is taken as cited. */
    unread: SpaceKey[];
    again: Again;
  };
  /** The whole lists of what the agent's turns touched and could not record (`journal/turns/`). Never freed. */
  turnRecords: {
    files: number;
    bytes: number;
    oldest: string | null;
    again: Again;
  };
  /** What tools made and could not put in place (`.cache/recovered/`). Cleared by hand, never freed here. */
  recovered: {
    files: number;
    bytes: number;
    oldest: string | null;
    again: Again;
  };
  /** What the engine keeps beside the files and `bytes` does not count, whether or not there is any; `cutPieces` of an episode only once its cut has been rendered (ADR-0116). */
  notMeasured: NotMeasured[];
  /** What is in the folders measured and is not the engine's. */
  strays: Stray[];
}

export interface SpaceFreeRequest {
  /** True: say what the same request would drop, and change nothing. False, the drop itself, is the operator's alone, and cannot be undone. */
  dryRun: boolean;
  /** Only versions replaced more than this many days ago go. */
  olderThanDays?: number;
  /** Of each file, this many of the last replaced always stay, however old. */
  keepLast?: number;
  /** False: no kept version goes. */
  keptVersions?: boolean;
  /** True: every preview goes. */
  previews?: boolean;
  /** True: the channel's or the film's whole index goes, for all its units. */
  mediaIndex?: boolean;
  /** True: every proxy of the channel's or the film's files goes, for all its units. Each is made again when it is asked for. */
  proxies?: boolean;
  /** True: what is measured of the channel's or the film's files goes, posters, sheets and the drawings of sounds, for all its units. Each is made again when the file is shown. */
  mediaMeasures?: boolean;
  /** True: the files the episodes' sections were rendered to go, but for those a cut cites, and all of an episode whose cut cannot be read, which stay and are said (`kept`). One put there by hand, or written over since, stays, and is among `strays`. The record of what each was made from stays, and says that it was freed. Each is made again by rendering its section. */
  sections?: boolean;
  /** True, with `sections`: those a cut cites go too, and those of an episode whose cut cannot be read. Until each is rendered again a cut that cites one has no picture for it. */
  citedSections?: boolean;
}

export interface Spared {
  /** `last`: among the last of its file; `recent`: not replaced long enough ago; `history`: of a record whose history another guarantee reads, a reference picture's or a research source's, none of which ever goes; `step`: a step of several files that a process was stopped in names it, to be finished or undone (ADR-0106); `held`: the bytes the file holds now; `approval`: a stage's review stands on it; `take`: a take does; `release`: a character's release does; `record`: another record of the channel or the film names it by its hash. The first that holds, in this order, is the one said. */
  why: "last" | "recent" | "history" | "step" | "held" | "approval" | "take" | "release" | "record";
  count: number;
  bytes: number;
}

export interface Skipped {
  what: "unit" | "keptVersions" | "mediaIndex" | "proxies" | "mediaMeasures" | "sections";
  unit?: SpaceKey;
  path?: string;
  /** `busy`: it was being changed at that moment; `failed`: the system refused, and the gateway's log says why: ask again. `elsewhere`: the `unit`, or the channel or film whose media index it is, is a link out of the library, and nothing of it is ever freed from here. */
  why: "busy" | "failed" | "elsewhere";
}

export interface SpaceFreed {
  unit: SpaceKey;
  level: SpaceLevel;
  dryRun: boolean;
  /** What was asked, the defaults filled in. */
  rule: {
    olderThanDays: number;
    keepLast: number;
    keptVersions: boolean;
    previews: boolean;
    mediaIndex: boolean;
    proxies: boolean;
    mediaMeasures: boolean;
    sections: boolean;
    citedSections: boolean;
  };
  /** All that went, or would. */
  bytes: number;
  /** The versions that went, or would, file by file. */
  keptVersions: {
    count: number;
    bytes: number;
    /** The largest first. */
    files: KeptFile[];
    again: Again;
  };
  /** The versions that stay, by why. */
  spared: Spared[];
  /** In a dry run, which waits for nothing, only what is `elsewhere`. */
  skipped: Skipped[];
  /** Null when they were not asked to go. */
  previews: {
    files: number;
    bytes: number;
    again: Again;
  } | null;
  /** Null when it was not asked to go. */
  mediaIndex: {
    files: number;
    bytes: number;
    again: Again;
  } | null;
  /** Null when they were not asked to go. */
  proxies: {
    files: number;
    bytes: number;
    again: Again;
  } | null;
  /** Null when they were not asked to go. */
  mediaMeasures: {
    files: number;
    bytes: number;
    again: Again;
  } | null;
  /** Null when they were not asked to go. */
  sections: {
    /** How many went, or would. */
    files: number;
    bytes: number;
    /** Those that stay for a cut, and what they take: none with `citedSections`. */
    kept: {
    files: number;
    bytes: number;
    /** In order. */
    each: ({
    unit: SpaceKey;
    path: string;
    /** `cited`: a clip of its episode's cut cites it, one turned off included. `unread`: that cut is there and cannot be read, so each file of the episode is taken as cited. */
    why: "cited" | "unread";
  })[];
  };
    /** How many of those that went their episode's cut cites, which has no picture for them until each is rendered again: none without `citedSections`. Null when it is not known: some are of an episode whose cut cannot be read. */
    citedByCut: number | null;
    /** Those that went and are cited, in order. */
    cited: SectionFile[];
    /** The episodes whose cut is there and cannot be read: which of their files it cites is not known, and each is taken as cited. */
    unread: SpaceKey[];
    again: Again;
  } | null;
  /** That it cannot be undone. */
  note: string;
  /** The run's id, as the journal's `space-freed` line has it. Not of a dry run. */
  run?: string;
  /** True when the gateway stopped before all was gone through. Not of a dry run. */
  stopped?: boolean;
  /** Whether the journal has the line. False when nothing went, or when it could not be written: it is then written later. Not of a dry run. */
  journaled?: boolean;
  /** What is in the folders gone through and is not the engine's: left where it is. */
  strays: Stray[];
}

export type SpaceErrorCode = "BAD_REQUEST" | "OPERATOR_REQUIRED" | "UNIT_NOT_FOUND" | "FILE_BUSY" | "ENGINE_FOLDER" | "RECORD_UNREADABLE" | "UNIT_ELSEWHERE" | "LINK_NOT_TOLD";

export type SpaceRefusal = GatewayError & {
  error?: SpaceErrorCode;
};

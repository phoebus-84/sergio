// What still points at a kept version (ADR-0094), beside kept-pointers.mjs.

/** A record is there, or may be, and cannot be read: nothing may be dropped. `record` is its path in the library; `records`, every one that is so for the same reason. */
export declare class RecordUnreadable extends Error {
  constructor(record: string, why: string, more?: { cause?: unknown; records?: string[] });
  readonly code: "RECORD_UNREADABLE";
  readonly record: string;
  readonly records: string[];
}

/** How many folders are looked at, and records read, behind one link out of the library before the read stops, naming it. */
export declare const MOST_OUTSIDE: number;

/** Whether a file, by its path in its level, is a record whose history another guarantee reads: none of its versions is ever dropped. */
export declare function isHistoryRecord(path: string): boolean;
/** The longest record read out of the library, in bytes. */
export declare const MOST_OUTSIDE_BYTES: number;
/** Which folder at the library's top a real path is in; null for one outside, and for the library itself. `library` is its real path. */
export declare function topOf(library: string, real: string): string | null;
/** A link of a channel that is not read leaves the library, and comes back in to what is being freed. `link` is its path in the library. */
export declare class LinkComesBack extends Error {
  constructor(link: string);
  readonly link: string;
}
/** It could not be told whether a link of a channel that is not read leads back into the library. */
export declare class LinkNotTold extends Error {
  constructor(link: string, why: string);
  readonly link: string;
}
/** The channels and films whose records can name a file of those in `about`: themselves, and every one with a link into one of these. Throws LinkComesBack, LinkNotTold, and NotAnswering (disk-gate.mjs) when a disk does not answer. */
export declare function projectsAbout(root: string, about: Iterable<string>, options?: { signal?: AbortSignal; answerMs?: number; most?: number }): Promise<string[]>;

/** Read every record of some channels and films, links followed as the engine follows them: answers why the version of `revision` of the file at `real` must stay, or null. */
export declare function keptPointers(root: string, projects: readonly string[], options: { parseYaml: (text: string) => unknown; signal?: AbortSignal; answerMs?: number; most?: number; mostBytes?: number }): Promise<(revision: string, real: string) => "history" | "approval" | "take" | "release" | "record" | null>;

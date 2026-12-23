// What still points at a kept version (ADR-0094), beside kept-pointers.mjs.

/** A record is there, or may be, and cannot be read: nothing may be dropped. `record` is its path in the channel's or the film's folder. */
export declare class RecordUnreadable extends Error {
  constructor(record: string, why: string, cause?: unknown);
  readonly code: "RECORD_UNREADABLE";
  readonly record: string;
}

/** How many files and folders are looked at behind one link out of the library before the read stops, naming it. */
export declare const MOST_OUTSIDE: number;

/** Read every record of a channel or a film, links followed as the engine follows them: answers why the version of `revision` of the file at `real` must stay, or null. */
export declare function keptPointers(root: string, project: string, options: { parseYaml: (text: string) => unknown; signal?: AbortSignal; most?: number }): Promise<(revision: string, real: string) => "approval" | "take" | "release" | "record" | null>;

// The records only the engine writes (#264): which a path is.
// Kept alongside engine-records.mjs so TypeScript consumers get the same contract.

/** Which record a path is. */
export type EngineRecord = "journal" | "agent-session" | "sheet-review" | "reference" | "reference-snapshot" | "reference-source" | "revisions" | "locks" | "steps" | "staging" | "turns" | "pairings" | "rentals" | "requests" | "place-set" | "place-jobs" | "media-copies" | "cut-history" | "cut-work" | "sections" | "render-cache";
/** The folder of a level's earlier contents (file-revisions.mjs). */
export declare const REVISIONS_DIR = ".revisions";
/** The folder of a unit's lock files, and of the library's (file-locks.mjs). */
export declare const LOCKS_DIR = ".locks";
/** The folder of a unit's open turns (turn-files.mjs, ADR-0090), in its cache, forward-slashed. */
export declare const TURNS_DIR: ".cache/turns";
/** The folder of a unit\'s steps under way, or left undone (ADR-0106). */
export declare const STEPS_DIR: "journal/steps";
/** The folder of a project where its files' measures and light copies are kept (ADR-0111). */
export declare const MEDIA_COPIES_DIR: ".cache/media";
/** The folder of a unit where the cuts its cut replaced are kept (ADR-0112). */
export declare const CUT_HISTORY_DIR: ".cut/history";
/** The folder of a unit where the lines of its renders wait for a journal that could not be written. */
export declare const CUT_JOURNAL_DIR: ".cache/media/cut-journal";
/** The lock of whoever writes a unit's cut. */
export declare const CUT_LOCK_PATH: "artifacts/cut.json.lock";
/** The lease of whoever renders a film, or an episode. */
export declare const RENDER_LEASE_PATH: ".cut/render.lease.json";
/** The folder of a unit where what its cut's renders are made from is kept, and the one where they are laid out. */
export declare const CUT_PIECES_DIR: ".cache/media/cut-pieces";
/** Where they were kept before: read by nothing, and taken away by a render of the unit's cut. */
export declare const EARLIER_PIECES_DIR: ".cut/pieces";
export declare const CUT_SCRATCH_DIR: ".cut/scratch";
/** The folder of an episode where the files of its sections are (ADR-0117). */
export declare const SECTIONS_DIR: "output/sections";
/** The folder of an episode where the engine records what each of those was made from. */
export declare const SECTIONS_HELD: Readonly<{ freedWhenGone: true }>;
export declare const RENDER_CACHES: Readonly<{ render: string; sections: string }>;
export declare const RENDER_CACHE_KINDS: readonly string[];
export declare const SECTION_RECORDS_DIR: ".cut/sections";
/** The name one process at a time holds to make or free the sections of the episode whose real folder is `dir`. */
export declare const sectionsHold: (dir: string) => string;
/** The folder of a unit where its tools at work make things (unit-outputs.mjs). */
export declare const STAGING_DIR = ".making";
/** The folder of the library's proven pairings (model-pairings.mjs, ADR-0102). */
export declare const PAIRINGS_DIR: ".pairings";
/** The folder of the library where its machines, its own ledger and its runs are kept. */
export declare const RENDER_DIR: ".render";
/** The folder of a channel, a film and the library with who decides there (people.mjs): a person's. */
export declare const PEOPLE_DIR: ".people";
/** Whether a path, by its names from the library's folder, is that folder or in it. */
export declare function isPeoplePlace(parts: readonly string[]): boolean;
/** What the engine records of rented machines there: folders, with all they hold, and files (ADR-0115). */
export declare const RENTAL_FOLDERS: readonly string[];
export declare const RENTAL_FILES: readonly string[];
/** What a person writes there that says what is paid (ADR-0115). */
export declare const PRICE_FILES: readonly string[];
/** The folder of a level where the keys of the requests that started its work are kept (ADR-0103). */
export declare const REQUESTS_DIR = ".requests";
/** Whether a path, by its names, is in a folder that only the engine reads: a level's `.requests` (ADR-0103), its case folded. */
export declare function isUnread(parts: readonly string[]): boolean;
/** The case a name is compared in: folded where the file system folds it. */
export declare const foldName: (name: string, folds: boolean) => string;
/**
 * A name as the widest of the disks that do not tell names apart takes it: what a
 * name is compared by where the question is whether a change is held, and never
 * whether a path is inside a folder, or two files are one.
 */
export declare const guardedName: (name: string) => string;
/** Where a level keeps the pictures it is made after, and how the record of one is named (research.mjs). */
export declare const REFERENCES_DIR = "references";
export declare const REFERENCE_SUFFIX = ".reference.json";
/** Where a unit keeps its review threads, a file each. */
export declare const REVIEWS_DIR = "reviews";
/** Whether a file of that folder is one, by its name. */
export declare const isThreadName: (name: string) => boolean;
/** Whether a path, by its names from the library's folder, is where a unit's review thread is read. */
export declare const isThreadPlace: (parts: readonly string[], isFilm: boolean) => boolean;
/** Whether a name is that of a production's cast, `cast.yaml`, however it is spelled. */
export declare const isCastName: (name: string) => boolean;
/** Whether a path, by its names from the library's folder, is where a production's cast is read: of a series, of a film or of one of its scenes. */
export declare const isCastPlace: (parts: readonly string[], isFilm: boolean) => boolean;
/** Whether a path, by its names from the library's folder, is where a character's record is read: of a channel, a film, a series or a scene. */
export declare const isCharacterPlace: (parts: readonly string[], isFilm: boolean) => boolean;
/** Whether a name is that of a place's record, `location.yaml`, however it is spelled. */
export declare const isPlaceName: (name: string) => boolean;
/** Whether a path, by its names from the library's folder, is where the record of a place is read: of a channel or of a series. */
export declare const isPlaceRecord: (parts: readonly string[], isFilm: boolean) => boolean;
/** What of a level's files is not the agent's to write as any file. */
export type PersonsRecord = "cut-record" | "reference-picture" | "review-thread" | "cast" | "location" | "character";
/** Whether a file of this name may be one of them, wherever it is. */
export declare const isPersonsName: (name: string) => boolean;
/** Which of them a path is the place of, by its names from the library's folder; `level`, how many of these are the folder of the level it is of. */
export declare function personsRecordAt(parts: readonly string[], isFilm: boolean): { record: PersonsRecord; level: number } | null;
/** The same of a path that is one's place, or goes through it. */
export declare function personsRecordOn(parts: readonly string[], isFilm: boolean): { record: PersonsRecord; level: number } | null;
/** Those that are a folder of a level, with all it holds, by their place in it. */
export declare const RECORD_FOLDERS: readonly (readonly [EngineRecord, string])[];
/** The records that are one file of a unit, by their place in it. */
export declare const RECORD_FILES: Readonly<Record<"journal" | "agent-session" | "sheet-review", string>>;
/**
 * The record a path is, by its names (a level's path, or a whole one): null
 * when it is none. With `folds`, names are compared as a file system that
 * folds case compares them, so `Journal/Events.jsonl` is the journal there and
 * another file where case is kept.
 */
export declare function engineRecordAt(parts: readonly string[], folds?: boolean): EngineRecord | null;
/**
 * The record a path is, and how many of its first names are the folder it
 * belongs to: the unit whose journal it is, the series whose reference, the
 * level whose store. A folder moved or deleted whole with that one in it
 * takes the record with its owner, unchanged, as a unit renamed or deleted
 * always has (ADR-0073: the cut and its record travel with their unit).
 */
export declare function engineRecordIn(parts: readonly string[], folds?: boolean): {
  record: EngineRecord;
  owner: number;
} | null;
/** Whether each kind goes with its channel when that is shared, or stays on the machine it was made on. */
export declare const RECORD_TRAVELS: Readonly<Record<EngineRecord, boolean>>;
/** The part of a level's earlier contents that travels, by its names; the last is any name so ending. */
export declare const REVISIONS_THAT_TRAVEL: readonly string[];
/** Folders that stay whole on the machine, with the records they hold. */
export declare const LOCAL_FOLDERS: readonly string[];
/** Whether `dir/name` is a unit's record of its session with the agent. */
export declare function isAgentSessionRecord(dir: string, name: string): boolean;

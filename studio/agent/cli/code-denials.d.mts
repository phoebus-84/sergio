/**
 * Claude Code permission rules that keep the producer from editing Sergio:
 * `Edit(//<root>/**)`, or, when `library` lives inside `root`, one rule for
 * each entry beside the library and beside every folder that holds it.
 * Both paths are real (links resolved) and absolute.
 */
export declare function codeDenials(root: string, library: string): string[];

/** Rules that keep Claude Code's own edit tools off research's records in `library` (real, absolute): reference pictures', sources', and their earlier versions; off what the engine keeps of cuts and renders; and off a unit's journal. */
export declare function recordDenials(library: string): string[];

/** Whether a path relative to a library is one of those records. */
export declare function isResearchRecord(path: string): boolean;
/** Whether a path relative to a library is one of the records of an episode's sections, or of what is kept of a cut and of renders, which only the engine writes (ADR-0116, ADR-0117). */
export declare function isSectionRecord(path: string): boolean;
/** Whether a path relative to a library is one of the files that say whose decisions count, a person's to write (ADR-0127). */
export declare function isPeopleFile(path: string): boolean;
/** Whether a path relative to a library is a unit's journal. */
export declare function isJournal(path: string): boolean;

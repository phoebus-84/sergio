// Whose the records of an episode's renders are (ADR-0117).
// Kept alongside cache-mark.mjs so TypeScript consumers get the same contract.

/** The mark, by its place in the unit. */
export declare const CACHE_MARK_PATH: string;
/** The guard these folders have now. */
export declare const CACHE_GUARD: number;
/** All that is believed for who writes it, by its place in the unit. */
export declare const MARKED_FOLDERS: readonly string[];
/** What is kept in the unit's folder could not all be taken away: it is not marked, and nothing of it is used. */
export declare class CacheNotEmptied extends Error {
  constructor(why: string);
  readonly code: "RENDER_CACHE";
}
/** Whether what is kept in the folder of the unit at `dir` was kept under this guard. Only read. */
export declare function isCacheMarked(dir: string): Promise<boolean>;
/** Throw EngineFolderRefused where `markCache` would for a link or a file; takes nothing away, and leaves no mark. */
export declare function requireMarkable(dir: string): Promise<void>;
/** Have the unit at `dir`, of the library at `root`, marked, what is there already taken away first. Throws CacheNotEmptied where it cannot be, EngineFolderRefused (ENGINE_FOLDER) where one of those folders, a name on the way to one, or `.locks` is a link or a file, and FilesBusyError where another change holds the unit. */
export declare function markCache(root: string, dir: string, most?: { files: number; ms: number }): Promise<void>;

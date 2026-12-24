// Type declarations for the guard of a path inside a folder (path-guard.mjs, #280).

export interface TrustCheck {
  /** Whether the check passed. */
  allowed: boolean;
  /** Human-readable reason if rejected. */
  reason?: string;
  /** Machine-readable error code. */
  code?: string;
  /**
   * When allowed: the place checked, every symbolic link below the guarded
   * folder resolved, spelled under that folder as the caller gave it (so a
   * library reached through a link keeps its spelling, and a path relative
   * to the unit stays one). Read and write this one, not the path as asked.
   */
  resolved?: string;
}

/** The code of a path whose text stays inside but whose real place does not. */
export declare const PATH_LINK_ESCAPE: "PATH_LINK_ESCAPE";

/** The code of a path into a folder that only the engine reads: a level's `.requests` (ADR-0103). */
export declare const PATH_ENGINE_ONLY: "PATH_ENGINE_ONLY";

/** Whether `real` is in such a folder, by its names below `realRoot`. */
export declare function isEngineOnly(realRoot: string, real: string): boolean;

/** A path with every symbolic link in it resolved, whether or not it is there yet. */
export declare function realPathOf(target: string, depth?: number): Promise<string>;

/** Whether one of a path's segments is `..`; a name with two dots in it is a name. */
export declare function climbs(target: string): boolean;

/** Whether `inner` is `outer` or below it; both absolute. */
export declare function isWithin(outer: string, inner: string): boolean;

/** Where `target` really is, and whether that is inside the real place of `root`. */
export declare function realPlaceWithin(root: string, target: string): Promise<{ inside: boolean; real: string; realRoot: string }>;

/** Validate a path is within a root, by its text and by its real place; `within` names the root in a refusal. */
export declare function guardPath(libraryRoot: string, targetPath: string, within?: string): Promise<TrustCheck>;

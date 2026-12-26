// Type declarations for where a file of a unit is written (write-place.mjs, #280, ADR-0104).

/** A path that is not where it must be; `code` is the guard's (path-guard.mjs). */
export declare class PathRefused extends Error {
  constructor(message: string, code: string);
  readonly code: string;
}

/** Where to write `target`, a file or folder of the unit at `unitDir`, in the library at `libraryRoot`; throws PathRefused when it is really elsewhere. */
export declare function writePlace(libraryRoot: string, unitDir: string, target: string): Promise<string>;

/** writePlace, for code that cannot wait. */
export declare function writePlaceSync(libraryRoot: string, unitDir: string, target: string): string;

/** realPathOf (path-guard.mjs), for code that cannot wait. */
export declare function realPathOfSync(target: string, depth?: number): string;

/** Refuse `target` (PathRefused, `LINK_TO_NOTHING`) where a link that leads to nothing is, or is on the way to it. */
export declare function refuseLinkToNothing(libraryRoot: string, target: string): void;

// A folder of a level the engine makes for itself (ADR-0088).
// Kept alongside engine-folder.mjs so TypeScript consumers get the same contract.

/** One of the engine's own folders is a link, or a file: nothing was written or removed through it. */
export declare class EngineFolderRefused extends Error {
  constructor(at: string);
  readonly code: "ENGINE_FOLDER";
}
/** The folder `names` below `level`, each name of it looked at and a real folder; null when one is not there. Throws EngineFolderRefused for a link, wherever it leads. */
export declare function engineFolder(level: string, ...names: string[]): Promise<string | null>;
/** The same, made where it is not there. `level` is there already. */
export declare function makeEngineFolder(level: string, ...names: string[]): Promise<string>;
/** `engineFolder`, for a caller that cannot wait. */
export declare function engineFolderSync(level: string, ...names: string[]): string | null;
/** `makeEngineFolder`, for a caller that cannot wait. */
export declare function makeEngineFolderSync(level: string, ...names: string[]): string;

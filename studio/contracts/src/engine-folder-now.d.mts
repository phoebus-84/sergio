// The two of engine-folder.mjs, for a caller that cannot wait.
// Kept alongside engine-folder-now.mjs so TypeScript consumers get the same contract.

/** `engineFolder`, for a caller that cannot wait. */
export declare function engineFolderSync(level: string, ...names: string[]): string | null;
/** `makeEngineFolder`, for a caller that cannot wait. */
export declare function makeEngineFolderSync(level: string, ...names: string[]): string;

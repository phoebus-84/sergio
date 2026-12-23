// What still points at a kept version (ADR-0094), beside kept-pointers.mjs.

/** Read every record of a project (a channel's folder, or a film's): answers why the version of `revision` of the file at `real` must stay, or null. Throws when a record cannot be read. */
export declare function keptPointers(projectDir: string, signal?: AbortSignal): Promise<(revision: string, real: string) => "approval" | "take" | "release" | "record" | null>;

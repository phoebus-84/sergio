// A file's earlier contents, kept beside the work.
// Kept alongside file-revisions.mjs so TypeScript consumers get the same contract.

import type { RevisionMeta } from "../bindings/ts/level-files.ts";
import type { StorePlace } from "./file-place.mjs";

/** Files larger than this are recorded as metadata only, never copied: the one limit of a text. */
export declare const MAX_SNAPSHOT_BYTES = 8388608;
/** One stored state of a file: RevisionMeta of level-files.schema.json (#191). */
export type { RevisionMeta };
/** Where one file's earlier contents are: the place new ones are kept first, then older places, read only. */
export type FileStore = readonly StorePlace[];
/**
 * Snapshot a file's current content before it is overwritten or deleted.
 *
 * Returns null when there is nothing to snapshot, which is the normal case for
 * a file being created for the first time.
 */
export declare function recordRevision(places: FileStore, absPath: string, reason?: RevisionMeta["reason"]): Promise<RevisionMeta | null>;
/** Every snapshot of a file, from every place it was kept, newest first; one kept in two places once. */
export declare function listRevisions(places: FileStore): Promise<RevisionMeta[]>;
/**
 * Where one snapshot's bytes are, with their size; null when there is no such
 * snapshot, or it was too large to keep. For a reader that streams them
 * rather than holding them (#234).
 */
export declare function revisionFile(places: FileStore, id: string): Promise<{
  file: string;
  size: number;
} | null>;
/** The bytes of one snapshot, or null when it was too large to keep. */
export declare function readRevision(places: FileStore, id: string): Promise<Buffer | null>;
/**
 * Restore a snapshot over the live file.
 *
 * The current content is snapshotted first, so restoring is undoable and no
 * version is ever lost.
 */
export declare function restoreRevision(places: FileStore, absPath: string, id: string): Promise<{
  restored: RevisionMeta | null;
  previous: RevisionMeta | null;
} | null>;

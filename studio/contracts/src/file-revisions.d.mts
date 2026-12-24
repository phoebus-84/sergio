// A file's earlier contents, kept beside the work.
// Kept alongside file-revisions.mjs so TypeScript consumers get the same contract.

import type { RevisionMeta } from "../bindings/ts/level-files.ts";
import type { StorePlace } from "./file-place.mjs";

/** The revision of a file's bytes: the first 16 hex digits of their SHA-256. Streamed: a file can be a render. */
export declare function revisionOfFile(file: string): Promise<string>;
/** One stored state of a file: RevisionMeta of level-files.schema.json (#191). */
export type { RevisionMeta };
/** Where one file's earlier contents are: the place new ones are kept first, then older places, read only. */
export type FileStore = readonly StorePlace[];
/**
 * Snapshot a file's current content before it is overwritten or deleted,
 * whatever its size and type (ADR-0084): as bytes of its own, by a reflink or
 * a copy, never read into memory. Throws when it cannot be kept.
 *
 * Returns null when there is nothing to snapshot, which is the normal case for
 * a file being created for the first time.
 */
export declare function recordRevision(places: FileStore, absPath: string, reason?: RevisionMeta["reason"]): Promise<RevisionMeta | null>;
/** Keep a content already hashed, at `copy` or its bytes, as recordRevision keeps a file's. */
export declare function recordCopy(places: FileStore, copy: string | Uint8Array, kept: { mtimeMs: number; size: number; revision: string }, reason?: RevisionMeta["reason"]): Promise<RevisionMeta>;
/** Remove the copies that changes of a file left half made in its store when they were stopped, under its lock; `gone` is asked before the first is. */
export declare function removeHalfKept(places: FileStore, gone: () => Promise<void>): Promise<void>;
/** Whether a name is a snapshot's id: what its bytes are called in a store. */
export declare function isRevisionId(name: string): boolean;
/** Every snapshot of a file, from every place it was kept, newest first; one kept in two places once. One whose bytes are no longer kept is listed too: `contentAvailable: false`, and `droppedAt` when a person freed its space (ADR-0094). */
export declare function listRevisions(places: FileStore): Promise<RevisionMeta[]>;
/**
 * Where one snapshot's bytes are, with their size; null when there is no such
 * snapshot, or only its record was kept (a file over 8 MiB, before ADR-0084).
 * For a reader that streams them rather than holding them (#234).
 */
export declare function revisionFile(places: FileStore, id: string): Promise<{
  file: string;
  size: number;
} | null>;
/** The revision a kept content's id says, when its bytes are not those any more; null when they are. */
export declare function damagedRevision(file: string, id: string): Promise<string | null>;
/** What there is of a snapshot whose bytes are not kept any more: when a person freed its space (null when nothing says so); null when its bytes are there, or it has no record. */
export declare function noLongerKept(places: FileStore, id: string): Promise<{ droppedAt: string | null } | null>;
/** The files a level's store holds an earlier content of, by their paths in the level, with `under` those in that folder; and what is there that the engine did not name. Follows no link; throws EngineFolderRefused when the store is one. */
export declare function storedFiles(levelDir: string, under?: string): Promise<{ files: string[]; strays: string[] }>;
/** An earlier content whose bytes are kept. */
export interface KeptVersion {
  id: string;
  /** The first 16 hex digits of its bytes' SHA-256, as its id says. */
  revision: string;
  /** When it was kept: when the file stopped holding it, in milliseconds. */
  keptAt: number;
  /** The content's size, and what its copies take: one kept in two places is two copies. */
  size: number;
  bytes: number;
  files: string[];
}
/** The earlier contents of a file whose bytes are kept, the last replaced first. */
export declare function keptOf(places: FileStore): Promise<KeptVersion[]>;
/** The id of each earlier content whose bytes are kept, by its revision: one reading of a folder. */
export declare function keptIdsOf(places: FileStore): Promise<Map<string, string>>;
/** Drop an earlier content for good, under its file's lock: its record says when and by which run, then its bytes go (ADR-0094). */
export declare function dropVersion(version: KeptVersion, by: { at: string; run: string }): Promise<void>;
/** What `run` dropped of a level's store, for one cut short to be said. */
export declare function droppedBy(levelDir: string, run: string, under?: string): Promise<{ path: string; id: string; bytes: number }[]>;

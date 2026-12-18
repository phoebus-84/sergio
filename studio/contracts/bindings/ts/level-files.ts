/**
 * TypeScript bindings generated from level-files.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/level-files.schema.json
 * Auto-generated — do not edit directly.
 */

export type Level = "channel" | "series" | "episode";

export type LevelPath = string;

export type ContentRevision = string;

export type SnapshotId = string;

export interface Presentation {
  viewer: "text" | "markdown" | "image" | "video" | "audio" | "model-3d" | "data-table" | "timeline" | "download";
  actions: ("edit" | "regenerate" | "compare" | "select" | "restore" | "download")[];
}

export interface FileEntry {
  name: string;
  path: LevelPath;
  kind: "file" | "directory";
  /** Its bytes; null for a folder. */
  size: number | null;
  updatedAt: string;
  /** Its media type as its name says it, when the gateway knows the name's extension; null for a folder or a name it does not know. */
  contentType: string | null;
  /** Null for a folder. */
  presentation: Presentation | null;
  /** Present, and true, when a .uiignore rule leaves it out and the listing was asked to show it anyway. */
  ignored?: true;
}

export interface LevelListing {
  level: Level;
  path: LevelPath;
  entries: FileEntry[];
  /** How many entries the .uiignore rules matched (a folder once, not what is in it). */
  ignored: number;
  showIgnored: boolean;
}

export type FileCreated = {
    path: LevelPath;
    kind: "file";
    revision: ContentRevision;
  } | {
    path: LevelPath;
    kind: "directory";
  };

export interface FilesUploaded {
  level: Level;
  uploaded: {
    path: LevelPath;
    size: number;
  }[];
}

export interface FileMoved {
  from: LevelPath;
  to: LevelPath;
}

export interface FileWritten {
  path: LevelPath;
  revision: ContentRevision;
  /** The stored state of what the write replaced, to restore it by; null when the file was new. A snapshot's id, not a content revision. */
  previousRevision: SnapshotId | null;
}

export interface RevisionMeta {
  id: SnapshotId;
  /** When the file was last changed before this state was kept. */
  createdAt: string;
  size: number;
  /** The state's content revision, or `size-` and its size when it was too large to keep. */
  revision: string;
  /** False when the file was too large to keep: its record alone was. */
  contentAvailable: boolean;
  /** What it was kept before. */
  reason: "edit" | "restore" | "delete";
}

export interface RevisionList {
  path: LevelPath;
  revisions: RevisionMeta[];
}

export interface RevisionRestored {
  path: LevelPath;
  restored: SnapshotId;
  /** Null when there was no file to keep. */
  previous: SnapshotId | null;
}

export interface FileDeleted {
  path: LevelPath;
  deleted: true;
}

export interface FileText {
  path: LevelPath;
  revision: ContentRevision;
  size: number;
  mtime: string;
  content: string;
}

export interface FolderListing {
  path: LevelPath;
  entries: ({
    name: string;
    "type": "file" | "directory";
    /** A file's bytes; absent for a folder. */
    size?: number;
    /** Absent when it could not be looked at. */
    mtime?: string;
  })[];
}

export type EpisodeFileRead = FileText | FolderListing;

export interface EpisodeFileWritten {
  path: LevelPath;
  revision: ContentRevision;
  size: number;
  mtime: string;
  /** A snapshot's id, as FileWritten's; null when the file was new. */
  previousRevision: SnapshotId | null;
}

export interface LevelFileWritten {
  ok: true;
  revision: ContentRevision;
  path: LevelPath;
}

export interface AssetList {
  /** As the file holds them, untyped: asset.schema.json says an attempt each, the select route reads a group of attempts each. */
  assets: unknown[];
  updatedAt?: string | null;
}

export interface AssetSelected {
  sceneId: string;
  selected: string;
  deselected: string[];
}

export interface FileRefusal {
  error: "operator";
  message: string;
  correlationId: string;
  details?: {
    /** The path refused, as the request named it (for a move, the side refused; for a folder, the file in it). */
    path: string;
  };
}

export type EngineRecord = "journal" | "agent-session" | "sheet-review" | "reference" | "reference-snapshot" | "reference-source" | "revisions";

export interface EngineRecordRefusal {
  error: "ENGINE_RECORD";
  message: string;
  correlationId: string;
  details: {
    /** The path refused, as the request named it; for a folder, the record in it, as a path of the level. */
    path: string;
    record: EngineRecord;
  };
}

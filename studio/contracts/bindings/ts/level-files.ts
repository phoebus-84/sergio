/**
 * TypeScript bindings generated from level-files.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/level-files.schema.json
 * Auto-generated — do not edit directly.
 */

import type { GatewayError, RequestKeyState } from "./gateway-error.js";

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
  linkedSettings?: LinkedSettings[];
}

export interface LinkedSettings {
  /** The `settings.yaml`, in the level's folder. */
  path: LevelPath;
  /** The file it is read from, from the library's top; null for one outside the library. */
  file: string | null;
  /** `agent.mode` (ADR-0073). */
  mode: "free" | "guarded" | null;
  /** What may be spent (ADR-0115). */
  budget: {
    limitMicros: number;
    currency: string;
  } | null;
  /** `sheet.approval`: who reviews an episode's layout sheet (ADR-0140). */
  sheet: "review" | "auto" | null;
  /** What of it cannot be told, and what then holds, in words to show; null where all can. */
  problem: string | null;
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
  /** The state's content revision; `size-` and its size where only its record was kept. */
  revision: string;
  /** Whether its bytes are there now. False when they are no longer kept: a person freed the space (ADR-0094, `droppedAt`); or when only its record ever was: a file over 8 MiB, before ADR-0084. */
  contentAvailable: boolean;
  /** When a person freed its space; only where `contentAvailable` is false. Nothing puts it back. */
  droppedAt?: string;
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

export interface MediaMeasure {
  /** The file, as the request named it. */
  path: LevelPath;
  /** The SHA-256 of the file's bytes the measure is of. */
  hash: string;
  /** A moving picture (with or without sound), a sound, a still picture, or anything else. */
  kind: "film" | "sound" | "picture" | "other";
  bytes: number;
  /** Its length; null for a picture, for `other`, and for a film or sound whose length FFprobe cannot say. */
  durationSeconds: number | null;
  /** The picture's size as it is shown (a rotated phone clip turned); null for a sound and for `other`. */
  width: number | null;
  height: number | null;
  /** Frames a second of a film; null otherwise. */
  fps: number | null;
  hasSound: boolean;
  /** A small still (JPEG, 320 pixels wide) of a film's middle or of a picture, fetched with the same credential: the same address with `?part=poster`. Null for a sound, for `other`, and when none could be made. */
  posterUrl: string | null;
  /** A film's contact sheet (JPEG: a grid of stamped stills, as footage has), made at its first ask: `?part=sheet`. Null for anything but a film with a length. */
  sheetUrl: string | null;
  /** The peaks of its sound (MediaPeaks): `?part=peaks`. Null without sound, and when they could not be made. */
  peaksUrl: string | null;
  /** Where the file's proxy stands, and where it is (ADR-0111). A measure asks for none: `?part=proxy` does. */
  proxy: MediaProxy;
  measuredAt: string;
  /** Why the file is `other`: not a media file, or what FFprobe said of it. */
  reason?: string;
}

export interface MediaProxy {
  /** `none`: no proxy is made of such a file, which a page shows or plays as it is (a picture, a sound in a container a page plays, anything that is not media); `absent`: none was asked for yet; `queued`: asked for, waiting for its turn; `making`: FFmpeg is making it; `ready`: it is at `url`; `failed`: it could not be made, and `reason` says why. */
  state: "none" | "absent" | "queued" | "making" | "ready" | "failed";
  /** Where the proxy is, or will be: a path under `/library/`, to be signed as any library path is (`POST /api/library/signatures`), since a media element sends no header; served with ranges. Something is there only when `state` is `ready`. Null when `state` is `none`. */
  url: string | null;
  /** How far the making is, from 0 to 1, while `state` is `making`; absent until FFmpeg has said, and for a film whose length is not known. */
  progress?: number;
  /** Why there is none, or why it failed: what FFmpeg said, by the file's name. */
  reason?: string;
}

export interface MediaPeaks {
  window: number;
  peaks: number[][];
}

export type FileRefusal = GatewayError & {
  error?: "operator";
  details?: {
    /** The path refused, as the request named it (for a move, the side refused; for a folder, the file in it). */
    path: string;
  };
};

export type EngineRecord = "journal" | "agent-session" | "sheet-review" | "reference" | "reference-snapshot" | "reference-source" | "revisions" | "locks" | "steps" | "staging" | "turns" | "pairings" | "rentals" | "requests" | "place-set" | "place-jobs" | "media-copies" | "cut-history" | "cut-work" | "sections" | "render-cache";

export type SetJobRefusal = GatewayError & {
  error?: "SET_JOB_UNDER_WAY";
  details: {
    /** The path refused, as the request named it. */
    path: string;
    /** The set's folder, as a path of its level. */
    set: string;
    /** The step the job makes; null when its note cannot be read, and whether one is under way is not known. */
    step: string | null;
    /** The episode that asked, `<channel>/<series>/<episode>`, which collects it; null for a film's, and when the note cannot be read. */
    askedBy: string | null;
  };
};

export type EngineRecordRefusal = GatewayError & {
  error?: "ENGINE_RECORD";
  details: {
    /** The path refused, as the request named it; for a folder, the record in it, as a path of the level. */
    path: string;
    record: EngineRecord;
    /** On a route that takes a request's key, when the request sent one: what became of it (ADR-0124). */
    requestKey?: RequestKeyState;
  };
};

/**
 * TypeScript bindings generated from footage-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/footage-answers.schema.json
 * Auto-generated — do not edit directly.
 */

export interface FootageClip {
  id: string;
  /** Relative to the unit's folder. */
  path: string;
  originalName: string;
  hash: string;
  bytes: number;
  kind: "video" | "audio" | "image";
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audio: {
    codec: string | null;
    channels: number | null;
    sampleRate: number | null;
  } | null;
  origin: "camera" | "recording" | "stock" | "generated" | "other";
  /** Kept as a link to where it was. */
  linked: boolean;
  tags: string[];
  notes: string;
  licence?: string;
  /** What it was shot for, in free words: a label, compared and shown, never a place in the library. */
  scene?: string;
  /** As `scene`. */
  shot?: string;
  ingestedAt: string;
  proxy?: string;
  sheet?: string;
  segments?: {
    start: number;
    end: number;
  }[];
  /** Its measured level. */
  loudness?: {
    integrated: number | null;
    truePeak: number | null;
    range: number | null;
  };
}

export interface FootageLogEntry {
  id: string;
  /** Relative to the unit's folder. */
  path: string;
  originalName: string;
  hash: string;
  bytes: number;
  kind: "video" | "audio" | "image";
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audio: {
    codec: string | null;
    channels: number | null;
    sampleRate: number | null;
  } | null;
  origin: "camera" | "recording" | "stock" | "generated" | "other";
  /** Kept as a link to where it was. */
  linked: boolean;
  tags: string[];
  notes: string;
  licence?: string;
  /** What it was shot for, in free words: a label, compared and shown, never a place in the library. */
  scene?: string;
  /** As `scene`. */
  shot?: string;
  ingestedAt: string;
  proxy?: string;
  sheet?: string;
  segments?: {
    start: number;
    end: number;
  }[];
  /** Its measured level. */
  loudness?: {
    integrated: number | null;
    truePeak: number | null;
    range: number | null;
  };
  url: string | null;
  proxyUrl: string | null;
  sheetUrl: string | null;
}

export type FootageLog = FootageLogEntry[];

export interface FootageIngest {
  files: string[];
  origin?: "camera" | "recording" | "stock" | "generated" | "other";
  tags?: string[];
  notes?: string;
  licence?: string;
  /** What it was shot for, in free words: a label, compared and shown, never a place in the library. */
  scene?: string;
  /** As `scene`. */
  shot?: string;
  /** Link to the files where they are instead of copying them. */
  link?: boolean;
  sheet?: boolean;
  segments?: boolean;
  proxy?: boolean;
}

export interface FootageRefused {
  /** Its place in the `files` asked, from 0: two may have one name. */
  index: number;
  /** Its name, without the folder it is in. */
  file: string;
  /** It is no media that can be read: a text under a clip's name, a file cut short. */
  error: "unreadable-media";
  /** Why, a sentence to show. */
  message: string;
}

export interface FootageIngested {
  results: {
    clip: FootageClip;
    /** False when the same bytes were in the log already: nothing was copied. */
    added: boolean;
    warnings: string[];
    /** What a clip already in the log lacked, made now: its contact sheet, its segments, its proxy, its loudness. Absent when it lacked nothing. */
    made?: string[];
    missing?: string[];
  }[];
  /** Absent when every file came in. */
  refused?: FootageRefused[];
}

export interface FootageNote {
  origin?: "camera" | "recording" | "stock" | "generated" | "other";
  tags?: string[];
  notes?: string;
  licence?: string;
  /** What it was shot for, in free words: a label, compared and shown, never a place in the library. */
  scene?: string;
  /** As `scene`. */
  shot?: string;
}

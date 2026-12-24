/**
 * TypeScript bindings generated from narration-takes.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/narration-takes.schema.json
 * Auto-generated — do not edit directly.
 */

import type { ModelBinding } from "./model-profile.js";

export type ContentHash = string;

export type LocalId = string;

export interface AudioRef {
  path: string;
  hash: ContentHash;
  durationSeconds: number;
}

export interface Voice {
  /** Open vocabulary, e.g. elevenlabs, qwen3-tts-local. */
  provider: string;
  model?: string;
  voiceId?: string;
  /** Provider parameters, recorded as sent. */
  settings?: Record<string, unknown>;
  /** An instruction sent separately from the text, e.g. Qwen's composed direction. */
  direction?: string;
  /** The model that spoke and why it, from the take's synthesis record (ADR-0096). Absent when none was kept. */
  binding?: ModelBinding;
}

export interface FileRef {
  path: string;
  hash: ContentHash;
}

export interface TakeSource {
  segmentId?: string;
  attemptId?: string;
}

export interface Take {
  id: LocalId;
  audio: AudioRef;
  /** The written text: on screen, matched by cues, reproduced by the take's WordTiming. */
  text: string;
  /** Exactly what the tool received, in its own format (tags, pronunciation spellings…). */
  spokenText?: string;
  role?: string;
  language?: string;
  voice: Voice;
  /** The file it was registered from, by its path in the unit: the line of narration it is, and follows when that is spoken again or another of its results is chosen (ADR-0106). Absent when nothing says it. */
  registeredFrom?: string;
  /** The take's WordTiming file. */
  timing?: FileRef;
  source?: TakeSource;
}

export interface TakeRefusal {
  /** `bad-audio`: the file is not audio of the episode that can be read, or a take's cannot be written there; `bad-take`: the take, or the document with it, would not be valid; `line-changed`: the file was given another sound, or taken away, while the take was being registered, as when its line is spoken again. The text given was for the sound it named, so nothing is registered. */
  code: "bad-audio" | "bad-take" | "line-changed";
  /** Whether the same may pass asked again: true for `line-changed` alone, once the text is known to be the new sound's. */
  retryable: boolean;
}

export interface Hold {
  afterWord: string;
  n?: number;
  seconds: number;
  reason: string;
}

export interface SequenceEntry {
  take: LocalId;
  /** Seconds of silence before this take; required from the second entry on, forbidden on the first. */
  pauseBefore?: number;
  holds?: Hold[];
}

export interface Unit {
  id: LocalId;
  /** JSON path into the spec. */
  source?: string;
  sequence: SequenceEntry[];
}

export interface NarrationTakes {
  apiVersion: "studio.video/v1alpha1";
  kind: "NarrationTakes";
  takes: Take[];
  units: Unit[];
  metadata?: Record<string, unknown>;
}

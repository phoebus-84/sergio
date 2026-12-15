/**
 * TypeScript bindings generated from journal-event.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/journal-event.schema.json
 * Auto-generated — do not edit directly.
 */

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

export type Actor = "pi" | "gateway" | "runtime" | "human" | "system";

export type EventType = "stage-leased" | "stage-started" | "stage-completed" | "stage-failed" | "stage-released" | "stage-retry-granted" | "attempt-recorded" | "approval-granted" | "approval-requested" | "approval-rejected" | "comment-added" | "artifact-written" | "staleness-marked" | "take-selected" | "spend-reserved" | "spend-settled" | "spend-released" | "supersession-recorded" | "deliverable-current-changed" | "cut-changed" | "file-changed" | "manifest-changed" | "episode.created" | "episode.status_changed" | "stage.started" | "stage.completed" | "stage.failed" | "artifact.created" | "artifact.updated" | "budget.updated" | "review.created" | "review.resolved" | "settings.changed" | "snapshot.created";

export type EventData = Record<string, unknown>;

export type Origin = "human" | "agent";

export interface CutChangedData {
  /** An edit of the cut, or an assembly from what is under the unit. */
  change: "edit" | "assemble";
  /** The cut's revision once written. */
  revision: number;
  /** The revision it had before; 0 when there was no cut, or one with no revision a cut can have. */
  previousRevision: number;
  /** How many clips the written cut holds, on all its tracks. */
  clips: number;
  /** How many tracks it holds. */
  tracks: number;
  origin: Origin;
}

export interface FileChangedData {
  change: "created" | "written" | "uploaded" | "moved" | "deleted" | "restored";
  /** The file or folder changed; for a move, where it was. */
  path: string;
  kind: "file" | "directory";
  /** Where it was moved to; only on `moved`. */
  to?: string;
  /** The text's revision once written, created or restored (the first 16 hex digits of its bytes' SHA-256); absent for a move, a delete, a folder and an upload. */
  revision?: string;
  /** The id of the earlier content the gateway kept in the unit's `.revisions/`, which `POST {level}/revisions/restore` takes; null when none was kept (a new file, a folder, an upload, a move, a content too large to keep). */
  previous: string | null;
  /** The id of the kept content put back; only on `restored`. */
  restored?: string;
  origin: Origin;
}

export interface ManifestChangedData {
  document: "manifest" | "control";
  /** The top-level keys whose value changed, was added or was removed, in name order. */
  keys: string[];
  origin: Origin;
}

export interface JournalEvent {
  apiVersion: "studio.video/v1alpha1";
  kind: "JournalEvent";
  id: string;
  episodeRef: EpisodeRef;
  at: string;
  actor: Actor;
  "type": EventType;
  data: EventData;
  /** Optional correlation ID linking causally related events. */
  correlationId?: string;
  /** Optional causation ID — the event that directly caused this one. */
  causationId?: string;
}

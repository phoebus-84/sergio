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

export type EventType = "stage-leased" | "stage-started" | "stage-completed" | "stage-failed" | "stage-released" | "stage-retry-granted" | "attempt-recorded" | "approval-granted" | "approval-requested" | "approval-rejected" | "comment-added" | "artifact-written" | "staleness-marked" | "take-selected" | "spend-reserved" | "spend-settled" | "spend-released" | "supersession-recorded" | "deliverable-current-changed" | "cut-changed" | "file-changed" | "manifest-changed" | "tool-run" | "episode.created" | "episode.status_changed" | "stage.started" | "stage.completed" | "stage.failed" | "artifact.created" | "artifact.updated" | "budget.updated" | "review.created" | "review.resolved" | "settings.changed" | "snapshot.created";

export type EventData = Record<string, unknown>;

export type Origin = "human" | "agent";

export interface CutChangedData {
  /** An edit of the cut, an assembly from what is under the unit, or a person keeping the cut as it is on disk (`accept`: the gateway wrote no cut, only the cut's record). */
  change: "edit" | "assemble" | "accept";
  /** The cut's revision once written; for `accept`, the revision of the cut kept. */
  revision: number;
  /** The revision it had before; 0 when there was no cut, or one with no revision a cut can have. For `accept`, the revision the studio had last stored. */
  previousRevision: number;
  /** How many clips the written cut holds, on all its tracks. */
  clips: number;
  /** How many tracks it holds. */
  tracks: number;
  /** Only on `accept`: what a person had locked that the kept change went against, a phrase each; empty when it touched nothing locked. */
  touched?: string[];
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

export interface ToolRunData {
  /** The tool's name, as the agent calls it. */
  tool: string;
  origin: Origin;
  /** `completed`: it gave its result; `failed`: it refused or broke; `cancelled`: it was asked to stop, and ended because of that. */
  outcome: "completed" | "failed" | "cancelled";
  /** The run's id. */
  correlationId: string;
  /** The parameters as they were sent: the prompt a person typed. */
  params: Record<string, unknown>;
  /** When it was asked to stop, whatever came of it; absent when it was not. */
  cancelRequestedAt?: string;
  /** Why it did not complete; absent when it did. */
  error?: string;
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

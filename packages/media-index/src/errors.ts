export type MediaIndexErrorCode =
  /** The index was built with another model, or another dimension: it is built again, never mixed. */
  | "other-model"
  /** What is on disk is not an index this can read: it is built again. */
  | "damaged"
  /** Something that is not the index's is where one of its files goes: a person removes it. */
  | "in-the-way"
  /** Another process is writing the index and did not finish in time. */
  | "busy"
  | "bad-input"
  | "not-indexed"
  /** The model's weights are not installed on this machine. */
  | "model-missing"
  /** What is needed to run the model is not on this machine, or was damaged: installing it is what helps. */
  | "runtime-missing"
  /** The model is installed whole and did not load, stopped or hung: installing it again does not help. */
  | "runtime-failed"
  | "unreadable-picture"
  | "install-failed"
  | "cancelled";

export class MediaIndexError extends Error {
  constructor(message: string, readonly code: MediaIndexErrorCode) {
    super(message);
    this.name = "MediaIndexError";
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new MediaIndexError("cancelled", "cancelled");
}

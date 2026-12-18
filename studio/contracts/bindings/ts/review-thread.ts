/**
 * TypeScript bindings generated from review-thread.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/review-thread.schema.json
 * Auto-generated — do not edit directly.
 */

export type ReviewAuthor = "operator" | "pi";

export type ReviewMessageStatus = "open" | "resolved" | "wont-fix" | "acknowledged";

export type AgentStatus = "thinking" | "executing" | "waiting" | "done";

export interface ReviewMessage {
  /** Unique in its thread; the gateway makes `msg-<milliseconds>-<random>`. */
  id: string;
  author: ReviewAuthor;
  /** The message, as Markdown. */
  body: string;
  /** When it was written. */
  timestamp: string;
  status?: ReviewMessageStatus;
  agentStatus?: AgentStatus;
}

export interface ReviewThread {
  /** Unique in its unit, and its file's name without `.json`; the gateway makes `review-<milliseconds>-<random>`. Not identity.schema.json's `rth_` id, which no thread has. */
  id: string;
  /** What the thread is about, as `<kind>/<target>`: `render/<file>`, `script/scene-3`, `cut/clip/<id>`, `narration/all`. The kind is the part before the first `/`; a client that knows it can show the target, one that does not shows the anchor as it is. ADR-0012's anchor to an exact revision, range or timecode is not stored yet: it is to be added beside this one, optional, so threads stored before keep reading. */
  anchor: string;
  /** The unit the thread is in, as `channel/series/episode`; in a film, `film/scene/shot` with `_` for the level itself (ADR-0050). */
  episodeSlug: string;
  /** In the order written; empty for a thread opened with no body. */
  messages: ReviewMessage[];
  createdAt: string;
  /** When a message was last added or changed. */
  updatedAt: string;
}

export interface ReviewThreadList {
  threads: ReviewThread[];
}

export interface ReviewMessageAdded {
  thread: ReviewThread;
  message: ReviewMessage;
}

/**
 * TypeScript bindings generated from gate-review.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/gate-review.schema.json
 * Auto-generated — do not edit directly.
 */

export interface ArtifactHash {
  /** Path relative to the episode directory. Never absolute: a record that names a reviewer's home directory cannot be checked anywhere else. */
  path: string;
  /** Lowercase hex sha256 of the file's bytes at the moment of review. */
  sha256: string;
}

export interface GateCheck {
  id: string;
  name: string;
  status: "pass" | "fail" | "warn" | "info";
  expected?: string;
  actual?: string;
  /** What was examined to reach this status — a path, a measurement, a tool invocation. */
  evidence?: string;
}

export interface GateReview {
  /** The person who decided, by their public key (ADR-0121): in a shared channel, whose people list says who they are (people.schema.json). */
  by?: string;
  /** Their signature of the decision, for that list: any copy of the channel can check it. */
  sig?: string;
  stageId: string;
  /** rejected rides in its own event type, approval-rejected (avg-qr4.3), so no event on disk contradicts itself. */
  decision: "requested" | "approved" | "rejected";
  /** Who decided, as distinct from `actor`, who wrote the line. */
  origin: "human" | "agent" | "policy";
  actor: "pi" | "gateway" | "runtime" | "human" | "system";
  at: string;
  binding: {
    /** Lowercase hex sha256 of the plan this decision was bound to. Present on approved and rejected decisions; absent on a bare request. */
    planHash?: string;
    inputs: ArtifactHash[];
    outputs: ArtifactHash[];
  };
  checks: GateCheck[];
  /** Signed with the decision, so a rejection's reason cannot be rewritten under a valid signature. */
  note?: string;
  /** What the decision was made about, as the status and the takes' listing named it to the caller: the selected take's attempt and the digest of its outputs (#215). The value the caller sent, which the service compared with what it signed, under the stage's lock; null when the caller sent none, so the decision was made without saying what it was about. Signed. Absent from requests, and from decisions recorded before it was said. */
  reviewOf?: string | null;
  /** The channel/series/episode slug the decision is about. Signed, so a receipt copied into another episode does not read as made there (avg-qr4.3). Required on approved and rejected. */
  episode?: string;
  /** Present exactly when origin is human and the decision is approved or rejected. A request is never signed. */
  signature?: string;
}

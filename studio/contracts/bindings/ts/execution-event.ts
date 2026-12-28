/**
 * TypeScript bindings generated from execution-event.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/execution-event.schema.json
 * Auto-generated — do not edit directly.
 */

export interface StageLeased {
  /** The person who decided, by their public key (ADR-0121): in a shared channel, whose people list says who they are (people.schema.json). */
  by?: string;
  /** Their signature of the decision, for that list: any copy of the channel can check it. */
  sig?: string;
  stageId: string;
  leaseId: string;
  attemptNumber: number;
  ttlMs: number;
  expiresAt: string;
  /** Who took the lease, so an expired one reports as held by X until T rather than as an anonymous block. */
  holder: string;
  /** Present when an operator took the stage (avg-qr4.3). */
  attended?: true;
  /** Present when the operator took an attended stage for the agent to perform (#216, ADR-0068): the agent's claim of the stage is answered with this lease, and the agent may complete or release it. Only beside attended. */
  forAgent?: true;
}

export interface StageStarted {
  stageId: string;
  leaseId: string;
  attemptNumber: number;
}

export interface StageCompleted {
  stageId: string;
  leaseId: string;
  attemptNumber: number;
  outputs: string[];
  /** Every file the outputs name, hashed, with a read-only copy kept under attempts/<stageId>/<attemptNumber>/ (avg-qr4.6). Present makes this completion a candidate; absent is a completion from before candidates were kept. */
  digests?: FileDigest[];
  /** False when the candidate was kept but did not become the stage's take, because the operator's selected take is locked. Absent means selected. */
  selected?: boolean;
  /** Files that were left as they were (from contracts 0.42.0): a person's, or records of the engine's, in a folder the outputs name or in a take recorded before a completion was held to it, which are no part of a take; and, of the take before, a render that a golden reference names, or a cut that the engine keeps a record of (from 0.49.0), which is not taken away for another. Absent when there is none. */
  left?: string[];
  durationMs?: number;
}

export interface FileDigest {
  /** Relative to the episode directory. */
  path: string;
  sha256: string;
}

export interface TakeSelected {
  /** The person who decided, by their public key (ADR-0121): in a shared channel, whose people list says who they are (people.schema.json). */
  by?: string;
  /** Their signature of the decision, for that list: any copy of the channel can check it. */
  sig?: string;
  stageId: string;
  decision: "selected";
  origin: "human" | "agent" | "policy";
  actor: "pi" | "gateway" | "runtime" | "human" | "system";
  at: string;
  episode: string;
  binding: {
    attemptNumber: number;
    leaseId: string;
    outputs: FileDigest[];
  };
  /** The attempt that was selected when this was decided, or null for none. Informational: the compare-and-swap happened under the stage lock. */
  previous?: number | null;
  /** Files that were left as they were (from contracts 0.42.0): a person's, or records of the engine's, in a folder the outputs name or in a take recorded before a completion was held to it, which are no part of a take; and, of the take before, a render that a golden reference names, or a cut that the engine keeps a record of (from 0.49.0), which is not taken away for another. Absent when there is none. */
  left?: string[];
  signature?: string;
}

export interface Money {
  currency: string;
  micros: number;
}

export interface SpendReserved {
  reserveId: string;
  capability: string;
  provider: string;
  profile?: string;
  purpose?: string;
  estimate: Money;
  /** Present only when no price is known for the model, so the estimate is a placeholder 0. */
  priced?: false;
  /** On the first reservation of a ledger with nothing spent before it (ADR-0115): what is asked of older files is answered, and they are asked no more. Where something was, a `spend-carried` line says it. */
  older?: "none";
}

export interface SpendSettled {
  reserveId: string;
  cost: Money;
  basis: "provider" | "estimate";
  providerRequestId?: string;
}

export interface SpendReleased {
  reserveId: string;
  reason: string;
}

export interface SpendCarried {
  /** The file it was read from, by its place in the unit. */
  from?: string;
  /** Integer micros, by their ISO currency. */
  byCurrency: Record<string, number>;
  /** Attempts whose cost is in it. */
  costed: number;
  /** Attempts whose cost nobody knows: none was recorded, or what was is no money. */
  uncosted: number;
}

export interface StageFailed {
  stageId: string;
  leaseId: string;
  attemptNumber: number;
  error: string;
  retryable?: boolean;
  durationMs?: number;
}

export interface StageReleased {
  stageId: string;
  leaseId: string;
  attemptNumber: number;
  /** Why it was given back, when the holder said. */
  reason?: string;
  durationMs?: number;
}

export interface AttemptRecorded {
  stageId: string;
  leaseId: string;
  attemptNumber: number;
  outcome: "success" | "failure" | "timeout";
  outputs?: string[];
}

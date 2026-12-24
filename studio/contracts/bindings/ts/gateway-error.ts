/**
 * TypeScript bindings generated from gateway-error.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/gateway-error.schema.json
 * Auto-generated — do not edit directly.
 */

export type GatewayErrorCode = string;

export interface GatewayError {
  error: GatewayErrorCode;
  /** What is wrong and, where there is one, what to do instead: a sentence a client can show. */
  message: string;
  /** The request's `X-Correlation-Id` when it sent one (of the shape the engine's own ids have: any other is refused, 400), else one the gateway made: what its log says the error under. */
  correlationId: string;
  /** What there is to say beside the message, by the error: a document's `problems` (each with its path), the `path` asked, the revisions of a conflict, a limit, the unit being rendered (`rendering`). Never a secret, never a path of the machine. */
  details?: Record<string, unknown>;
  /** Said only when the gateway knows it: true when the same request, sent again unchanged, may succeed later (the gateway, the runtime or the agent was not ready, a request came too fast, a render holds the film). Absent otherwise: a client changes the request, or the library, before it asks again. */
  retryable?: boolean;
}

export type RequestKey = string;

export type RequestKeyErrorCode = "REQUEST_KEY_MALFORMED" | "REQUEST_KEY_REUSED" | "REQUEST_KEY_UNANSWERED";

export type RequestKeyRefusal = GatewayError & {
  error?: RequestKeyErrorCode;
  details?: {
    header?: "Idempotency-Key";
    /** When the first request with the key came, as a date-time; absent when what was kept of it cannot be read. */
    takenAt?: string;
    /** With REQUEST_KEY_UNANSWERED: what the request had started, as far as the records of the unit know. Empty when they know of nothing: it may have been at work all the same. Absent when what was kept of the request cannot be read. */
    started?: RequestStarted[];
  };
};

export interface RequestStarted {
  /** `message`: the person's entry of the unit's session with the agent. `run`: a tool's run, whose line the unit's journal has once it ended. `stage`: an attempt at a stage, by the unit's journal. `footage`: a clip that is in the unit's footage log. */
  what: "message" | "run" | "stage" | "footage";
  /** The entry's id, the run's, the stage's or the clip's. */
  id: string;
  /** A stage's attempt: the id of its lease. */
  attempt?: string;
  /** How it ended, by the records: a message's is its turn's. `not-known` when they do not say: it was in flight when the gateway stopped, or still is in another gateway. */
  state: "completed" | "failed" | "cancelled" | "released" | "not-known";
}

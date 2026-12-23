// The id of a step (ADR-0084, ADR-0088).
// Kept alongside step-id.mjs so TypeScript consumers get the same contract.

/** Whether an id has the shape of the engine's own: a UUID or a ULID, after a word and `_` or not (`run_…`, `step_…`). */
export declare function isStepId(id: unknown): id is string;
/** An id for a step nobody named. */
export declare function newStepId(): string;

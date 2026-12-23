// The id of a step (ADR-0084, ADR-0088): what the lines of one request, or of
// one run, share. The engine's own are a UUID or a ULID, after a word that
// says what they are of when they have one (`run_`, `step_`). An id a client
// sends is held to the same shape, and is only ever data in a line.

import { randomUUID } from "node:crypto";

const SHAPE = /^(?:[a-z]{1,16}_)?(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-7][0-9A-HJKMNP-TV-Z]{25})$/;

/** Whether an id has the shape of the engine's own. */
export const isStepId = (id) => typeof id === "string" && SHAPE.test(id);

/** An id for a step nobody named: an agent's call of a tool. */
export const newStepId = () => `step_${randomUUID()}`;

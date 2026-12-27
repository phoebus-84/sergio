// ---------------------------------------------------------------------------
// What the gateway answers about a unit's stages (ADR-0063, #195)
// ---------------------------------------------------------------------------
// Where a unit's stages stand, what a claim of one and a gate's decision did,
// and which take counts: the answers of the production routes the runtime's execution
// service stands behind, and how they refuse when it does. The gateway's
// tests hold its answers to these definitions (the status route has no
// Fastify response schema, on purpose: one would strip what it does not
// declare), and a client holds what it receives to them at its edge.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/production-answers.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of production-answers.schema.json that describes it. */
export const PRODUCTION_ROUTES = Object.freeze({
  [`GET ${UNIT}/status`]: "StatusAnswer",
  [`POST ${UNIT}/stages/:stage/claim`]: "OutcomeAnswer",
  [`POST ${UNIT}/stages/:stage/complete`]: "OutcomeAnswer",
  [`POST ${UNIT}/stages/:stage/approve`]: "OutcomeAnswer",
  [`POST ${UNIT}/stages/:stage/reject`]: "OutcomeAnswer",
  [`GET ${UNIT}/takes`]: "TakesAnswer",
  [`POST ${UNIT}/stages/:stage/select`]: "OutcomeAnswer",
});

/** The definitions that are a route's whole answer: each route's, and how each refuses. */
export const PRODUCTION_ANSWERS = Object.freeze([...new Set(Object.values(PRODUCTION_ROUTES)), "ProductionRefusal"]);

/** Every definition a document can be held to: the answers, and their parts a client keeps on their own. */
export const PRODUCTION_DEFINITIONS = Object.freeze([...PRODUCTION_ANSWERS, "StageStatusReport", "StageOutcome", "StageTakesReport", "ExecutionError", "SpecHold"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(schema);

/** `/data/stages/0/state` as `$.data.stages[0].state`. */
function pathOf(pointer) {
  return `$${pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
    .join("")}`;
}

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of PRODUCTION_DEFINITIONS). `code` is the rule
 * broken.
 */
export function validateProductionAnswer(definition, doc) {
  if (!PRODUCTION_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of what the gateway answers about a unit's stages: one of ${PRODUCTION_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

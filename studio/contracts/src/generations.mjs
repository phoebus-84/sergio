// ---------------------------------------------------------------------------
// How a unit's assets were made, each time, through the gateway (ADR-0105)
// ---------------------------------------------------------------------------
// What `{unit}/generations` and what is asked under it (ADR-0106) take and
// answer, and how they refuse. The gateway holds what it is asked to these
// definitions, and its tests hold its answers to them. How an asset is named is generation-assets.mjs. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import identity from "../schemas/v1alpha1/identity.schema.json" with { type: "json" };
import journalAnswers from "../schemas/v1alpha1/journal-answers.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import toolRuns from "../schemas/v1alpha1/tool-runs.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/generations.schema.json" with { type: "json" };

/** Each route's answer, by the definition of generations.schema.json that describes it. */
export const GENERATIONS_ROUTES = Object.freeze({
  "GET /api/channels/:channel/series/:series/episodes/:episode/generations": "Generations",
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/choose": "GenerationChosen",
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/undo": "StepUndone",
  "POST /api/channels/:channel/series/:series/generations/undo": "StepUndone",
  "POST /api/channels/:channel/generations/undo": "StepUndone",
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/finish": "StepFinished",
  "POST /api/channels/:channel/series/:series/generations/finish": "StepFinished",
  "POST /api/channels/:channel/generations/finish": "StepFinished",
  "POST /api/channels/:channel/series/:series/episodes/:episode/generations/drop": "StepDropped",
  "POST /api/channels/:channel/series/:series/generations/drop": "StepDropped",
  "POST /api/channels/:channel/generations/drop": "StepDropped",
});

/** How many generations a page holds when the query does not say, and the most it may ask. */
export const GENERATIONS_PAGE_LIMIT = Object.freeze({ default: 20, max: schema.$defs.GenerationsQuery.properties.limit.maximum });

/** Every definition a document can be held to: the answers, what each route takes and the refusal. */
export const GENERATIONS_DEFINITIONS = Object.freeze([...new Set(Object.values(GENERATIONS_ROUTES)), "GenerationsQuery", "GenerationChoice", "StepToUndo", "StepToFinish", "StepToDrop", "GenerationsRefusal"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
for (const each of [agentSession, gatewayError, identity, journalEvent, journalAnswers, toolRuns, schema]) ajv.addSchema(each);

/** `/results/0/path` as `$.results[0].path`. */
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
 * `definition` named (one of GENERATIONS_DEFINITIONS). `code` is the rule broken.
 */
export function validateGenerations(definition, doc) {
  if (!GENERATIONS_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of what the gateway answers about a unit's generations: one of ${GENERATIONS_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

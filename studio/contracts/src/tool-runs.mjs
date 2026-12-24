// ---------------------------------------------------------------------------
// A tool run by the operator, through the gateway (ADR-0063, ADR-0085)
// ---------------------------------------------------------------------------
// The tools a person may run, one run of a tool on a unit, a unit's runs, and
// what a client sends to start one. The gateway holds what it receives to
// these definitions and its tests hold its answers to them; a client holds
// what it sends and receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import identity from "../schemas/v1alpha1/identity.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/tool-runs.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of tool-runs.schema.json that describes it. */
export const TOOL_RUN_ROUTES = Object.freeze({
  "GET /api/tools": "RunnableTools",
  [`POST ${UNIT}/tool-runs`]: "ToolRunAnswer",
  [`GET ${UNIT}/tool-runs`]: "ToolRuns",
  [`GET ${UNIT}/tool-runs/:run`]: "ToolRunAnswer",
  [`DELETE ${UNIT}/tool-runs/:run`]: "ToolRunAnswer",
});

/** The body a route takes. */
export const TOOL_RUN_BODIES = Object.freeze({
  [`POST ${UNIT}/tool-runs`]: "ToolRunRequest",
});

/** Every definition a document can be held to: the answers, the body and the refusal. */
export const TOOL_RUN_DEFINITIONS = Object.freeze([
  ...new Set([...Object.values(TOOL_RUN_ROUTES), ...Object.values(TOOL_RUN_BODIES)]), "ToolRunRefusal",
]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(identity).addSchema(agentSession).addSchema(gatewayError).addSchema(journalEvent).addSchema(schema);

/** `/tools/0/name` as `$.tools[0].name`. */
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
 * `definition` named (one of TOOL_RUN_DEFINITIONS). `code` is the rule broken.
 */
export function validateToolRuns(definition, doc) {
  if (!TOOL_RUN_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the tool runs' routes: one of ${TOOL_RUN_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

// ---------------------------------------------------------------------------
// What a unit takes on disk, and freeing it, through the gateway (ADR-0094)
// ---------------------------------------------------------------------------
// What `GET {unit}/space` answers, what `POST {unit}/space/free` takes and
// answers, and how both refuse. The gateway holds what it receives to these
// definitions and its tests hold its answers to them, as the agent's tests
// do its two tools'. What makes the answers is unit-space.mjs. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/unit-space.schema.json" with { type: "json" };

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;
/** The addresses whose space is asked: a unit's, and a series' and a channel's own with all below it. */
const ADDRESSES = [UNIT, SERIES, CHANNEL];

/** Each route's answer, by the definition of unit-space.schema.json that describes it. */
export const UNIT_SPACE_ROUTES = Object.freeze(Object.fromEntries(ADDRESSES.flatMap((at) => [
  [`GET ${at}/space`, "UnitSpace"],
  [`POST ${at}/space/free`, "SpaceFreed"],
])));

/** The body a route takes. */
export const UNIT_SPACE_BODIES = Object.freeze(Object.fromEntries(ADDRESSES.map((at) => [`POST ${at}/space/free`, "SpaceFreeRequest"])));

/** What each of the agent's tools answers in `details`: the read, and the dry run. */
export const UNIT_SPACE_TOOLS = Object.freeze({
  pva_kept_versions: "UnitSpace",
  pva_plan_free_space: "SpaceFreed",
});

/** Every definition a document can be held to: the answers, the body and the refusal. */
export const UNIT_SPACE_DEFINITIONS = Object.freeze([
  ...new Set([...Object.values(UNIT_SPACE_ROUTES), ...Object.values(UNIT_SPACE_BODIES)]), "SpaceRefusal",
]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(agentSession).addSchema(gatewayError).addSchema(schema);

/** `/spared/0/why` as `$.spared[0].why`. */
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
 * `definition` named (one of UNIT_SPACE_DEFINITIONS). `code` is the rule broken.
 */
export function validateUnitSpace(definition, doc) {
  if (!UNIT_SPACE_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of what the gateway answers about a unit's space: one of ${UNIT_SPACE_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

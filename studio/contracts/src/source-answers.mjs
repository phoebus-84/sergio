// ---------------------------------------------------------------------------
// A channel's sources and a unit's pins, over the gateway (ADR-0099)
// ---------------------------------------------------------------------------
// What the gateway answers of the material a channel keeps for its episodes, and
// of the pins an episode reads it by (ADR-0035). The gateway holds the bodies it
// is sent to these definitions, and its tests hold its answers to them.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import sourcePin from "../schemas/v1alpha1/source-pin.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/source-answers.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of source-answers.schema.json that describes it. */
export const SOURCE_ROUTES = Object.freeze({
  "GET /api/channels/:channel/sources": "ChannelSources",
  [`GET ${UNIT}/pins`]: "UnitPins",
  [`PUT ${UNIT}/pins/:pin`]: "PinMade",
  [`POST ${UNIT}/pins/:pin/renew`]: "PinRenewed",
  [`DELETE ${UNIT}/pins/:pin`]: "PinRemoved",
});

/** The body a route takes, or its query. */
export const SOURCE_BODIES = Object.freeze({
  [`PUT ${UNIT}/pins/:pin`]: "PinMake",
  [`POST ${UNIT}/pins/:pin/renew`]: "PinRenew",
  [`DELETE ${UNIT}/pins/:pin`]: "PinRemoveQuery",
});

/** Every definition a document can be held to. */
export const SOURCE_DEFINITIONS = Object.freeze([...new Set([...Object.values(SOURCE_ROUTES), ...Object.values(SOURCE_BODIES)])]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(sourcePin);
ajv.addSchema(schema);

/** `/pins/0/hash` as `$.pins[0].hash`. */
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
 * `definition` named (one of SOURCE_DEFINITIONS). `code` is the rule broken.
 */
export function validateSourceAnswer(definition, doc) {
  if (!SOURCE_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of source-answers.schema.json's documents: one of ${SOURCE_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

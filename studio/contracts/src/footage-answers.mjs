// ---------------------------------------------------------------------------
// A unit's footage log, over the gateway (ADR-0050, ADR-0099)
// ---------------------------------------------------------------------------
// What the gateway answers of the footage of a film, and of a series' episode,
// which are one log by one set of functions (@studio/film footage.ts). Its tests
// hold its answers to these definitions; the bodies the routes of an episode are
// sent are held to them too.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/footage-answers.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

/** Each route's answer, by the definition of footage-answers.schema.json that describes it. */
export const FOOTAGE_ROUTES = Object.freeze({
  "GET /api/films/:film/footage": "FootageLog",
  "POST /api/films/:film/footage": "FootageIngested",
  "PATCH /api/films/:film/footage/:clip": "FootageClip",
  [`GET ${UNIT}/footage`]: "FootageLog",
  [`POST ${UNIT}/footage`]: "FootageIngested",
  [`PATCH ${UNIT}/footage/:clip`]: "FootageClip",
});

/** The body a route takes. */
export const FOOTAGE_BODIES = Object.freeze({
  [`POST ${UNIT}/footage`]: "FootageIngest",
  [`PATCH ${UNIT}/footage/:clip`]: "FootageNote",
});

/** Every definition a document can be held to. */
export const FOOTAGE_DEFINITIONS = Object.freeze([...new Set([...Object.values(FOOTAGE_ROUTES), ...Object.values(FOOTAGE_BODIES)])]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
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
 * `definition` named (one of FOOTAGE_DEFINITIONS). `code` is the rule broken.
 */
export function validateFootage(definition, doc) {
  if (!FOOTAGE_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of footage-answers.schema.json's documents: one of ${FOOTAGE_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

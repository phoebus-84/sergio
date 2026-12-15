// ---------------------------------------------------------------------------
// A unit's cut, through the gateway (ADR-0063)
// ---------------------------------------------------------------------------
// What a client sends to the routes of a film's unit's cut. The gateway
// refuses a body that is not what its route's definition says, and its tests
// hold it to that; a client holds what it sends to it. The cut itself is
// cut-timeline.schema.json; the answers wait for #190. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import cutSchema from "../schemas/v1alpha1/cut-timeline.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/film-cut.schema.json" with { type: "json" };

const UNIT = "/api/films/:film/units/:scene/:shot";

/** The body a route takes, by the definition of film-cut.schema.json that describes it. */
export const FILM_CUT_BODIES = Object.freeze({
  [`POST ${UNIT}/cut/assemble`]: "CutAssemble",
});

/** Every definition a document can be held to: the bodies, and the revision a writer names. */
export const FILM_CUT_DEFINITIONS = Object.freeze([...Object.values(FILM_CUT_BODIES), "CutRevisionExpected"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(cutSchema).addSchema(schema);

/** `/transition/type` as `$.transition.type`. */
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
 * `definition` named (one of FILM_CUT_DEFINITIONS). `code` is the rule broken.
 */
export function validateFilmCut(definition, doc) {
  if (!FILM_CUT_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the cut's routes: one of ${FILM_CUT_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

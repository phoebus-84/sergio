// ---------------------------------------------------------------------------
// A film's units, made and described through the gateway (ADR-0063)
// ---------------------------------------------------------------------------
// What the gateway answers when a client makes a film, a scene or a shot
// (#196), reads or changes a unit's manifest (#193) and what a change of one
// sends (#194), and how the film routes refuse. The gateway's tests hold its answers to these definitions, and a
// client holds what it receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import filmSchema from "../schemas/v1alpha1/film.schema.json" with { type: "json" };
import libraryAnswers from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };
import styleSchema from "../schemas/v1alpha1/style.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/film-units.schema.json" with { type: "json" };

/** Each route's answer, by the definition of film-units.schema.json that describes it. */
export const FILM_UNIT_ROUTES = Object.freeze({
  "POST /api/films": "FilmCreated",
  "POST /api/films/:film/scenes": "SceneCreated",
  "POST /api/films/:film/scenes/:scene/shots": "ShotCreated",
  "GET /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer",
  "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer",
  "GET /api/films/:film/units/:scene/:shot/control": "UnitControl",
  "PUT /api/films/:film/units/:scene/:shot/control": "UnitControl",
});

/** The body a route takes, by its definition: a change of a manifest, with the state it was made on (#194). */
export const FILM_UNIT_BODIES = Object.freeze({
  "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestChange",
  "PUT /api/films/:film/units/:scene/:shot/control": "UnitControlChange",
});

/** The definitions that are a route's whole answer. */
export const FILM_UNIT_ANSWERS = Object.freeze([...new Set(Object.values(FILM_UNIT_ROUTES))]);

/** Every definition a document can be held to: the answers, the bodies, and how the film routes refuse. */
export const FILM_UNIT_DEFINITIONS = Object.freeze([...FILM_UNIT_ANSWERS, ...Object.values(FILM_UNIT_BODIES), "FilmRefusal"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(gatewayError);
ajv.addSchema(filmSchema).addSchema(libraryAnswers).addSchema(styleSchema).addSchema(schema);

/** `/ref/channel` as `$.ref.channel`. */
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
 * `definition` named (one of FILM_UNIT_DEFINITIONS). `code` is the rule broken.
 */
export function validateFilmUnits(definition, doc) {
  if (!FILM_UNIT_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of a film's units' answers: one of ${FILM_UNIT_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

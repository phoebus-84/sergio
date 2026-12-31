// ---------------------------------------------------------------------------
// The places of a series and of a channel, as a client reads and changes them (ADR-0133)
// ---------------------------------------------------------------------------
// `{level}` stands for `/api/channels/:channel` and
// `/api/channels/:channel/series/:series`, of a channel. A film's places are
// answered at an address of their own (character-answers.mjs). The gateway's
// tests hold its answers to these definitions, and a client holds what it
// receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import character from "../schemas/v1alpha1/character.schema.json" with { type: "json" };
import characterAnswers from "../schemas/v1alpha1/character-answers.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import place from "../schemas/v1alpha1/place.schema.json" with { type: "json" };
import research from "../schemas/v1alpha1/research.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/place-answers.schema.json" with { type: "json" };

/** Each route's answer, by the definition of place-answers.schema.json that describes it. */
export const PLACE_ROUTES = Object.freeze({
  "GET {level}/places": "LevelPlaces",
  "POST {level}/places": "PlaceChanged",
  "PATCH {level}/places/:place": "PlaceChanged",
});

/** What each route that changes a place takes in its body, by its definition. */
export const PLACE_REQUESTS = Object.freeze({
  "POST {level}/places": "PlaceCreation",
  "PATCH {level}/places/:place": "PlaceChange",
});

/** How each of them refuses, by its definition. */
export const PLACE_REFUSALS = Object.freeze({
  "GET {level}/places": "PlaceRefusal",
  "POST {level}/places": "PlaceRefusal",
  "PATCH {level}/places/:place": "PlaceRefusal",
});

/** Every definition a document can be held to. */
export const PLACE_ANSWERS = Object.freeze([...new Set([PLACE_ROUTES, PLACE_REQUESTS, PLACE_REFUSALS].flatMap((routes) => Object.values(routes)))]);

const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false, ownProperties: true });
addFormats(ajv);
for (const known of [character, gatewayError, research, characterAnswers, place, schema]) ajv.addSchema(known);

/** `/places/0/id` as `$.places[0].id`. */
const pathOf = (pointer) => `$${pointer
  .split("/")
  .slice(1)
  .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
  .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
  .join("")}`;

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of PLACE_ANSWERS). `code` is the rule broken.
 */
export function validatePlaceAnswer(definition, doc) {
  if (!PLACE_ANSWERS.includes(definition)) {
    throw new Error(`"${definition}" is not an answer about places: one of ${PLACE_ANSWERS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

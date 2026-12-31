// ---------------------------------------------------------------------------
// Characters, casts and places as a client reads them, and what it changes of the first two (ADR-0120, ADR-0129, ADR-0134)
// ---------------------------------------------------------------------------
// What the gateway answers of the characters a level sees, of a production's
// cast and of a film's places. `{level}` stands for `/api/channels/:channel`
// (a channel, or a film) and `/api/channels/:channel/series/:series`. The
// gateway's tests hold its answers to these definitions, and a client holds
// what it receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import character from "../schemas/v1alpha1/character.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import research from "../schemas/v1alpha1/research.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/character-answers.schema.json" with { type: "json" };

/** Each route's answer, by the definition of character-answers.schema.json that describes it. */
export const CHARACTER_ROUTES = Object.freeze({
  "GET {level}/characters": "CharacterList",
  "GET {level}/cast": "CastRead",
  "GET /api/films/:film/places": "PlaceList",
  "PUT {level}/cast/:role": "CastRoleChanged",
  "DELETE {level}/cast/:role": "CastRoleChanged",
  "POST {level}/characters": "CharacterChanged",
  "PATCH {level}/characters/:id": "CharacterChanged",
  "POST {level}/characters/:id/copy": "CharacterChanged",
});

/** What each route that changes a character or a cast takes, in its body or its query, by its definition. */
export const CHARACTER_REQUESTS = Object.freeze({
  "PUT {level}/cast/:role": "CastRoleChange",
  "DELETE {level}/cast/:role": "CastRoleRemoval",
  "POST {level}/characters": "CharacterCreation",
  "PATCH {level}/characters/:id": "CharacterChange",
  "POST {level}/characters/:id/copy": "CharacterCopy",
});

/** How each of those refuses, by its definition. */
export const CHARACTER_REFUSALS = Object.freeze({
  "PUT {level}/cast/:role": "CastRefusal",
  "DELETE {level}/cast/:role": "CastRefusal",
  "POST {level}/characters": "CharacterRefusal",
  "PATCH {level}/characters/:id": "CharacterRefusal",
  "POST {level}/characters/:id/copy": "CharacterRefusal",
});

/** Every definition a document can be held to. */
export const CHARACTER_ANSWERS = Object.freeze([...new Set([CHARACTER_ROUTES, CHARACTER_REQUESTS, CHARACTER_REFUSALS].flatMap((routes) => Object.values(routes)))]);

const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false, ownProperties: true });
addFormats(ajv);
for (const known of [character, gatewayError, research, schema]) ajv.addSchema(known);

/** `/characters/0/id` as `$.characters[0].id`. */
const pathOf = (pointer) => `$${pointer
  .split("/")
  .slice(1)
  .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
  .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
  .join("")}`;

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of CHARACTER_ANSWERS). `code` is the rule broken.
 */
export function validateCharacterAnswer(definition, doc) {
  if (!CHARACTER_ANSWERS.includes(definition)) {
    throw new Error(`"${definition}" is not an answer about characters: one of ${CHARACTER_ANSWERS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

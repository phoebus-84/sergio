// ---------------------------------------------------------------------------
// Media an episode or a film can use, found by what they show (ADR-0087)
// ---------------------------------------------------------------------------
// What each tool that searches by meaning answers in its `details`, and how
// they refuse. The agent's tests hold the tools' answers to these definitions;
// a client that runs a tool holds what it receives to them. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/media-meaning.schema.json" with { type: "json" };

/** Each tool's answer, by the definition of media-meaning.schema.json that describes it. A refusal is a MeaningRefusal. */
export const MEANING_TOOLS = Object.freeze({
  pva_index_media_meaning: "MediaIndexRefreshed",
  pva_find_by_meaning: "MediaFound",
  pva_find_similar_media: "MediaFound",
  pva_pick_different_media: "MediaPicked",
});

/** Every definition a document can be held to. */
export const MEANING_DEFINITIONS = Object.freeze([...new Set(Object.values(MEANING_TOOLS)), "MeaningRefusal"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
for (const known of [gatewayError, agentSession, schema]) ajv.addSchema(known);

/** `/hits/0/at` as `$.hits[0].at`. */
const pathOf = (pointer) => `$${pointer
  .split("/")
  .slice(1)
  .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
  .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
  .join("")}`;

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of MEANING_DEFINITIONS). `code` is the rule broken.
 */
export function validateMeaningAnswer(definition, doc) {
  if (!MEANING_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not an answer about media found by meaning: one of ${MEANING_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

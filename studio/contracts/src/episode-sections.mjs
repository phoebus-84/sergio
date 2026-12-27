// ---------------------------------------------------------------------------
// The sections of an episode, each a file of its own, over the gateway (ADR-0117)
// ---------------------------------------------------------------------------
// What `GET {unit}/sections` answers. The gateway's tests hold its answer to
// this definition, as the agent's do its tool's. What makes the answer is
// @studio/episode's sections.ts. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/episode-sections.schema.json" with { type: "json" };

/** Each route's answer, by the definition of episode-sections.schema.json that describes it. */
export const EPISODE_SECTIONS_ROUTES = Object.freeze({
  "GET /api/channels/:channel/series/:series/episodes/:episode/sections": "EpisodeSections",
});

/** Every definition a document can be held to. */
export const EPISODE_SECTIONS_DEFINITIONS = Object.freeze(Object.values(EPISODE_SECTIONS_ROUTES));

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(agentSession);
ajv.addSchema(schema);

/** `/sections/0/state` as `$.sections[0].state`. */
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
 * `definition` named (one of EPISODE_SECTIONS_DEFINITIONS). `code` is the rule broken.
 */
export function validateEpisodeSections(definition, doc) {
  if (!EPISODE_SECTIONS_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of episode-sections.schema.json's documents: one of ${EPISODE_SECTIONS_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

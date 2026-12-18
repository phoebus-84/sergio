// ---------------------------------------------------------------------------
// Review threads, as the gateway stores and serves them (ADR-0080)
// ---------------------------------------------------------------------------
// A review thread is a person's and the agent's conversation about one thing
// of a unit (an episode, or a film's shot, scene or the film itself), kept as
// one file, `reviews/<id>.json`, in the unit. The gateway writes it and serves
// it as it is stored, so the stored thread is the contract: what the web
// studio, the agent's context and the desktop application read (#187). The
// gateway's tests hold every answer of its review routes to these
// definitions; a client holds what it receives to them at its edge. Reads no
// file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/review-thread.schema.json" with { type: "json" };

const EPISODE = "/api/channels/:channel/series/:series/episodes/:episode/reviews";

/** Each route's answer, by the definition of review-thread.schema.json that describes it. */
export const REVIEW_THREAD_ROUTES = Object.freeze({
  [`GET ${EPISODE}`]: "ReviewThreadList",
  [`GET ${EPISODE}/:threadId`]: "ReviewThread",
  [`POST ${EPISODE}`]: "ReviewThread",
  [`POST ${EPISODE}/:threadId/messages`]: "ReviewMessageAdded",
  [`PATCH ${EPISODE}/:threadId/messages/:messageId`]: "ReviewThread",
  [`PATCH ${EPISODE}/:threadId/resolve`]: "ReviewThread",
});

/** Every definition a document can be held to: the answers, a thread and a message. */
export const REVIEW_THREAD_DEFINITIONS = Object.freeze([...new Set([...Object.values(REVIEW_THREAD_ROUTES), "ReviewMessage"])]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(schema);

/** `/messages/0/author` as `$.messages[0].author`. */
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
 * `definition` named (one of REVIEW_THREAD_DEFINITIONS). `code` is the rule broken.
 */
export function validateReviewThread(definition, doc) {
  if (!REVIEW_THREAD_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the review threads: one of ${REVIEW_THREAD_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

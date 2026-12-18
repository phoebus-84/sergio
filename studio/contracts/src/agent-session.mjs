// ---------------------------------------------------------------------------
// A unit's session with the agent, as the gateway keeps and serves it (ADR-0064)
// ---------------------------------------------------------------------------
// The record of what a person and the agent said and did about one production
// unit — an episode, a film, a scene or a shot — and the answers and the body
// of the three routes that read it, add a message to it and stop the turn in
// progress (ADR-0063: what a client of the gateway reads is a schema here).
// The gateway's tests hold its answers to these definitions, and a client
// holds what it receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import gatewayInfo from "../schemas/v1alpha1/gateway-info.schema.json" with { type: "json" };

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode/agent";

/** Each route's answer, by the definition of agent-session.schema.json that describes it. */
export const AGENT_SESSION_ROUTES = Object.freeze({
  [`GET ${UNIT}/session`]: "AgentSessionPage",
  [`POST ${UNIT}/messages`]: "AgentMessageAnswer",
  [`POST ${UNIT}/stop`]: "AgentStopAnswer",
});

/** The body a route takes, by its definition. */
export const AGENT_SESSION_BODIES = Object.freeze({
  [`POST ${UNIT}/messages`]: "AgentMessage",
});

/** The definitions that are a route's whole answer. */
export const AGENT_SESSION_ANSWERS = Object.freeze(Object.values(AGENT_SESSION_ROUTES));

/**
 * Every definition a document can be held to: the answers, the body, the
 * read's query, one entry of the record, and a refusal.
 */
export const AGENT_SESSION_DEFINITIONS = Object.freeze([
  ...AGENT_SESSION_ANSWERS,
  "AgentMessage",
  "AgentSessionQuery",
  "AgentEntry",
  "AgentSessionError",
]);

/** The kinds of entry the record holds, in the order a turn usually brings them. */
export const AGENT_ENTRY_KINDS = Object.freeze(["person", "turn-start", "agent", "tool", "tool-end", "turn-end"]);

/** How many entries a page holds: at least, at most, and when the query says nothing. */
export const PAGE_LIMIT = Object.freeze({
  least: schema.$defs.AgentSessionQuery.properties.limit.minimum,
  most: schema.$defs.AgentSessionQuery.properties.limit.maximum,
  default: schema.$defs.AgentSessionQuery.properties.limit.default,
});

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(gatewayError);
// The agent's choice of model and effort is gateway-info's (ADR-0078): the page names it by reference.
ajv.addSchema(gatewayInfo);
ajv.addSchema(schema);

/** `/entries/0/text` as `$.entries[0].text`. */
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
 * `definition` named (one of AGENT_SESSION_DEFINITIONS). `code` is the rule
 * broken.
 */
export function validateAgentSession(definition, doc) {
  if (!AGENT_SESSION_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the agent's session: one of ${AGENT_SESSION_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

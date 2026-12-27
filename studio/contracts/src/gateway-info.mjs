// ---------------------------------------------------------------------------
// What the gateway is, and how its parts are (ADR-0063, #185)
// ---------------------------------------------------------------------------
// The answers of GET / and GET /health: what a client reads when it starts an
// engine, to refuse one of another release or other contracts, and to show
// how its parts are; and of GET /api/keys and POST /api/keys/:provider/check,
// which keys the engine reads and whether a provider accepts one (#238);
// and of GET /api/agent/models and PUT /api/agent/choice, what the agent can
// run and the model and effort the studio chose for it (ADR-0078). The gateway's tests hold its answers to these
// definitions, and a client holds what it receives to them at its edge.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/gateway-info.schema.json" with { type: "json" };

/** Each route's answer, by the definition of gateway-info.schema.json that describes it. */
export const GATEWAY_INFO_ROUTES = Object.freeze({
  "GET /": "GatewayInfo",
  "GET /health": "HealthReport",
  "GET /api/keys": "ProviderKeys",
  "POST /api/keys/:provider/check": "ProviderKeyCheck",
  "GET /api/agent/models": "AgentModels",
  "PUT /api/agent/choice": "AgentChoiceAnswer",
});

/** The body a route takes, by its definition. */
export const GATEWAY_INFO_BODIES = Object.freeze({
  "PUT /api/agent/choice": "AgentChoiceBody",
});

/** The definitions that are a route's whole answer. */
export const GATEWAY_INFO_ANSWERS = Object.freeze(Object.values(GATEWAY_INFO_ROUTES));

/**
 * Every definition a document can be held to: the answers, one part's health,
 * one key, the agent's choice of model and effort (ADR-0078) with the body
 * that sets it and its refusal, and one model the agent can run.
 */
export const GATEWAY_INFO_DEFINITIONS = Object.freeze([...GATEWAY_INFO_ANSWERS, "HealthAgent", "ComponentHealth", "ProviderKey", "RunChoice", "AgentChoiceBody", "AgentChoiceError", "AgentModel"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(gatewayError);
ajv.addSchema(schema);

/** `/runtime/status` as `$.runtime.status`. */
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
 * `definition` named (one of GATEWAY_INFO_DEFINITIONS). `code` is the rule
 * broken.
 */
export function validateGatewayInfo(definition, doc) {
  if (!GATEWAY_INFO_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the gateway's own answers: one of ${GATEWAY_INFO_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

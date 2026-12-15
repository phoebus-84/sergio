// ---------------------------------------------------------------------------
// What the gateway is, and how its parts are (ADR-0063, #185)
// ---------------------------------------------------------------------------
// The answers of GET / and GET /health: what a client reads when it starts an
// engine, to refuse one of another release or other contracts, and to show
// how its parts are. The gateway's tests hold its answers to these
// definitions, and a client holds what it receives to them at its edge.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/gateway-info.schema.json" with { type: "json" };

/** Each route's answer, by the definition of gateway-info.schema.json that describes it. */
export const GATEWAY_INFO_ROUTES = Object.freeze({
  "GET /": "GatewayInfo",
  "GET /health": "HealthReport",
});

/** The definitions that are a route's whole answer. */
export const GATEWAY_INFO_ANSWERS = Object.freeze(Object.values(GATEWAY_INFO_ROUTES));

/** Every definition a document can be held to: the answers, and one part's health. */
export const GATEWAY_INFO_DEFINITIONS = Object.freeze([...GATEWAY_INFO_ANSWERS, "ComponentHealth"]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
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

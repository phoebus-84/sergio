// ---------------------------------------------------------------------------
// The gateway's HTTP error (ADR-0079, #186)
// ---------------------------------------------------------------------------
// How the gateway answers every error it serves over HTTP: `{ error, message,
// correlationId, details?, retryable? }`, `error` a code a client switches on.
// The gateway's tests hold every refusal it serves to it; a client holds what
// it receives to it at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import schema from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };

/** Every definition a document can be held to: the error, its code, and what a request's key is, how it is refused and what became of it (ADR-0103, ADR-0124). */
export const GATEWAY_ERROR_DEFINITIONS = Object.freeze(["GatewayError", "GatewayErrorCode", "RequestKey", "RequestKeyErrorCode", "RequestKeyState", "KeyedRefusal", "RequestKeyRefusal", "RequestStarted"]);

/** What a code of the gateway's errors looks like: SCREAMING_SNAKE_CASE, or kebab-case. */
export const GATEWAY_ERROR_CODE = new RegExp(schema.$defs.GatewayErrorCode.pattern);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
ajv.addSchema(schema);

/** `/details/problems/0` as `$.details.problems[0]`. */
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
 * `definition` named (one of GATEWAY_ERROR_DEFINITIONS; GatewayError when
 * none is). `code` is the rule broken.
 */
export function validateGatewayError(doc, definition = "GatewayError") {
  if (!GATEWAY_ERROR_DEFINITIONS.includes(definition)) {
    throw new Error(`"${definition}" is not a definition of the gateway's error: one of ${GATEWAY_ERROR_DEFINITIONS.join(", ")}`);
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}

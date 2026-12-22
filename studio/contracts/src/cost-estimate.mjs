// What pva_estimate_cost answers (ADR-0086): the tool's tests hold it to this, and
// a client holds what it receives to it at its edge.

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/cost-estimate.schema.json" with { type: "json" };


const ajv = new Ajv2020({ allErrors: true, strict: false, ownProperties: true });
addFormats(ajv);
ajv.addSchema(schema);

/** Problems of an answer of pva_estimate_cost, as `{code, path, message}`; none when it is a CostEstimate. */
export function validateCostEstimate(doc) {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/CostEstimate`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => ({ code: "schema", path: `$${e.instancePath.replace(/\//g, ".")}`, message: e.message }));
}

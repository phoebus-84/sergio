// What made a generated picture (ADR-0086): <sceneId>.provenance.json beside
// it in assets/images/, so that a person can read its prompt and settings,
// correct them and ask again.

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/image-provenance.schema.json" with { type: "json" };
import { addModelSchemas } from "./model-profile.mjs";

export const IMAGE_PROVENANCE_SUFFIX = ".provenance.json";
export const IMAGE_PROVENANCE_DIR = "assets/images";

const ajv = new Ajv2020({ allErrors: true, strict: false, ownProperties: true });
addFormats(ajv);
addModelSchemas(ajv).addSchema(schema);

/** Problems of a picture's <sceneId>.provenance.json, as `{code, path, message}`; none when it is an ImageProvenance. */
export function validateImageProvenance(doc) {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/ImageProvenance`);
  if (validate(doc)) return [];
  return validate.errors.map((e) => ({ code: "schema", path: `$${e.instancePath.replace(/\//g, ".")}`, message: e.message }));
}

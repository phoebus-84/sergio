import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { CAPABILITIES } from "../src/vocabulary.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));

for (const [name, definition, fixture] of [
  ["capability-binding", "CapabilityBinding", "../fixtures/capability-binding/valid/fal-inproc.json"],
  ["provider-job", "ProviderJob", "../fixtures/provider-job/valid/fal-image.json"],
]) {
  test(`a ${definition} may name every capability of the vocabulary, and no other`, () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    ajv.addSchema(read("../schemas/v1alpha1/vocabulary.schema.json"));
    const schema = read(`../schemas/v1alpha1/${name}.schema.json`);
    ajv.addSchema(schema);
    const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
    const document = read(fixture);
    for (const capability of CAPABILITIES) assert.ok(validate({ ...document, capability }), `${capability}: ${ajv.errorsText(validate.errors)}`);
    assert.equal(validate({ ...document, capability: "image.imagine" }), false);
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FOOTAGE_BODIES, FOOTAGE_DEFINITIONS, FOOTAGE_ROUTES, validateFootage } from "../src/footage-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/footage-answers/valid.json");
const invalid = read("../fixtures/footage-answers/invalid.json");
const schema = read("../schemas/v1alpha1/footage-answers.schema.json");

test("each route names an answer the schema defines, and each body is a route's", () => {
  for (const name of FOOTAGE_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
  for (const route of Object.keys(FOOTAGE_BODIES)) assert.ok(route in FOOTAGE_ROUTES, route);
});

test("every document in the fixtures holds, and every invalid one is refused by the rule it names", () => {
  assert.deepEqual(Object.keys(valid).sort(), [...FOOTAGE_DEFINITIONS].sort());
  for (const name of FOOTAGE_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateFootage(name, doc), [], `${name} ${i}`);
  }
  for (const entry of invalid) {
    const codes = validateFootage(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map((p) => p.code);
    assert.ok(codes.includes(entry.code), `${entry.name}: expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateFootage("Nothing", {}), /is not a definition/);
});

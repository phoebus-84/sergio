import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MEDIA_KINDS, MODEL_DEFINITIONS, MODEL_PROVIDERS, validateModelProfile } from "../src/model-profile.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/model-profile/valid.json");
const invalid = read("../fixtures/model-profile/invalid.json");

test("every document in the fixtures holds, and they show every provider", () => {
  assert.deepEqual(Object.keys(valid), [...MODEL_DEFINITIONS]);
  for (const name of MODEL_DEFINITIONS) for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateModelProfile(name, doc), [], `${name} ${i}`);
  assert.deepEqual([...new Set(valid.ModelProfile.map((p) => p.provider))].sort(), [...MODEL_PROVIDERS].sort());
  assert.ok(MEDIA_KINDS.includes("image"));
});

test("every invalid fixture is refused by the rule it names, at a place in the document", () => {
  for (const entry of invalid) {
    const problems = validateModelProfile(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateModelProfile("ModelRole", {}), /not a definition of a model/);
});

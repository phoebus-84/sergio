import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ARCHIVE_DEFINITIONS, ARCHIVE_TOOLS, validateArchives } from "../src/archives.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/archives/valid.json");
const invalid = read("../fixtures/archives/invalid.json");
const schema = read("../schemas/v1alpha1/archives.schema.json");

test("each tool names the definition its answer is", () => {
  for (const [tool, answer] of Object.entries(ARCHIVE_TOOLS)) {
    assert.match(tool, /^pva_/);
    assert.ok(schema.$defs[answer], answer);
  }
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...ARCHIVE_DEFINITIONS]);
  for (const name of ARCHIVE_DEFINITIONS) for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateArchives(name, doc), [], `${name} ${i}`);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateArchives(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateArchives("MediaPlace", {}), /not a definition of the archives/);
});

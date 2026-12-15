import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LEVEL_FILES_ANSWERS, LEVEL_FILES_DEFINITIONS, LEVEL_FILES_ROUTES, validateLevelFiles } from "../src/level-files.mjs";
import { ACTIONS, VIEWERS } from "../src/presentation.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/level-files/valid.json");
const invalid = read("../fixtures/level-files/invalid.json");
const schema = read("../schemas/v1alpha1/level-files.schema.json");

test("each route of a level's files names the answer it gives (#191)", () => {
  for (const [route, answer] of Object.entries(LEVEL_FILES_ROUTES)) {
    assert.match(route, /^(GET|POST|PUT|DELETE) (\{level\}|\/api\/channels\/:channel)/, route);
    assert.ok(LEVEL_FILES_ANSWERS.includes(answer), route);
  }
  for (const name of LEVEL_FILES_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...LEVEL_FILES_DEFINITIONS]);
  for (const name of LEVEL_FILES_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateLevelFiles(name, doc), [], `${name} ${i}`);
  }
});

test("a file's presentation names the viewers and the actions src/presentation.mjs knows, and no other", () => {
  assert.deepEqual(schema.$defs.Presentation.properties.viewer.enum, [...VIEWERS]);
  assert.deepEqual(schema.$defs.Presentation.properties.actions.items.enum, [...ACTIONS]);
});

test("what the gateway builds is closed; the asset manifest and a stored state's record, copied from their files, are open", () => {
  const listing = structuredClone(valid.LevelListing[0]);
  listing.entries[1].owner = "someone";
  assert.deepEqual(validateLevelFiles("LevelListing", listing).map((p) => [p.code, p.path]), [["additionalProperties", "$.entries[1].owner"]]);
  assert.deepEqual(validateLevelFiles("AssetList", { ...valid.AssetList[0], apiVersion: "v1alpha1", anything: [1] }), []);
  assert.deepEqual(validateLevelFiles("RevisionMeta", { ...valid.RevisionMeta[0], keptBy: "a later gateway" }), []);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateLevelFiles(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateLevelFiles("Presentation", {}), /not a definition of a level's files/);
});

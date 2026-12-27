import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EPISODE_SECTIONS_DEFINITIONS, EPISODE_SECTIONS_ROUTES, validateEpisodeSections } from "../src/episode-sections.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/episode-sections/valid.json");
const invalid = read("../fixtures/episode-sections/invalid.json");
const schema = read("../schemas/v1alpha1/episode-sections.schema.json");

test("the route names an answer the schema defines", () => {
  for (const name of [...EPISODE_SECTIONS_DEFINITIONS, ...Object.values(EPISODE_SECTIONS_ROUTES)]) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds, and every invalid one is refused by the rule it names", () => {
  assert.deepEqual(Object.keys(valid).sort(), [...EPISODE_SECTIONS_DEFINITIONS].sort());
  for (const name of EPISODE_SECTIONS_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateEpisodeSections(name, doc), [], `${name} ${i}`);
  }
  for (const entry of invalid) {
    const codes = validateEpisodeSections(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map((p) => p.code);
    assert.ok(codes.includes(entry.code), `${entry.name}: expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateEpisodeSections("Nothing", {}), /is not a definition/);
});

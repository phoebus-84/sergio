import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHARACTER_ANSWERS, CHARACTER_ROUTES, validateCharacterAnswer } from "../src/character-answers.mjs";
import { CHARACTER_STATUSES, FORM_MEDIA, ROLE_STANDINGS } from "../src/character.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/character-answers/valid.json");
const invalid = read("../fixtures/character-answers/invalid.json");
const { $defs } = read("../schemas/v1alpha1/character-answers.schema.json");

test("each route names the definition its answer is", () => {
  for (const [route, answer] of Object.entries(CHARACTER_ROUTES)) {
    assert.match(route, /^GET /);
    assert.ok($defs[answer], answer);
  }
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...CHARACTER_ANSWERS]);
  for (const name of CHARACTER_ANSWERS) for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateCharacterAnswer(name, doc), [], `${name} ${i}`);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateCharacterAnswer(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("what a character and a role can be is what their own manifests say", () => {
  assert.deepEqual($defs.FormMedium.enum, [...FORM_MEDIA]);
  const enumOf = (definition, property) => $defs[definition].properties[property].oneOf[0].enum;
  assert.deepEqual(enumOf("SeenCharacter", "status"), [...CHARACTER_STATUSES]);
  assert.deepEqual(enumOf("CastMember", "standing"), [...ROLE_STANDINGS]);
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateCharacterAnswer("SeenCharacter", {}), /not an answer about characters/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHARACTER_ANSWERS, CHARACTER_REFUSALS, CHARACTER_REQUESTS, CHARACTER_ROUTES, validateCharacterAnswer } from "../src/character-answers.mjs";
import { CHARACTER_STATUSES, FORM_MEDIA, ROLE_STANDINGS } from "../src/character.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/character-answers/valid.json");
const invalid = read("../fixtures/character-answers/invalid.json");
const { $defs } = read("../schemas/v1alpha1/character-answers.schema.json");

test("each route names the definition its answer is", () => {
  for (const [route, answer] of [CHARACTER_ROUTES, CHARACTER_REQUESTS, CHARACTER_REFUSALS].flatMap(Object.entries)) {
    assert.match(route, /^(?:GET|PUT|DELETE) /);
    assert.ok($defs[answer], answer);
  }
  assert.deepEqual(Object.keys(CHARACTER_REQUESTS), Object.keys(CHARACTER_ROUTES).filter((route) => !route.startsWith("GET ")));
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
  assert.deepEqual($defs.CastRoleChange.properties.standing.enum, [...ROLE_STANDINGS]);
});

test("a change of a role takes what a role holds, held as cast.yaml holds it", () => {
  const { Role, Slug } = read("../schemas/v1alpha1/character.schema.json").$defs;
  const { character, expectedRevision, ...rest } = $defs.CastRoleChange.properties;
  assert.deepEqual(Object.keys(rest).sort(), Object.keys(Role.properties).filter((key) => !["role", "character", "treeSha256"].includes(key)).sort());
  for (const key of ["name", "voice", "note"]) assert.equal(rest[key].maxLength, Role.properties[key].maxLength, key);
  assert.deepEqual([character.pattern, character.maxLength], [Role.properties.character.pattern, Role.properties.character.maxLength]);
  for (const slug of [rest.form, rest.release]) assert.deepEqual([slug.pattern, slug.maxLength], [Slug.pattern, Slug.maxLength]);
  assert.ok(expectedRevision);
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateCharacterAnswer("SeenCharacter", {}), /not an answer about characters/);
});

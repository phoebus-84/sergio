import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FILM_UNIT_ANSWERS, FILM_UNIT_BODIES, FILM_UNIT_DEFINITIONS, FILM_UNIT_ROUTES, validateFilmUnits } from "../src/film-units.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/film-units/valid.json");
const invalid = read("../fixtures/film-units/invalid.json");
const schema = read("../schemas/v1alpha1/film-units.schema.json");

test("making a film, a scene and a shot, a unit's manifest and its control, each name the answer they give (#196, #193)", () => {
  assert.deepEqual(FILM_UNIT_ROUTES, {
    "POST /api/films": "FilmCreated",
    "POST /api/films/:film/scenes": "SceneCreated",
    "POST /api/films/:film/scenes/:scene/shots": "ShotCreated",
    "GET /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer",
    "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestAnswer",
    "GET /api/films/:film/units/:scene/:shot/control": "UnitControl",
    "PUT /api/films/:film/units/:scene/:shot/control": "UnitControl",
  });
  assert.deepEqual(FILM_UNIT_BODIES, {
    "PUT /api/films/:film/units/:scene/:shot/manifest": "UnitManifestChange",
    "PUT /api/films/:film/units/:scene/:shot/control": "UnitControlChange",
  });
  for (const name of [...FILM_UNIT_ANSWERS, ...Object.values(FILM_UNIT_BODIES)]) assert.ok(FILM_UNIT_DEFINITIONS.includes(name));
  for (const name of FILM_UNIT_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...FILM_UNIT_DEFINITIONS]);
  for (const name of FILM_UNIT_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateFilmUnits(name, doc), [], `${name} ${i}`);
  }
});

test("each answer says the level it made, and only a film says its style", () => {
  const scene = structuredClone(valid.SceneCreated[0]);
  assert.deepEqual(validateFilmUnits("ShotCreated", scene).map((p) => [p.code, p.path]), [["const", "$.level"]]);
  assert.deepEqual(validateFilmUnits("FilmCreated", { ...valid.FilmCreated[0], style: { id: "x", title: "X", scaffold: {} } }), []);
});

test("a manifest is copied whole and open; the answer around it and a problem are closed (#193)", () => {
  const answer = structuredClone(valid.UnitManifestAnswer[1]);
  answer.manifest.whatever = { any: ["shape"] };
  assert.deepEqual(validateFilmUnits("UnitManifestAnswer", answer), []);
  answer.problems[0].severity = "error";
  assert.deepEqual(validateFilmUnits("UnitManifestAnswer", answer).map((p) => [p.code, p.path]), [["additionalProperties", "$.problems[0].severity"]]);
});

test("a manifest that is missing or does not parse is null, with the problem that says so", () => {
  for (const code of ["missing", "yaml"]) {
    assert.ok(valid.UnitManifestAnswer.some((answer) => answer.manifest === null && answer.problems.some((p) => p.code === code)), code);
  }
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateFilmUnits(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
  }
});

test("a manifest's answer says its state, and a change names it as the answer gave it or not at all (#194)", () => {
  for (const answer of valid.UnitManifestAnswer) assert.ok("hash" in answer);
  const change = valid.UnitManifestChange[1];
  assert.equal(change.expectedHash, valid.UnitManifestAnswer[0].hash);
  assert.deepEqual(validateFilmUnits("UnitManifestChange", { set: { title: "X" } }), []);
  const conflict = valid.FilmRefusal.find((refusal) => refusal.error === "revision-conflict");
  assert.deepEqual(Object.keys(conflict.details), ["expectedHash", "hash"]);
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateFilmUnits("UnitCreated", {}), /not a definition of a film's units' answers/);
});

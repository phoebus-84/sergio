import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EPISODE_CUT_BODIES, EPISODE_CUT_ROUTES, FILM_CUT_ANSWERS, FILM_CUT_BODIES, FILM_CUT_DEFINITIONS, FILM_CUT_ROUTES, validateFilmCut } from "../src/film-cut.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/film-cut/valid.json");
const invalid = read("../fixtures/film-cut/invalid.json");
const schema = read("../schemas/v1alpha1/film-cut.schema.json");

test("the assemble names the body it takes (#250)", () => {
  assert.deepEqual(FILM_CUT_BODIES, {
    "POST /api/films/:film/units/:scene/:shot/cut/assemble": "CutAssemble",
    "POST /api/films/:film/units/:scene/:shot/cut/undo": "CutStepBack",
    "POST /api/films/:film/units/:scene/:shot/cut/redo": "CutStepBack",
  });
  for (const name of FILM_CUT_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("an assemble's body takes media, in, seconds, replace, a transition and the revision read, and nothing else", () => {
  assert.deepEqual(Object.keys(schema.$defs.CutAssemble.properties).sort(), ["expectedRevision", "in", "media", "replace", "seconds", "transition"]);
  assert.equal(schema.$defs.CutAssemble.additionalProperties, false);
  assert.deepEqual(schema.$defs.CutAssemble.required, undefined);
});

test("0 is the revision of no cut, or of one with none, and says so (#250)", () => {
  assert.deepEqual(validateFilmCut("CutAssemble", { replace: true, expectedRevision: 0 }), []);
  assert.match(schema.$defs.CutRevisionExpected.description, /0 stands for no cut, or one with no revision/);
  assert.ok(validateFilmCut("CutRevisionExpected", -1).some((p) => p.code === "minimum"));
});

test("each route of a unit's cut names the answer it gives (#190)", () => {
  const unit = "/api/films/:film/units/:scene/:shot";
  assert.deepEqual(FILM_CUT_ROUTES, {
    [`GET ${unit}/cut`]: "CutAnswer",
    [`PUT ${unit}/cut`]: "CutAnswer",
    [`POST ${unit}/cut/accept`]: "CutAnswer",
    [`POST ${unit}/cut/undo`]: "CutAnswer",
    [`POST ${unit}/cut/redo`]: "CutAnswer",
    [`POST ${unit}/cut/assemble`]: "CutAssembled",
    [`GET ${unit}/cut/check`]: "CutCheck",
    [`POST ${unit}/cut/render`]: "CutRenderStarted",
    "DELETE /api/films/:film/render": "RenderStopping",
  });
  for (const name of FILM_CUT_ANSWERS) assert.ok(FILM_CUT_DEFINITIONS.includes(name) && schema.$defs[name], name);
});

test("each route of an episode's cut takes the body a film's takes, and gives the answer it gives (ADR-0116)", () => {
  const [film, episode] = ["/api/films/:film/units/:scene/:shot", "/api/channels/:channel/series/:series/episodes/:episode"];
  const moved = (routes) => Object.fromEntries(Object.entries(routes).map(([route, name]) => [route.replace("/api/films/:film/render", `${film}/cut/render`).replace(film, episode), name]));
  assert.deepEqual(EPISODE_CUT_BODIES, moved(FILM_CUT_BODIES));
  // And the render in progress, which a film's tree says.
  assert.deepEqual(EPISODE_CUT_ROUTES, { ...moved(FILM_CUT_ROUTES), [`GET ${episode}/cut/render`]: "CutRendering" });
  assert.deepEqual(schema.$defs.CutLevel.enum, ["film", "scene", "shot", "episode"]);
});

test("the cut is copied whole and open; the answer around it is closed (#190)", () => {
  const answer = structuredClone(valid.CutAnswer[0]);
  answer.cut.somethingNew = { any: "shape" };
  assert.deepEqual(validateFilmCut("CutAnswer", answer), []);
  answer.etag = answer.hash;
  assert.deepEqual(validateFilmCut("CutAnswer", answer).map((p) => [p.code, p.path]), [["additionalProperties", "$.etag"]]);
  assert.deepEqual(Object.keys(schema.$defs.CutAssembled.properties), [...Object.keys(schema.$defs.CutAnswer.properties), "notes", "notLaid"]);
  assert.ok(!schema.$defs.CutAssembled.required.includes("notLaid"), "of an episode alone");
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...FILM_CUT_DEFINITIONS]);
  for (const name of FILM_CUT_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateFilmCut(name, doc), [], `${name} ${i}`);
  }
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const codes = validateFilmCut(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map((p) => p.code);
    assert.ok(codes.includes(entry.code), `${entry.name}: expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateFilmCut("CutRender", {}), /not a definition of the cut's routes/);
});

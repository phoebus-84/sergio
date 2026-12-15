import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LIBRARY_ANSWERS, LIBRARY_ROUTES, validateLibraryAnswer } from "../src/library-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/library-answers/valid.json");
const invalid = read("../fixtures/library-answers/invalid.json");

test("each route that lists the library or draws a film names the answer it gives", () => {
  assert.deepEqual(Object.keys(LIBRARY_ROUTES), [
    "GET /api/channels",
    "GET /api/channels/:channel/series",
    "GET /api/channels/:channel/series/:series/episodes",
    "GET /api/channels/:channel/series/:series/episodes/:episode",
    "GET /api/films",
    "GET /api/films/:film/tree",
    "GET /api/films/:film/reviews/waiting",
  ]);
  assert.deepEqual(Object.values(LIBRARY_ROUTES), [...LIBRARY_ANSWERS]);
  const schema = read("../schemas/v1alpha1/library-answers.schema.json");
  for (const answer of LIBRARY_ANSWERS) assert.ok(schema.$defs[answer], `${answer} is a definition of the schema`);
});

test("every answer in the fixtures holds, the empty library's included", () => {
  assert.deepEqual(Object.keys(valid), [...LIBRARY_ANSWERS]);
  for (const answer of LIBRARY_ANSWERS) {
    for (const [i, doc] of valid[answer].entries()) assert.deepEqual(validateLibraryAnswer(answer, doc), [], `${answer} ${i}`);
  }
  for (const answer of ["ChannelList", "SeriesList", "EpisodeList", "FilmList"]) assert.deepEqual(validateLibraryAnswer(answer, []), []);
});

test("an episode that is not there is answered null, and only that answer may be", () => {
  assert.deepEqual(validateLibraryAnswer("EpisodeDetailAnswer", null), []);
  assert.notDeepEqual(validateLibraryAnswer("FilmTree", null), []);
  assert.notDeepEqual(validateLibraryAnswer("ChannelList", null), []);
});

test("a render another process is taking the film's lease for says null of what it does not know, and nothing else does (#201)", () => {
  const taking = valid.FilmTree.find((tree) => tree.rendering && tree.rendering.unit === null);
  assert.deepEqual(taking?.rendering, { unit: null, quality: null, startedAt: null, progress: null });
  assert.deepEqual(validateLibraryAnswer("FilmTree", taking), []);
  const tree = structuredClone(valid.FilmTree[0]);
  for (const [field, placeholder] of [["unit", "?"], ["startedAt", ""], ["startedAt", "this morning"], ["quality", "draft"]]) {
    const held = structuredClone(tree);
    held.rendering[field] = placeholder;
    const problems = validateLibraryAnswer("FilmTree", held).map((p) => [p.code, p.path]);
    assert.ok(problems.some(([code, path]) => code === "oneOf" && path === `$.rendering.${field}`), `${field}: ${placeholder} ${JSON.stringify(problems)}`);
  }
});

test("a field the gateway copies whole from a library file is open; one it builds is closed", () => {
  const detail = structuredClone(valid.EpisodeDetailAnswer[0]);
  detail.scenes[0].curatedByHand = { anything: [1, 2] };
  detail.qaReport = { approved: true, findings: [{ any: "shape" }] };
  assert.deepEqual(validateLibraryAnswer("EpisodeDetailAnswer", detail), []);
  detail.scenes[0].narration.extra = 1;
  assert.equal(validateLibraryAnswer("EpisodeDetailAnswer", detail).some((p) => p.path.startsWith("$.scenes[0].narration")), true);

  const tree = structuredClone(valid.FilmTree[0]);
  tree.scenes[1].shots[1].manifest = { kind: "Shot", source: "telepathy", whatever: true };
  assert.deepEqual(validateLibraryAnswer("FilmTree", tree), []);
  tree.scenes[1].shots[1].status.extra = true;
  assert.deepEqual(validateLibraryAnswer("FilmTree", tree).map((p) => [p.code, p.path]), [["additionalProperties", "$.scenes[1].shots[1].status.extra"]]);
});

test("every invalid fixture is refused with the rule it breaks, at its path", () => {
  for (const entry of invalid) {
    const doc = applyPatch(valid[entry.answer][entry.base], entry.patch);
    const problems = validateLibraryAnswer(entry.answer, doc);
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("an answer that is not one of the library's is a mistake, not an empty list of problems", () => {
  assert.throws(() => validateLibraryAnswer("Channel", []), /not an answer of the library/);
});

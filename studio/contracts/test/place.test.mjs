import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineRecordAt, engineRecordIn } from "../src/engine-records.mjs";
import { filmSetJobPath, placeJobPath, placePath, placeSetPath } from "../src/layout.mjs";
import { isPlaceId, placesNamed, validatePlace } from "../src/place.mjs";
import { PLACE_ANSWERS, PLACE_REFUSALS, PLACE_REQUESTS, PLACE_ROUTES, validatePlaceAnswer } from "../src/place-answers.mjs";
import { isWork, localPlaceOf } from "../src/travels.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));

test("a place's record holds, or is refused by the rule it breaks", () => {
  for (const doc of read("../fixtures/place/valid.json")) assert.deepEqual(validatePlace(doc), []);
  for (const { name, code, doc } of read("../fixtures/place/invalid.json")) assert.ok(validatePlace(doc).some((p) => p.code === code), name);
  for (const doc of [null, [], "harbour"]) assert.equal(validatePlace(doc)[0].code, "type");
});

test("a text with half a character is refused wherever it is, and one with a whole one is not", () => {
  const [base] = read("../fixtures/place/valid.json");
  assert.deepEqual(validatePlace({ ...base, text: "a lamp \u{1f4a1}" }), []);
  for (const half of ["\ud83d", "\udca1 a"]) {
    for (const [change, path] of [[{ name: half }, "$.name"], [{ text: half }, "$.text"], [{ tags: [half] }, "$.tags[0]"], [{ pictures: [{ path: "a.png", note: half }] }, "$.pictures[0].note"], [{ pictures: [{ path: `${half}.png` }] }, "$.pictures[0].path"]]) {
      assert.deepEqual(validatePlace({ ...base, ...change }).map((p) => [p.code, p.path]), [["half-character", path]]);
    }
  }
});

test("each route names the definitions of what it takes, answers and refuses, and every fixture is held by its own", () => {
  const { $defs } = read("../schemas/v1alpha1/place-answers.schema.json");
  for (const definition of [PLACE_ROUTES, PLACE_REQUESTS, PLACE_REFUSALS].flatMap(Object.values)) assert.ok($defs[definition], definition);
  const valid = read("../fixtures/place-answers/valid.json");
  assert.deepEqual(Object.keys(valid), [...PLACE_ANSWERS]);
  for (const name of PLACE_ANSWERS) for (const doc of valid[name]) assert.deepEqual(validatePlaceAnswer(name, doc), [], name);
  for (const { name, definition, base, code, patch } of read("../fixtures/place-answers/invalid.json")) {
    assert.ok(validatePlaceAnswer(definition, applyPatch(valid[definition][base], patch)).some((p) => p.code === code), name);
  }
  assert.throws(() => validatePlaceAnswer("SeenPlace", {}), /not an answer about places/);
});

test("where a place is: of a channel or a series, by an id that is a name, and never of a film", (t) => {
  const root = mkdtempSync(join(tmpdir(), "contracts-place-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tide"));
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  assert.equal(placePath(root, { channel: "lessons" }, "harbour"), join(root, "lessons/locations/harbour"));
  assert.equal(placePath(root, { channel: "lessons", series: "physics" }, "harbour"), join(root, "lessons/series/physics/locations/harbour"));
  for (const level of [{ channel: "tide" }, { channel: "tide", series: "shore" }]) assert.throws(() => placePath(root, level, "harbour"), { code: "PLACE_OF_FILM" });
  for (const id of ["", "..", "a/b", "Harbour", ".harbour", "a".repeat(65)]) {
    assert.equal(isPlaceId(id), false);
    assert.throws(() => placePath(root, { channel: "lessons" }, id), { code: "UNIT_NAME" }, id);
  }
  for (const level of [{ channel: ".." }, { channel: "lessons", series: ".." }, { channel: "lessons", series: "_" }]) assert.throws(() => placePath(root, level, "harbour"), { code: "UNIT_NAME" });
});

test("where a 3D set of a place is, and the note of its job: by names, in the level's own folder, and of no film", (t) => {
  const root = mkdtempSync(join(tmpdir(), "contracts-place-set-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tide"));
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  const [channel, series] = [{ channel: "lessons" }, { channel: "lessons", series: "physics" }];
  assert.equal(placeSetPath(root, channel, "harbour", "a_1"), join(root, "lessons/locations/harbour/sets/a_1"));
  assert.equal(placeSetPath(root, series, "harbour", "a"), join(root, "lessons/series/physics/locations/harbour/sets/a"));
  assert.equal(placeJobPath(root, channel, "harbour", "a"), join(root, "lessons/.place-jobs/harbour/a.json"));
  assert.equal(placeJobPath(root, series, "harbour", "a"), join(root, "lessons/series/physics/.place-jobs/harbour/a.json"));
  for (const of of [placeSetPath, placeJobPath]) {
    for (const set of ["", "..", "a/b", "A", "a.request", undefined]) assert.throws(() => of(root, channel, "harbour", set), { code: "UNIT_NAME" }, set);
    assert.throws(() => of(root, channel, "..", "a"), { code: "UNIT_NAME" });
    assert.throws(() => of(root, { channel: "tide" }, "harbour", "a"), { code: "PLACE_OF_FILM" });
  }
  // The note stays on the machine and is the engine's; the set is the work.
  assert.deepEqual([engineRecordAt("series/physics/.place-jobs/harbour/a.json".split("/")), localPlaceOf(".place-jobs/harbour/a.json")], ["place-jobs", ".place-jobs/"]);
  assert.deepEqual([engineRecordAt("locations/harbour/sets/a/set.json".split("/")), localPlaceOf("locations/harbour/sets/a/set.json")], ["place-set", null]);
});

test("the record of a 3D set, a film's and a place's, is the engine's, and goes with its set's folder", () => {
  for (const level of ["", "tide/", "lessons/series/physics/"]) {
    const set = `${level}locations/harbour/sets/a`;
    const parts = (path) => path.split("/");
    assert.deepEqual(engineRecordIn(parts(`${set}/set.json`)), { record: "place-set", owner: parts(set).length });
    // What a film's set noted of its jobs before they were noted beside the places.
    assert.deepEqual(engineRecordIn(parts(`${set}/jobs/pose.json`)), { record: "place-set", owner: parts(set).length });
    for (const file of ["posed.json", "licence.json", "views/around/views.json", "views/set.json", "draft.glb"]) assert.equal(engineRecordAt(parts(`${set}/${file}`)), null, file);
    assert.equal(engineRecordAt(parts(`${set}/Set.JSON.`), true), "place-set");
    assert.deepEqual([localPlaceOf(`${set}/set.json`), isWork(`${set}/set.json`)], [null, true]);
  }
  assert.equal(engineRecordAt(["locations", "harbour", "set.json"]), null);
});

test("where the job of a film's set is noted: one for each step, by names, and of a film alone", (t) => {
  const root = mkdtempSync(join(tmpdir(), "contracts-film-set-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tide"));
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  assert.equal(filmSetJobPath(root, "tide", "car_park", "a", "views-around"), join(root, "tide/.place-jobs/car_park/a/views-around.json"));
  for (const names of [["..", "a", "pose"], ["yard", "..", "pose"], ["yard", "a", "../pose"], ["yard", "a", "pose.record"], ["yard", "a", undefined]]) assert.throws(() => filmSetJobPath(root, "tide", ...names), { code: "UNIT_NAME" }, names.join());
  assert.throws(() => filmSetJobPath(root, "lessons", "yard", "a", "pose"), { code: "PLACE_OF_FILM" });
  assert.equal(engineRecordAt("tide/.place-jobs/car_park/a/pose.json".split("/")), "place-jobs");
});

test("a place's record travels with its channel, and what it was before stays on the machine", () => {
  for (const at of ["locations/harbour/location.yaml", "series/physics/locations/harbour/location.yaml"]) assert.deepEqual([isWork(at), localPlaceOf(at)], [true, null]);
  assert.equal(localPlaceOf(".revisions/locations/harbour/location.yaml/1"), ".revisions/");
});

test("the places an episode names are ids, each once, and a list that is none names nothing", () => {
  for (const manifest of [null, undefined, {}, { places: null }]) assert.deepEqual(placesNamed(manifest), { ids: [], problem: null });
  assert.deepEqual(placesNamed({ places: ["harbour", "cellar"] }), { ids: ["harbour", "cellar"], problem: null });
  for (const places of ["harbour", ["Harbour"], ["a", "a"], [1], Array.from({ length: 101 }, (_, i) => `p${i}`)]) assert.deepEqual([placesNamed({ places }).ids, placesNamed({ places }).problem === null], [[], false]);
});

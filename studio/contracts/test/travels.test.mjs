// What of a channel stays on the machine it was made on (travels.mjs): each
// kind of record says yes or no, and what is made of that holds for a unit at
// any depth. That git reads the rules the same way is held in @studio/runtime.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LOCAL_FOLDERS, PAIRINGS_DIR, RECORD_FILES, RECORD_FOLDERS, RECORD_TRAVELS, RENDER_DIR, engineRecordAt } from "../src/engine-records.mjs";
import { LOCAL_PLACES, TRAVELLING_EXAMPLE, localPlaceOf } from "../src/travels.mjs";
import { temporaryFor, removedFor, removingFor } from "../src/write-temporary.mjs";

const UNITS = { "the channel": "", "a series": "series/one/", "an episode": "series/one/episodes/two/", "a scene": "scenes/one/", "a shot": "scenes/one/shots/two/" };

test("every kind of record says whether it travels, and no other name does", () => {
  const source = (name) => readFileSync(join(import.meta.dirname, "..", "src", name), "utf-8");
  const typed = /export type EngineRecord = (.*);/.exec(source("engine-records.d.mts"))[1].split("|").map((kind) => JSON.parse(kind.trim()));
  const written = [...source("engine-records.mjs").matchAll(/record: "([a-z-]+)"/g)].map(([, kind]) => kind);
  assert.deepEqual(Object.keys(RECORD_TRAVELS).sort(), typed.sort());
  for (const kind of [...written, ...Object.keys(RECORD_FILES), ...RECORD_FOLDERS.map(([kind]) => kind)]) assert.equal(typeof RECORD_TRAVELS[kind], "boolean", kind);
  for (const [kind, travels] of Object.entries(RECORD_TRAVELS)) assert.equal(typeof travels, "boolean", kind);
});

test("which kinds stay is the decision of ADR-NEXT: another answer is another decision", () => {
  assert.deepEqual(Object.entries(RECORD_TRAVELS).filter(([, travels]) => !travels).map(([kind]) => kind).sort(), [
    "agent-session", "cut-history", "locks", "media-copies", "pairings", "render-cache", "rentals", "requests", "revisions", "sections", "staging", "steps"]);
  assert.deepEqual(LOCAL_FOLDERS, [".cache", ".cut"]);
});

test("a record is told as its kind says, wherever the unit is", () => {
  const places = [...RECORD_FOLDERS.map(([kind, place]) => [kind, `${place}/a.json`]), ...Object.entries(RECORD_FILES), ["reference", "templates/a/references/b.json"]];
  for (const [unit, at] of Object.entries(UNITS)) {
    for (const [kind, place] of places) {
      const path = at + place;
      assert.equal(engineRecordAt(path.split("/")), kind);
      const stays = !RECORD_TRAVELS[kind] || LOCAL_FOLDERS.includes(place.split("/")[0]);
      assert.equal(localPlaceOf(path) !== null, stays, `${path}, of ${unit}`);
    }
  }
  // of the library, which no channel holds
  for (const place of [`${PAIRINGS_DIR}/a.json`, `${RENDER_DIR}/leases/a.json`]) assert.equal(RECORD_TRAVELS[engineRecordAt(place.split("/"))], false);
});

test("each place that stays is told by its example, and is said once", () => {
  assert.equal(new Set(LOCAL_PLACES.map(({ place }) => place)).size, LOCAL_PLACES.length);
  for (const { place, rules, example } of LOCAL_PLACES) {
    assert.ok(rules.length > 0);
    for (const at of Object.values(UNITS)) assert.equal(localPlaceOf(at + example), place);
  }
  for (const made of [temporaryFor("/a/b.json"), removingFor("/a/b.json"), removedFor("/a/b.json")]) assert.match(localPlaceOf(made.slice(1)), /sergio-/);
});

test("what the record of a reference picture was before travels, and nothing beside it", () => {
  for (const at of Object.values(UNITS)) {
    assert.equal(localPlaceOf(at + TRAVELLING_EXAMPLE), null);
    for (const path of [".revisions/references/a.png/1", ".revisions/references/a.reference.json", ".revisions/settings.yaml/1", ".revisions/x/references/a.reference.json/1", ".cache/.revisions/references/a.reference.json/1"]) assert.notEqual(localPlaceOf(at + path), null, path);
  }
});

test("the work travels, and what only looks like a place that stays", () => {
  for (const path of ["episode-spec.json", "settings.yaml", ".workspace/contract.json", "artifacts/cut-timeline.json", "artifacts/cut-record.json", "attempts/a/1/b.json", "reviews/a.json", "journal/events.jsonl", "journal/turns/a.json", "turns/a", "steps/a", "cut/a", ".cutting/a", ".cut", "agent-session.jsonl", "x.sergio-write"]) {
    for (const at of Object.values(UNITS)) assert.equal(localPlaceOf(at + path), null, at + path);
  }
});

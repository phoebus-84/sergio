// What of a channel stays on the machine it was made on (travels.mjs): each
// kind of record says yes or no, and what is made of that holds for a unit at
// any depth. That git reads the rules the same way is held in @studio/runtime.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CUT_TIMELINE_PATH } from "../src/cut-timeline.mjs";
import { CUT_LOCK_PATH, LOCAL_FOLDERS, PEOPLE_DIR, PAIRINGS_DIR, RECORD_FILES, RECORD_FOLDERS, RECORD_TRAVELS, RENDER_DIR, engineRecordAt } from "../src/engine-records.mjs";
import { LOCAL_PLACES, TRAVELLING_EXAMPLE, WORK_EXAMPLES, isWork, localPlaceOf } from "../src/travels.mjs";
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

test("which kinds stay is the decision of ADR-0130: another answer is another decision", () => {
  assert.deepEqual(Object.entries(RECORD_TRAVELS).filter(([, travels]) => !travels).map(([kind]) => kind).sort(), [
    "agent-session", "cut-history", "cut-work", "locks", "media-copies", "pairings", "place-jobs", "render-cache", "rentals", "requests", "revisions", "sections", "staging", "steps"]);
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

test("the rules are these, in this order: git takes the last that holds, and looks in no folder that is left out", () => {
  assert.deepEqual(LOCAL_PLACES.flatMap(({ rules }) => rules), [
    ".cache/", ".cut/", "**/journal/steps/",
    "!**/.revisions/", "**/.revisions/*", "!**/.revisions/references/", "**/.revisions/references/*", "!**/.revisions/references/*.reference.json/",
    ".locks/", ".making/", ".requests/", ".place-jobs/", "**/journal/agent-session.jsonl", "**/artifacts/cut.json.lock",
    ".*.[0-9]*.[0-9]*.sergio-write", ".*.[0-9]*.[0-9]*.sergio-removing", ".*.[0-9]*.[0-9]*.sergio-removed"]);
});

test("the cut is named as the cut's own module names it, and its lock beside it", () => {
  assert.equal(CUT_LOCK_PATH, `${CUT_TIMELINE_PATH}.lock`);
  for (const at of Object.values(UNITS)) assert.equal(localPlaceOf(at + CUT_LOCK_PATH), CUT_LOCK_PATH);
  assert.ok(WORK_EXAMPLES.includes(CUT_TIMELINE_PATH));
});

test("the work travels, and is known as the work", () => {
  for (const at of Object.values(UNITS)) {
    for (const path of WORK_EXAMPLES) assert.deepEqual([localPlaceOf(at + path), isWork(at + path)], [null, true], at + path);
    for (const path of ["artifacts/a.bak.json", "assets/a.png", "notes.md", ...LOCAL_PLACES.map(({ example }) => example)]) assert.equal(isWork(at + path), false, at + path);
  }
});

test("who decides in a channel travels with it, and who decides is known as the work", () => {
  for (const path of [`${PEOPLE_DIR}/list.json`, `${PEOPLE_DIR}/vouched/a.json`]) assert.deepEqual([localPlaceOf(path), isWork(path)], [null, true]);
  // the top of a channel or a film, each a repository of its own: a folder of that name elsewhere says nothing of who decides
  for (const at of Object.values(UNITS).filter(Boolean)) assert.equal(isWork(`${at}${PEOPLE_DIR}/list.json`), false, at);
});

test("the work travels, and what only looks like a place that stays", () => {
  for (const path of ["episode-spec.json", "settings.yaml", ".workspace/contract.json", "artifacts/cut.json", "artifacts/cut-record.json", "attempts/a/1/b.json", "reviews/a.json", "journal/events.jsonl", "journal/turns/a.json", "turns/a", "steps/a", "cut/a", ".cutting/a", ".cut", "agent-session.jsonl", "x.sergio-write", ".notes.sergio-write", "artifacts/cut.json", "package.json.lock"]) {
    for (const at of Object.values(UNITS)) assert.equal(localPlaceOf(at + path), null, at + path);
  }
});

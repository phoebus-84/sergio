import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  JOURNAL_ANSWERS, JOURNAL_DEFINITIONS, JOURNAL_PAGE_LIMIT, JOURNAL_QUERIES, JOURNAL_ROUTES, isJournalEvent, validateJournalAnswer,
} from "../src/journal-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/journal-answers/valid.json");
const invalid = read("../fixtures/journal-answers/invalid.json");
const schema = read("../schemas/v1alpha1/journal-answers.schema.json");

test("each route that reads a journal names its answer and its query (#228)", () => {
  const unit = "/api/channels/:channel/series/:series/episodes/:episode";
  assert.deepEqual(JOURNAL_ROUTES, { [`GET ${unit}/journal`]: "UnitJournal", "GET /api/films/:film/journal": "FilmJournal", [`POST ${unit}/journal/aside`]: "JournalSetAside" });
  assert.deepEqual(JOURNAL_QUERIES, { [`GET ${unit}/journal`]: "JournalQuery", "GET /api/films/:film/journal": "FilmJournalQuery" });
  assert.deepEqual([...JOURNAL_ANSWERS], ["UnitJournal", "FilmJournal", "JournalSetAside", "JournalRefusal"]);
  for (const name of JOURNAL_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("a page is bounded, and 0 is not everything", () => {
  assert.deepEqual({ ...JOURNAL_PAGE_LIMIT }, { least: 1, most: 200, default: 50 });
  for (const limit of [0, 201, -1, 1.5]) assert.notDeepEqual(validateJournalAnswer("JournalQuery", { limit }), [], `${limit}`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...JOURNAL_DEFINITIONS]);
  for (const name of JOURNAL_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateJournalAnswer(name, doc), [], `${name} ${i}`);
  }
});

test("a line is served only when the journal's schema takes it: a kind a later engine wrote is not", () => {
  const event = valid.UnitJournal[0].events[0];
  assert.equal(isJournalEvent(event), true);
  assert.equal(isJournalEvent({ ...event, type: "stage-paused" }), false);
  assert.equal(isJournalEvent({ ...event, type: "cut-changed", data: { change: "edit" } }), false);
  assert.equal(isJournalEvent("not an event"), false);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateJournalAnswer(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
  }
});

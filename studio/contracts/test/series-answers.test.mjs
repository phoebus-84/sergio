import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SERIES_DEFINITIONS, SERIES_REFUSALS, SERIES_REQUESTS, SERIES_ROUTES, SERIES_WAITING_LIMITS, validateSeriesAnswer,
} from "../src/series-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";
import { slugFromTitle } from "../src/unit-title.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/series-answers/valid.json");
const invalid = read("../fixtures/series-answers/invalid.json");
const schema = read("../schemas/v1alpha1/series-answers.schema.json");
const production = read("../schemas/v1alpha1/production-answers.schema.json");

test("each route names its answer and how it refuses, and what it takes is one of the routes'", () => {
  assert.deepEqual(Object.keys(SERIES_REFUSALS), Object.keys(SERIES_ROUTES));
  for (const route of Object.keys(SERIES_REQUESTS)) assert.ok(route in SERIES_ROUTES, route);
  for (const name of SERIES_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("what waits is said in a status' words, never new ones", () => {
  for (const kind of schema.$defs.WaitingKind.enum) assert.ok(production.$defs.StageReasonCode.enum.includes(kind), kind);
});

test("a page is bounded, in stages and in episodes read", () => {
  assert.deepEqual({ ...SERIES_WAITING_LIMITS }, { default: 50, most: 200, episodes: 200 });
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...SERIES_DEFINITIONS]);
  for (const name of SERIES_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateSeriesAnswer(name, doc), [], `${name} ${i}`);
  }
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateSeriesAnswer(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
  }
});

test("a name is made of a title by the engine's rule, or none is", () => {
  const MADE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  for (const [title, slug] of [
    ["First light", "first-light"], ["  Perché l’acqua?  ", "perche-l-acqua"], ["Rust: the basics -- 2", "rust-the-basics-2"], ["…", ""], ["波", ""],
  ]) assert.equal(slugFromTitle(title), slug, title);
  // Cut at 64 characters, never at a hyphen: a name that ends in one is none.
  const long = slugFromTitle(`${"a".repeat(63)} b`);
  assert.equal(long, "a".repeat(63));
  assert.match(long, MADE);
});

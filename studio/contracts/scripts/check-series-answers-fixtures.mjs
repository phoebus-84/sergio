#!/usr/bin/env node

/**
 * Validate the series-answers fixtures: an episode made and its record
 * changed, and what a series says of its episodes (ADR-0098). Every valid
 * document holds; every invalid one (a valid one plus a patch) is refused
 * with the rule it names.
 * Usage: node scripts/check-series-answers-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { SERIES_DEFINITIONS, validateSeriesAnswer } from "../src/series-answers.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/series-answers/valid.json");
const invalid = read("fixtures/series-answers/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const definition of SERIES_DEFINITIONS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) {
    fail(`valid ${definition}: no fixture`);
    continue;
  }
  valid[definition].forEach((doc, i) => {
    checked += 1;
    const problems = validateSeriesAnswer(definition, doc);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const doc = applyPatch(valid[entry.definition][entry.base], entry.patch);
  const codes = validateSeriesAnswer(entry.definition, doc).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} series answer check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} series answer fixtures passed`);
}

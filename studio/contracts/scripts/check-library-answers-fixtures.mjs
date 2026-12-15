#!/usr/bin/env node

/**
 * Validate the library fixtures: the gateway's answers when a client lists a
 * library or draws a film (ADR-0063). Every valid answer holds; every invalid
 * one (a valid answer plus a patch) is refused with the rule it names.
 * Usage: node scripts/check-library-answers-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { LIBRARY_ANSWERS, validateLibraryAnswer } from "../src/library-answers.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/library-answers/valid.json");
const invalid = read("fixtures/library-answers/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const answer of LIBRARY_ANSWERS) {
  if (!Array.isArray(valid[answer]) || valid[answer].length === 0) {
    fail(`valid ${answer}: no fixture`);
    continue;
  }
  valid[answer].forEach((doc, i) => {
    checked += 1;
    const problems = validateLibraryAnswer(answer, doc);
    if (problems.length > 0) fail(`valid ${answer} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const doc = applyPatch(valid[entry.answer][entry.base], entry.patch);
  const codes = validateLibraryAnswer(entry.answer, doc).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.answer} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} library check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} library answer fixtures passed`);
}

#!/usr/bin/env node

/**
 * Validate the fixtures of a channel's people, and of this copy's person
 * (ADR-0127). Every valid document holds, and is signed by whoever it says;
 * every invalid one (a valid one plus a patch) is refused with the rule it names.
 * Usage: node scripts/check-people-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PEOPLE_DEFINITIONS, SIGNED_AS, unsigned, validatePeople } from "../src/people.mjs";
import { verifyAs } from "../src/person-key.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/people/valid.json");
const invalid = read("fixtures/people/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const definition of PEOPLE_DEFINITIONS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) {
    fail(`valid ${definition}: no fixture`);
    continue;
  }
  valid[definition].forEach((doc, i) => {
    checked += 1;
    const problems = validatePeople(definition, doc);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
    if (SIGNED_AS[definition] && !verifyAs(doc.by ?? doc.owner, SIGNED_AS[definition], unsigned(doc), doc.signature)) fail(`valid ${definition} ${i}: not signed by whoever it says`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const doc = applyPatch(valid[entry.definition][entry.base], entry.patch);
  const codes = validatePeople(entry.definition, doc).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} people check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} people fixtures passed`);
}

#!/usr/bin/env node

/**
 * Validate research fixtures: every document of fixtures/research/valid.json,
 * by its definition, is accepted, every one in invalid.json refused.
 * Usage: node scripts/check-research-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { validateResearch } from "../src/research.mjs";

const read = (name) => Object.entries(JSON.parse(readFileSync(new URL(`../fixtures/research/${name}.json`, import.meta.url), "utf-8"))).flatMap(([definition, docs]) => docs.map((doc, i) => ({ definition, doc, i })));
const valid = read("valid");
const invalid = read("invalid");
let failures = 0;

for (const { definition, doc, i } of valid) {
  const problems = validateResearch(definition, doc);
  if (problems.length > 0) {
    failures += 1;
    console.error(`FAIL valid ${definition} ${i}:`, problems.map((p) => `${p.path} ${p.message}`).join("; "));
  }
}
for (const { definition, doc, i } of invalid) {
  if (validateResearch(definition, doc).length === 0) {
    failures += 1;
    console.error(`FAIL invalid ${definition} ${i} was accepted`);
  }
}

if (failures) {
  console.error(`\n${failures} research check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${valid.length} valid and ${invalid.length} invalid research fixtures passed`);
}

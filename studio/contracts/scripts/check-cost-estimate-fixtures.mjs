#!/usr/bin/env node

/**
 * Validate cost-estimate fixtures: every record in fixtures/cost-estimate/valid.json is
 * accepted, every one in invalid.json refused.
 * Usage: node scripts/check-cost-estimate-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { validateCostEstimate } from "../src/cost-estimate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/cost-estimate/valid.json");
const invalid = read("fixtures/cost-estimate/invalid.json");
let failures = 0;

valid.forEach((record, i) => {
  const problems = validateCostEstimate(record);
  if (problems.length > 0) {
    failures += 1;
    console.error(`FAIL valid record ${i}:`, problems.map((p) => `${p.path} ${p.message}`).join("; "));
  }
});
invalid.forEach((record, i) => {
  if (validateCostEstimate(record).length === 0) {
    failures += 1;
    console.error(`FAIL invalid record ${i} was accepted`);
  }
});

if (failures) {
  console.error(`\n${failures} cost-estimate check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${valid.length} valid and ${invalid.length} invalid cost-estimate fixtures passed`);
}

#!/usr/bin/env node

/**
 * Validate image-provenance fixtures: every record in fixtures/image-provenance/valid.json is
 * accepted, every one in invalid.json refused.
 * Usage: node scripts/check-image-provenance-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { validateImageProvenance } from "../src/image-provenance.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/image-provenance/valid.json");
const invalid = read("fixtures/image-provenance/invalid.json");
let failures = 0;

valid.forEach((record, i) => {
  const problems = validateImageProvenance(record);
  if (problems.length > 0) {
    failures += 1;
    console.error(`FAIL valid record ${i}:`, problems.map((p) => `${p.path} ${p.message}`).join("; "));
  }
});
invalid.forEach((record, i) => {
  if (validateImageProvenance(record).length === 0) {
    failures += 1;
    console.error(`FAIL invalid record ${i} was accepted`);
  }
});

if (failures) {
  console.error(`\n${failures} image-provenance check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${valid.length} valid and ${invalid.length} invalid image-provenance fixtures passed`);
}

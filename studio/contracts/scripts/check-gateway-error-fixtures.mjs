#!/usr/bin/env node

/**
 * Validate the gateway-error fixtures: how the gateway answers every error
 * it serves over HTTP (ADR-0078, #186). Every valid document holds; every
 * invalid one (a valid one plus a patch) is refused with the rule it names.
 * Usage: node scripts/check-gateway-error-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { GATEWAY_ERROR_DEFINITIONS, validateGatewayError } from "../src/gateway-error.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/gateway-error/valid.json");
const invalid = read("fixtures/gateway-error/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const definition of GATEWAY_ERROR_DEFINITIONS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) {
    fail(`valid ${definition}: no fixture`);
    continue;
  }
  valid[definition].forEach((doc, i) => {
    checked += 1;
    const problems = validateGatewayError(doc, definition);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const doc = applyPatch(valid[entry.definition][entry.base], entry.patch);
  const codes = validateGatewayError(doc, entry.definition).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} gateway error check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} gateway error fixtures passed`);
}

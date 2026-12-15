#!/usr/bin/env node

/**
 * Validate the gateway's event fixtures: each kind of message of the event
 * stream (GET /events, GET /ws) as a client receives it (#183). Every valid
 * event holds and is the kind it is filed under; every invalid one (a valid
 * one plus a patch) is refused with the rule it names.
 * Usage: node scripts/check-gateway-event-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { GATEWAY_EVENT_DEFINITIONS, gatewayEventDefinition, validateGatewayEvent } from "../src/gateway-events.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/gateway-event/valid.json");
const invalid = read("fixtures/gateway-event/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const definition of GATEWAY_EVENT_DEFINITIONS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) {
    fail(`valid ${definition}: no fixture`);
    continue;
  }
  valid[definition].forEach((event, i) => {
    checked += 1;
    const kind = gatewayEventDefinition(event);
    if (kind !== definition) fail(`valid ${definition} ${i}: read as ${kind}`);
    const problems = validateGatewayEvent(event);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const event = applyPatch(valid[entry.definition][entry.base], entry.patch);
  const codes = validateGatewayEvent(event).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} gateway event check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} gateway event fixtures passed`);
}

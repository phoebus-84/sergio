#!/usr/bin/env node

/**
 * Validate the agent's session fixtures: the record a unit keeps of its
 * session with the agent, and the gateway's answers and body when a client
 * reads it, sends a message or stops a turn (ADR-0064). Every valid document
 * holds; every invalid one (a valid one plus a patch) is refused with the
 * rule it names.
 * Usage: node scripts/check-agent-session-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { AGENT_SESSION_DEFINITIONS, validateAgentSession } from "../src/agent-session.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));
const valid = read("fixtures/agent-session/valid.json");
const invalid = read("fixtures/agent-session/invalid.json");

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

for (const definition of AGENT_SESSION_DEFINITIONS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) {
    fail(`valid ${definition}: no fixture`);
    continue;
  }
  valid[definition].forEach((doc, i) => {
    checked += 1;
    const problems = validateAgentSession(definition, doc);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}

for (const entry of invalid) {
  checked += 1;
  const doc = applyPatch(valid[entry.definition][entry.base], entry.patch);
  const codes = validateAgentSession(entry.definition, doc).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} agent session check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} agent session fixtures passed`);
}

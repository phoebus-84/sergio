#!/usr/bin/env node

/**
 * Validate the fixtures of a place's record, and of what a client reads and
 * sends of the places of a series and of a channel (ADR-0133). Every valid
 * document holds; every invalid one is refused with the rule it names. A record
 * is also read by ajv from the same schema, so that the browser-safe reader
 * (src/schema-lite.mjs) cannot drift from the standard.
 * Usage: node scripts/check-place-fixtures.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { validatePlace } from "../src/place.mjs";
import { PLACE_ANSWERS, validatePlaceAnswer } from "../src/place-answers.mjs";
import { applyPatch } from "./lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => JSON.parse(readFileSync(resolve(root, rel), "utf-8"));

/** The rules that only validatePlace has. */
const BEYOND = new Set(["blank", "duplicate", "half-character"]);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const schema = read("schemas/v1alpha1/place.schema.json");
ajv.addSchema(schema);
const shape = ajv.getSchema(`${schema.$id}#/$defs/Place`);

let failures = 0;
let checked = 0;
const fail = (message) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};

read("fixtures/place/valid.json").forEach((doc, i) => {
  checked += 1;
  const problems = validatePlace(doc);
  if (problems.length > 0) fail(`valid place ${i}: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  if (!shape(doc)) fail(`valid place ${i}: ajv refuses it: ${ajv.errorsText(shape.errors)}`);
});
for (const { name, code, doc } of read("fixtures/place/invalid.json")) {
  checked += 1;
  const codes = validatePlace(doc).map((p) => p.code);
  if (!codes.includes(code)) fail(`invalid place "${name}": expected ${code}, got ${codes.join(", ") || "nothing"}`);
  if (shape(doc) !== BEYOND.has(code)) fail(`invalid place "${name}": the two readers of the schema do not agree on it`);
}

const valid = read("fixtures/place-answers/valid.json");
for (const definition of PLACE_ANSWERS) {
  if (!Array.isArray(valid[definition]) || valid[definition].length === 0) fail(`valid ${definition}: no fixture`);
  (valid[definition] ?? []).forEach((doc, i) => {
    checked += 1;
    const problems = validatePlaceAnswer(definition, doc);
    if (problems.length > 0) fail(`valid ${definition} ${i}: ${problems.map((p) => `${p.code} ${p.path}`).join("; ")}`);
  });
}
for (const entry of read("fixtures/place-answers/invalid.json")) {
  checked += 1;
  const codes = validatePlaceAnswer(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map((p) => p.code);
  if (!codes.includes(entry.code)) fail(`invalid ${entry.definition} "${entry.name}": expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
}

if (failures) {
  console.error(`\n${failures} place check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`${checked} place fixtures passed`);
}

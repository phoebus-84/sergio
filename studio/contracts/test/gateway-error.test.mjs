import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GATEWAY_ERROR_CODE, GATEWAY_ERROR_DEFINITIONS, validateGatewayError } from "../src/gateway-error.mjs";
import { validateFilmUnits } from "../src/film-units.mjs";
import { validateJournalAnswer } from "../src/journal-answers.mjs";
import { validateLevelFiles } from "../src/level-files.mjs";
import { validateAgentSession } from "../src/agent-session.mjs";
import { validateLibraryAnswer } from "../src/library-answers.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const schema = read("../schemas/v1alpha1/gateway-error.schema.json");
const valid = read("../fixtures/gateway-error/valid.json");

test("each definition is in the schema, and every fixture holds", () => {
  for (const name of GATEWAY_ERROR_DEFINITIONS) assert.ok(schema.$defs[name], name);
  assert.deepEqual(Object.keys(valid), [...GATEWAY_ERROR_DEFINITIONS]);
  for (const name of GATEWAY_ERROR_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateGatewayError(doc, name), [], `${name} ${i}`);
  }
});

test("a code is the gateway's SCREAMING_SNAKE_CASE or a package's kebab-case, never a sentence", () => {
  for (const code of ["NOT_FOUND", "UNIT_NOT_FOUND", "PI_RPC_ERROR", "no-unit", "render-in-progress", "operator"]) assert.ok(GATEWAY_ERROR_CODE.test(code), code);
  for (const code of ["File not found", "Path traversal not allowed", "notFound", "NOT-FOUND", "-x", ""]) assert.ok(!GATEWAY_ERROR_CODE.test(code), code);
});

test("the shapes the gateway served before #186 are refused", () => {
  const correlationId = "c-1";
  for (const before of [
    { error: "Thread not found", threadId: "t" },
    { error: "operator-only", message: "only the operator reviews a sheet" },
    { error: "bad-input", message: "give cut or ops", correlationId, problems: [] },
    { error: "render-in-progress", message: "wait", correlationId, rendering: "f/_/_" },
  ]) assert.notDeepEqual(validateGatewayError(before), [], JSON.stringify(before));
});

test("every family's refusal is the gateway's error, narrowed: nothing beside it holds", () => {
  const extra = { error: "x", message: "m", correlationId: "c", extra: 1 };
  const families = [
    ["film-units", () => validateFilmUnits("FilmRefusal", { ...extra, error: "no-unit" })],
    ["journal", () => validateJournalAnswer("JournalRefusal", { ...extra, error: "UNIT_NOT_FOUND" })],
    ["level-files", () => validateLevelFiles("FileRefusal", { ...extra, error: "operator" })],
    ["agent-session", () => validateAgentSession("AgentSessionError", { ...extra, error: "UNIT_NOT_FOUND" })],
    ["library", () => validateLibraryAnswer("LibraryRefusal", { ...extra, error: "SCENE_NOT_FOUND" })],
  ];
  for (const [name, check] of families) assert.ok(check().some((p) => p.code === "additionalProperties"), name);
  // And a retryable refusal holds in each.
  assert.deepEqual(validateFilmUnits("FilmRefusal", { error: "render-in-progress", message: "wait", correlationId: "c", retryable: true, details: { rendering: "f/_/_" } }), []);
});

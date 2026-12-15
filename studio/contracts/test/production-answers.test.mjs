import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRODUCTION_ANSWERS, PRODUCTION_DEFINITIONS, PRODUCTION_ROUTES, validateProductionAnswer } from "../src/production-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/production-answers/valid.json");
const invalid = read("../fixtures/production-answers/invalid.json");
const schema = read("../schemas/v1alpha1/production-answers.schema.json");

test("each route about a unit's stages names the answer it gives (#195)", () => {
  const unit = "/api/channels/:channel/series/:series/episodes/:episode";
  assert.deepEqual(PRODUCTION_ROUTES, {
    [`GET ${unit}/status`]: "StatusAnswer",
    [`POST ${unit}/stages/:stage/claim`]: "OutcomeAnswer",
    [`POST ${unit}/stages/:stage/complete`]: "OutcomeAnswer",
    [`POST ${unit}/stages/:stage/approve`]: "OutcomeAnswer",
    [`POST ${unit}/stages/:stage/reject`]: "OutcomeAnswer",
    [`GET ${unit}/takes`]: "TakesAnswer",
    [`POST ${unit}/stages/:stage/select`]: "OutcomeAnswer",
  });
  assert.deepEqual([...PRODUCTION_ANSWERS], ["StatusAnswer", "OutcomeAnswer", "TakesAnswer", "ProductionRefusal"]);
  for (const name of PRODUCTION_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...PRODUCTION_DEFINITIONS]);
  for (const name of PRODUCTION_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateProductionAnswer(name, doc), [], `${name} ${i}`);
  }
});

test("a stage, an outcome and a take are closed: a field the runtime adds is refused until the schema has it", () => {
  const status = structuredClone(valid.StatusAnswer[0]);
  status.data.stages[0].blockedReason = "waits";
  assert.deepEqual(validateProductionAnswer("StatusAnswer", status).map((p) => [p.code, p.path]), [["additionalProperties", "$.data.stages[0].blockedReason"]]);
  const takes = structuredClone(valid.TakesAnswer[0]);
  takes.stages[0].candidates.push({ attemptNumber: 3, at: "2026-08-01T11:00:00.000Z", outputs: [], selected: false, label: "third" });
  assert.deepEqual(validateProductionAnswer("TakesAnswer", takes).map((p) => [p.code, p.path]), [["additionalProperties", "$.stages[0].candidates[0].label"]]);
});

test("a refusal is the runtime's error under ok: false, and a stage selected by nothing is null", () => {
  assert.deepEqual(validateProductionAnswer("ProductionRefusal", { ok: false, error: { code: "PIPELINE_UNRESOLVED", message: "no such pipeline" } }), []);
  assert.deepEqual(validateProductionAnswer("OutcomeAnswer", { ok: true, outcome: { stageId: null, status: "idle", outputs: [], durationMs: 0 } }), []);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateProductionAnswer(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateProductionAnswer("StageState", "pending"), /not a definition of what the gateway answers about a unit's stages/);
});

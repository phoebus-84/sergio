import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOOL_RUN_BODIES, TOOL_RUN_DEFINITIONS, TOOL_RUN_ROUTES, validateToolRuns } from "../src/tool-runs.mjs";
import { buildJournalEvent } from "../src/journal.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/tool-runs/valid.json");
const invalid = read("../fixtures/tool-runs/invalid.json");
const schema = read("../schemas/v1alpha1/tool-runs.schema.json");

test("each route of the operator's tools names the answer it gives and the body it takes (ADR-0085)", () => {
  const unit = "/api/channels/:channel/series/:series/episodes/:episode";
  assert.deepEqual(TOOL_RUN_ROUTES, {
    "GET /api/tools": "RunnableTools",
    [`POST ${unit}/tool-runs`]: "ToolRunAnswer",
    [`GET ${unit}/tool-runs`]: "ToolRuns",
    [`GET ${unit}/tool-runs/:run`]: "ToolRunAnswer",
    [`DELETE ${unit}/tool-runs/:run`]: "ToolRunAnswer",
  });
  assert.deepEqual(TOOL_RUN_BODIES, { [`POST ${unit}/tool-runs`]: "ToolRunRequest" });
  for (const name of TOOL_RUN_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds, and every invalid one is refused by the rule it names", () => {
  assert.deepEqual(Object.keys(valid), [...TOOL_RUN_DEFINITIONS]);
  for (const name of TOOL_RUN_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateToolRuns(name, doc), [], `${name} ${i}`);
  }
  for (const entry of invalid) {
    const codes = validateToolRuns(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map((p) => p.code);
    assert.ok(codes.includes(entry.code), `${entry.name}: expected ${entry.code}, got ${codes.join(", ") || "nothing"}`);
  }
});

test("what the tool gave is copied whole and open; the run around it is closed", () => {
  const run = structuredClone(valid.ToolRunAnswer[1]);
  run.result.details = { any: ["shape"] };
  run.result.content.push({ type: "image", data: "aGk=", mimeType: "image/png" });
  assert.deepEqual(validateToolRuns("ToolRunAnswer", run), []);
  run.actor = "human";
  assert.deepEqual(validateToolRuns("ToolRunAnswer", run).map((p) => [p.code, p.path]), [["additionalProperties", "$.actor"]]);
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateToolRuns("ToolRunUpdate", {}), /not a definition of the tool runs' routes/);
});

test("the journal's line of a run says the tool, who, how it ended, its run and what was sent", () => {
  const episode = { channel: "lighthouse", series: "_", episode: "_" };
  const data = { tool: "pva_voices", origin: "human", outcome: "completed", correlationId: "run_1", params: {} };
  assert.deepEqual(buildJournalEvent({ type: "tool-run", actor: "human", episode, data }).data, data);
  const { params: _, ...without } = data;
  assert.throws(() => buildJournalEvent({ type: "tool-run", actor: "human", episode, data: without }), /params/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GATEWAY_INFO_ANSWERS, GATEWAY_INFO_DEFINITIONS, GATEWAY_INFO_ROUTES, validateGatewayInfo } from "../src/gateway-info.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/gateway-info/valid.json");
const invalid = read("../fixtures/gateway-info/invalid.json");
const schema = read("../schemas/v1alpha1/gateway-info.schema.json");

test("GET / and GET /health name the answer each gives (#185)", () => {
  assert.deepEqual(GATEWAY_INFO_ROUTES, { "GET /": "GatewayInfo", "GET /health": "HealthReport" });
  assert.deepEqual(Object.values(GATEWAY_INFO_ROUTES), [...GATEWAY_INFO_ANSWERS]);
  for (const name of GATEWAY_INFO_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid), [...GATEWAY_INFO_DEFINITIONS]);
  for (const name of GATEWAY_INFO_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateGatewayInfo(name, doc), [], `${name} ${i}`);
  }
});

test("what the gateway builds is closed: a field it does not send is refused, in the answer and in a part", () => {
  const info = structuredClone(valid.GatewayInfo[0]);
  info.engine.branch = "main";
  assert.deepEqual(validateGatewayInfo("GatewayInfo", info).map((p) => [p.code, p.path]), [["additionalProperties", "$.engine.branch"]]);
  const health = structuredClone(valid.HealthReport[0]);
  health.pi.sessions = 2;
  assert.deepEqual(validateGatewayInfo("HealthReport", health).map((p) => [p.code, p.path]), [["additionalProperties", "$.pi.sessions"]]);
});

test("a part with nothing to say has no detail, and the gateway runs no agent as null", () => {
  assert.deepEqual(validateGatewayInfo("ComponentHealth", { status: "ready", lastChecked: "2026-12-15T10:00:00.000Z" }), []);
  assert.deepEqual(validateGatewayInfo("GatewayInfo", { ...valid.GatewayInfo[0], agent: null }), []);
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateGatewayInfo(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateGatewayInfo("EngineVersion", {}), /not a definition of the gateway's own answers/);
});

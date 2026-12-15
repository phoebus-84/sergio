import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GATEWAY_INFO_ANSWERS, GATEWAY_INFO_DEFINITIONS, GATEWAY_INFO_ROUTES, validateGatewayInfo } from "../src/gateway-info.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/gateway-info/valid.json");
const invalid = read("../fixtures/gateway-info/invalid.json");
const schema = read("../schemas/v1alpha1/gateway-info.schema.json");

test("GET /, GET /health and the keys' routes name the answer each gives (#185, #238)", () => {
  assert.deepEqual(GATEWAY_INFO_ROUTES, {
    "GET /": "GatewayInfo",
    "GET /health": "HealthReport",
    "GET /api/keys": "ProviderKeys",
    "POST /api/keys/:provider/check": "ProviderKeyCheck",
  });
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

test("a key is listed by its name: a field that would carry its value, or its length, is refused (#238)", () => {
  const listed = structuredClone(valid.ProviderKeys[0]);
  listed.keys[0].value = "a-key";
  assert.deepEqual(validateGatewayInfo("ProviderKeys", listed).map((p) => [p.code, p.path]), [["additionalProperties", "$.keys[0].value"]]);
  const sized = structuredClone(valid.ProviderKeys[0]);
  sized.keys[0].length = 32;
  assert.deepEqual(validateGatewayInfo("ProviderKeys", sized).map((p) => [p.code, p.path]), [["additionalProperties", "$.keys[0].length"]]);
});

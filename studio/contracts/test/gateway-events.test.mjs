import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLAUDE_EVENTS,
  GATEWAY_EVENT_DEFINITIONS,
  GATEWAY_EVENT_SCHEMA,
  GATEWAY_EVENTS,
  gatewayEventDefinition,
  validateGatewayEvent,
} from "../src/gateway-events.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/gateway-event/valid.json");
const invalid = read("../fixtures/gateway-event/invalid.json");
const schema = read("../schemas/v1alpha1/gateway-event.schema.json");

test("each kind of event has a definition of its own, and the stream's union names them all", () => {
  for (const name of GATEWAY_EVENT_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
  const union = schema.$defs.GatewayEvent.oneOf.map((ref) => ref.$ref.replace("#/$defs/", ""));
  assert.deepEqual([...union].sort(), [...GATEWAY_EVENT_DEFINITIONS].sort());
  for (const [kind, name] of Object.entries(GATEWAY_EVENTS)) {
    const [channel, type] = kind.split(" ");
    assert.equal(schema.$defs[name].properties.channel.const, channel, `${name}'s channel`);
    assert.equal(schema.$defs[name].properties.type.const, type, `${name}'s type`);
  }
  for (const [type, name] of Object.entries(CLAUDE_EVENTS)) assert.equal(schema.$defs[name].properties.type.const, type, `${name}'s type`);
});

test("every event in the fixtures holds, and is read as the kind it is filed under", () => {
  assert.deepEqual(Object.keys(valid).sort(), [...GATEWAY_EVENT_DEFINITIONS].sort());
  for (const name of GATEWAY_EVENT_DEFINITIONS) {
    assert.ok(valid[name].length > 0, `${name} has a fixture`);
    for (const [i, event] of valid[name].entries()) {
      assert.equal(event.schema, GATEWAY_EVENT_SCHEMA);
      assert.equal(gatewayEventDefinition(event), name, `${name} ${i}`);
      assert.deepEqual(validateGatewayEvent(event), [], `${name} ${i}`);
    }
  }
});

test("every invalid event is refused with the rule it names", () => {
  for (const entry of invalid) {
    const event = applyPatch(valid[entry.definition][entry.base], entry.patch);
    assert.ok(validateGatewayEvent(event).some((p) => p.code === entry.code), entry.name);
  }
});

test("a Claude event is told from Pi's of the same type by the backend it names", () => {
  const claude = valid.ClaudeTurnEnded[0];
  assert.equal(gatewayEventDefinition(claude), "ClaudeTurnEnded");
  const { backend: _, ...pi } = claude.data;
  assert.equal(gatewayEventDefinition({ ...claude, data: pi }), "PiEvent");
  assert.deepEqual(validateGatewayEvent({ ...claude, data: pi }), []);
});

test("what the gateway builds is closed; what Pi sends is forwarded open", () => {
  const cut = structuredClone(valid.CutChanged[0]);
  cut.data.extra = 1;
  assert.ok(validateGatewayEvent(cut).some((p) => p.code === "additionalProperties"));
  const pi = structuredClone(valid.PiEvent[0]);
  pi.data.anything = { at: "all" };
  assert.deepEqual(validateGatewayEvent(pi), []);
});

test("a kind no gateway publishes is refused, and so is what is not an event", () => {
  assert.deepEqual(validateGatewayEvent({ ...valid.Connected[0], channel: "provider" }).map((p) => p.code), ["unknown-event"]);
  assert.deepEqual(validateGatewayEvent(null).map((p) => p.code), ["unknown-event"]);
  assert.equal(gatewayEventDefinition({ channel: "review", type: "comment-added" }), null);
});

test("an event's id is not a cursor: the schema says the stream cannot be resumed", () => {
  assert.match(schema.$defs.EventId.description, /not a cursor/);
  assert.match(schema.description, /Not resumable/);
});

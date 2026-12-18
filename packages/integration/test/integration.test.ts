import { test } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { checkIntegration, defineIntegration, UNIT_PARAMS, type Integration } from "../src/index.ts";

const tool = (name: string) => ({
  name,
  label: "A tool",
  description: "Does one thing.",
  parameters: Type.Object({ ...UNIT_PARAMS, text: Type.String() }),
  execute: async () => ({ content: [{ type: "text" as const, text: "done" }], details: {} }),
});
const valid: Integration = { id: "sample-thing", version: "0.1.0", tools: [tool("pva_one"), tool("pva_two")] };

test("a valid description has no problems, and defineIntegration returns it as it is", () => {
  assert.deepEqual(checkIntegration(valid), []);
  assert.equal(defineIntegration(valid), valid);
});

test("the id is a slug and the version semver", () => {
  assert.match(checkIntegration({ ...valid, id: "Not A Slug" }).join("\n"), /id must be a slug/);
  assert.match(checkIntegration({ ...valid, version: "1.0" }).join("\n"), /version must be semver/);
  assert.deepEqual(checkIntegration({ ...valid, version: "1.2.3-alpha.1" }), []);
});

test("tool names are pva_ names and unique", () => {
  assert.match(checkIntegration({ ...valid, tools: [tool("pva_one"), tool("pva_one")] }).join("\n"), /pva_one: name used twice/);
  assert.match(checkIntegration({ ...valid, tools: [tool("render")] }).join("\n"), /name must be pva_/);
});

test("each tool has a label, a description, an object schema and an execute", () => {
  const broken = { name: "pva_broken", label: "", description: " ", parameters: Type.String(), execute: "no" };
  const problems = checkIntegration({ ...valid, tools: [broken] }).join("\n");
  for (const what of [/label is missing/, /description is missing/, /parameters must be a JSON Schema object/, /execute must be a function/]) {
    assert.match(problems, what);
  }
});

test("what is not a description says so, and defineIntegration throws every problem", () => {
  assert.deepEqual(checkIntegration(null), ["an integration is an object with id, version and tools"]);
  assert.match(checkIntegration({ id: "x", version: "0.1.0" }).join("\n"), /tools must be a list/);
  assert.throws(() => defineIntegration({ ...valid, id: "", version: "x" }), /invalid integration:\n- .*id must be a slug[\s\S]*version must be semver/);
});

test("the unit's parameters leave series, episode and source optional", () => {
  const schema = Type.Object({ ...UNIT_PARAMS });
  assert.deepEqual(schema.required, ["channel"]);
});

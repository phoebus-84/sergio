import { test } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { checkIntegration, defineIntegration, type Integration } from "../src/index.ts";

const tool = (name: string) => ({
  name,
  label: "A tool",
  description: "Does one thing.",
  unit: true as const,
  parameters: Type.Object({ text: Type.String() }),
  execute: async () => ({ content: [{ type: "text" as const, text: "done" }], details: {} }),
});
const valid: Integration = { id: "sample-thing", version: "0.1.0", tools: [tool("pva_one"), { ...tool("pva_two"), unit: false }] };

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

test("each tool has a label, a description, an object schema, an execute, and says whether it works in a unit", () => {
  const broken = { name: "pva_broken", label: "", description: " ", parameters: Type.String(), execute: "no", price: 0.1, unit: "yes", apart: true };
  const problems = checkIntegration({ ...valid, tools: [broken] }).join("\n");
  for (const what of [/label is missing/, /description is missing/, /parameters must be a JSON Schema object/, /execute must be a function/, /price must be a function/, /unit must be true, "budgeted" or false/, /apart must say why/]) {
    assert.match(problems, what);
  }
});

test("what is not a description says so, and defineIntegration throws every problem", () => {
  assert.deepEqual(checkIntegration(null), ["an integration is an object with id, version and tools"]);
  assert.match(checkIntegration({ id: "x", version: "0.1.0" }).join("\n"), /tools must be a list/);
  assert.throws(() => defineIntegration({ ...valid, id: "", version: "x" }), /invalid integration:\n- .*id must be a slug[\s\S]*version must be semver/);
});

test("a tool may work only in a unit with a budget", () => {
  assert.deepEqual(checkIntegration({ ...valid, tools: [{ ...tool("pva_paid"), unit: "budgeted" }] }), []);
  assert.match(checkIntegration({ ...valid, tools: [{ ...tool("pva_paid"), unit: "episode" }] }).join("\n"), /unit must be true, "budgeted" or false/);
});

test("the keys an integration reads are named, in upper case", () => {
  assert.deepEqual(checkIntegration({ ...valid, keys: ["FAL_KEY", "A_2"] }), []);
  assert.match(checkIntegration({ ...valid, keys: "FAL_KEY" }).join("\n"), /keys must be a list of names/);
  assert.match(checkIntegration({ ...valid, keys: ["fal-key"] }).join("\n"), /a key is named in upper case letters, digits and _ \(FAL_KEY\), not "fal-key"/);
});

test("a tool says for which kind of work it asks a model, by when it does, or says nothing", () => {
  const tool = { name: "pva_x", label: "X", description: "x", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) };
  const problems = (modelRoles: unknown) => checkIntegration({ id: "x", version: "1.0.0", tools: [{ ...tool, modelRoles }] }).filter((p) => p.includes("modelRoles"));
  const ask = (value: unknown) => ({ asks: { "from a picture": value } });
  for (const right of [undefined, ask({ role: "some-work" }), { ...ask({ role: "some-work", files: { imagePath: "source" }, held: "the rest" }), besides: { outputPath: "where it goes" } }]) assert.deepEqual(problems(right), []);
  for (const wrong of [{}, { asks: {} }, "some-work", ask("some-work"), ask({}), ask({ role: "" }), ask({ role: "x", files: ["imagePath"] }), ask({ role: "x", held: 3 }), { ...ask({ role: "x" }), besides: { outputPath: 1 } }]) {
    assert.equal(problems(wrong).length, 1, JSON.stringify(wrong));
  }
});

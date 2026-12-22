import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateImageProvenance } from "../src/image-provenance.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`../fixtures/image-provenance/${name}.json`, import.meta.url), "utf-8"));

test("a picture's record says its prompt, provider, model, cost and file", () => {
  for (const record of read("valid")) assert.deepEqual(validateImageProvenance(record), []);
  const { prompt: _prompt, ...without } = read("valid")[0];
  assert.match(validateImageProvenance(without)[0].message, /prompt/);
});

test("a price nobody knows is never written as an amount", () => {
  const [priced] = read("valid");
  assert.notDeepEqual(validateImageProvenance({ ...priced, cost: { basis: "unpriced", amount: 0, currency: "USD", profile: "m" } }), []);
  assert.notDeepEqual(validateImageProvenance({ ...priced, cost: { basis: "estimate", profile: "m" } }), []);
});

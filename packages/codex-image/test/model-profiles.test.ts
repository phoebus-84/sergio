import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { DEFAULT_ROUTING_MODEL, modelProfiles } from "../src/index.js";

describe("the subscription read as a model", () => {
  it("is first the model a call uses when it names none, and each is covered by the plan", () => {
    const models = modelProfiles();
    assert.equal(models[0]?.runs.name, DEFAULT_ROUTING_MODEL);
    for (const { price } of models) assert.deepEqual(price, { basis: "subscription" });
  });

  it("and another is a line: its name and what tells it apart", () => {
    const [one, other] = modelProfiles({ "a-model": "The one.", "another-model": "The other." });
    assert.deepEqual([other?.id, other?.runs.name, other?.description], ["codex:another-model", "another-model", "The other."]);
    assert.deepEqual(other?.inputs, one?.inputs);
  });
});

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { DEFAULT_ROUTING_MODEL, modelProfiles } from "../src/index.js";

describe("the subscription read as a model", () => {
  it("is the model a call uses when it names none, covered by the plan", () => {
    const [model, ...others] = modelProfiles();
    assert.equal(others.length, 0);
    assert.equal(model?.runs.name, DEFAULT_ROUTING_MODEL);
    assert.deepEqual(model?.price, { basis: "subscription" });
  });
});

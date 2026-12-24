// The models a line may be spoken with: one list, from which each has its
// price and its place among the models. The made-up one is this test's.
import { expect, it } from "vitest";
import { modelProfiles, speechSynthesisUsd } from "../src/index.js";

const others = { eleven_made_up: { usdPerThousandCharacters: 0.1, description: "Made up." } };

it("each other model is a profile of its own, that takes and makes what the default does, at its price", () => {
  const [byDefault, other, ...rest] = modelProfiles(others);
  expect(other).toMatchObject({ id: "elevenlabs:eleven_made_up", runs: { kind: "model", name: "eleven_made_up" }, description: "Made up.", price: { basis: "rate", amount: 0.1, per: "thousand-characters", estimate: true } });
  expect([other!.inputs, other!.outputs, other!.parameters]).toEqual([byDefault!.inputs, byDefault!.outputs, byDefault!.parameters]);
  expect(rest.map((m) => m.id)).toEqual(["elevenlabs:forced-alignment"]);
  expect(byDefault!.id).toBe("elevenlabs:text-to-speech");
});

it("a line costs what its model does, and one nobody declared what the default does", () => {
  expect(speechSynthesisUsd(2000, "eleven_made_up", others)).toBe(0.2);
  expect(speechSynthesisUsd(2000, "eleven_unknown", others)).toBe(speechSynthesisUsd(2000));
});

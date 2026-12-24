import { describe, expect, it } from "vitest";
import { ELEVENLABS_PROFILES, modelProfiles } from "../src/index.js";

describe("the services read as models", () => {
  it("are priced, and named, by the profiles a call is made with", () => {
    const [speech, alignment] = ["text-to-speech", "forced-alignment"].map((name) => modelProfiles().find(({ id }) => id === `elevenlabs:${name}`));
    expect(speech).toMatchObject({
      runs: { name: ELEVENLABS_PROFILES.speechSynthesis.defaultModel },
      price: { amount: ELEVENLABS_PROFILES.speechSynthesis.usdPerThousandCharacters, per: "thousand-characters" },
      parameters: { properties: { outputFormat: { default: ELEVENLABS_PROFILES.speechSynthesis.outputFormat } } },
    });
    expect(alignment!.price).toMatchObject({ amount: ELEVENLABS_PROFILES.forcedAlignment.usdPerMinute, per: "minute" });
  });
});

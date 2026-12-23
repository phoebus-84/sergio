import { describe, expect, it } from "vitest";
import { modelProfiles, PRICE_KEYS, PUBLISHED_CREDITS, creditsToUsd, SPLAT_FRAME_LIMITS } from "../src/index.js";

const of = (key: string, operator = {}) => modelProfiles(operator).find((m) => m.id === `atlas:${key}`)!;

describe("the tasks read as models", () => {
  it("are one for each price, but the task this package cannot ask for", () => {
    expect(modelProfiles().map((m) => m.id)).toEqual(PRICE_KEYS.filter((key) => key !== "atlasChisel").map((key) => `atlas:${key}`));
  });

  it("have the published price, else the account's, else none, and never zero for one nobody said", () => {
    expect(of("posedImages2Splats.draft").price).toEqual({ basis: "rate", amount: creditsToUsd(PUBLISHED_CREDITS["posedImages2Splats.draft"]!), currency: "USD", per: "run", from: "published" });
    expect(of("posedImages2Splats.draft", { "posedImages2Splats.draft": 400 }).price).toMatchObject({ amount: 0.4, from: "operator" });
    expect(of("atlasGenerate.perView", { "atlasGenerate.perView": 20 }).price).toMatchObject({ amount: 0.02, per: "view" });
    expect(of("splats2Mesh").price).toMatchObject({ basis: "not-known" });
  });

  it("say their limits, and which has run against the real service", () => {
    const [min, max] = SPLAT_FRAME_LIMITS.refined;
    expect(of("posedImages2Splats.refined").inputs[0]).toMatchObject({ kind: "posed-frames", count: { min, max } });
    expect(modelProfiles().filter((m) => "verifiedOn" in m).map((m) => m.id)).toEqual(["atlas:images2PosedRGBD", "atlas:posedImages2Splats.draft", "atlas:splats2Mesh"]);
  });
});

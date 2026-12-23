import { describe, expect, it } from "vitest";
import { defineProfile, deprecationExample, fluxDevV1, getProfile, H3_MAX_LIP_SYNC, listProfiles } from "../src/profiles.js";
import { modelProfileOf, modelProfiles } from "../src/model-profiles.js";
import type { InputDeclaration, OutputDeclaration, ParameterField } from "../src/types.js";

const of = (id: string) => modelProfileOf(getProfile(id)!);
const input = (id: string, name: string) => of(id).inputs.find((i) => i.name === name);

describe("a fal profile read as a model", () => {
  it("is every endpoint of the registry, but the made-up deprecated one", () => {
    expect(modelProfiles().map((m) => m.id)).toEqual(listProfiles().filter((p) => p !== deprecationExample).map((p) => `fal:${p.profileId}`));
  });

  it("has each parameter once: as an input or as a setting", () => {
    for (const profile of listProfiles()) {
      const { inputs, parameters } = modelProfileOf(profile);
      expect([...inputs.map((i) => i.name), ...Object.keys(parameters.properties)].sort(), profile.profileId).toEqual(profile.parameterSchema.map((f) => f.name).sort());
    }
  });

  it("says the limits fal states, from where they are written", () => {
    expect(input("minimax/h3-max/lip-sync/image-to-video@v1", "audio_url")).toMatchObject({ kind: "audio", role: "speech", required: true, seconds: H3_MAX_LIP_SYNC.audioSeconds });
    expect(input("minimax/h3-max/lip-sync/image-to-video@v1", "image_url")).toMatchObject({ aspectRatio: H3_MAX_LIP_SYNC.imageAspectRatio });
    expect(input("minimax/h3/reference-to-video@v1", "reference_image_urls")).toMatchObject({ kind: "image", required: false, count: { min: 0, max: 9 } });
    expect(input("minimax/h3/image-to-video@v1", "end_image_url")).toMatchObject({ role: "last-frame", required: false });
    expect(of("minimax/h3/text-to-video@v1").outputs).toEqual([
      { kind: "video", seconds: { min: 4, max: 15 }, sizes: ["480P", "768P", "2K", "4K"], aspects: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
    ]);
    // "auto" is something to ask for, not a shape.
    expect(of("blackforestlabs/flux-3-max/text-to-video@v1").outputs[0]!.aspects).not.toContain("auto");
    expect(of("fal-ai/nano-banana-pro@v1").outputs).toEqual([
      { kind: "image", count: { min: 1, max: 4 }, sizes: ["1K", "2K", "4K"], aspects: ["1:1", "16:9", "9:16", "4:3", "3:4"], formats: ["jpeg", "png"] },
    ]);
  });

  it("gives the settings as a JSON Schema and the price as its rule", () => {
    const { parameters, price } = of("fal-ai/flux/dev@v1");
    expect(parameters.properties.num_inference_steps).toEqual({ type: "integer", minimum: 1, maximum: 50, default: 28, description: "Number of denoising steps." });
    expect(parameters.additionalProperties).toBe(false);
    expect(price).toMatchObject({ basis: "rule", rule: fluxDevV1.pricing.rule, usual: fluxDevV1.pricing.estimatedUnitCost, unverified: fluxDevV1.pricing.unverified });
  });

  it("carries a deprecation to the model that takes its place", () => {
    expect(modelProfileOf(deprecationExample).deprecation).toMatchObject({ replacedBy: "fal:fal-ai/flux/dev@v1", sunsetDate: "2025-01-15T00:00:00Z" });
  });
});

describe("inputs and outputs are checked when the profile is defined", () => {
  const field = (name: string): ParameterField => ({ name, type: "string", required: true, description: name });
  const define = (parameters: string[], inputs: Record<string, InputDeclaration>, outputs: OutputDeclaration[]) => () => defineProfile({
    profileId: "a/model@v1", endpointId: "a/model", operation: "text-to-image", contractVersion: "v1", parameterSchema: parameters.map(field), inputs, outputs,
    capabilities: fluxDevV1.capabilities, pricing: fluxDevV1.pricing,
  });
  const picture: OutputDeclaration[] = [{ kind: "image" }];

  it("refuses an input that is no parameter, a file nobody declared, no output, and a limit read from no parameter", () => {
    expect(define(["prompt"], { prompt: { kind: "text" } }, picture)).not.toThrow();
    expect(define(["prompt"], { image: { kind: "image" } }, picture)).toThrow(/a\/model@v1: inputs\.image is not a parameter/);
    expect(define(["mask_url"], {}, picture)).toThrow(/mask_url carries a file/);
    expect(define(["prompt"], {}, [])).toThrow(/outputs must say what is made/);
    expect(define(["prompt"], {}, [{ kind: "video", seconds: { parameter: "duration" } }])).toThrow(/outputs\.0\.seconds names duration/);
  });
});

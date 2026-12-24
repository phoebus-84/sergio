// ---------------------------------------------------------------------------
// A price is a rule in the profile, read by one function (ADR-0089)
// ---------------------------------------------------------------------------
// The arithmetic each tool had before the rules is kept here, as it was, and
// held to the function over every combination of parameters the tool accepts:
// where fal's catalogue agreed with the code, no amount may have moved.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { countedPrice, defaultPrice, priceOf, requirePrice } from "../src/pricing.js";
import {
  defineProfile, fluxDevV1, fluxFillV1, flux3MaxTextToVideo, getProfile, h3MaxLipSyncPriceUsd, hunyuanMotion, hyper3dRigging, listProfiles, meshyRigging,
  meshyRigPriceUsd, tripoH31ImageTo3d, tripoH31PriceUsd, wan22TurboImageToVideo,
} from "../src/profiles.js";
import type { PriceDeclaration, PriceRule } from "../src/types.js";
import { FalValidationError } from "../src/errors.js";

const usd = (profile: Parameters<typeof priceOf>[0], parameters: Record<string, unknown> = {}, measured = {}) => {
  const price = priceOf(profile, parameters, measured);
  if (!price.known) throw new Error(price.reason);
  return price.amount;
};
const profileOf = (id: string) => getProfile(id)!;
/** A profile that is nobody's, with a rule to try. */
const withRule = (rule: PriceRule, more: Partial<PriceDeclaration> = {}) => ({
  profileId: "a/model@v1", parameterSchema: [], pricing: { rule, currency: "USD", source: { readOn: "2026-01-01", from: "this test" }, ...more },
});

describe("what the code charged before, where the catalogue agrees with it", () => {
  const H3 = { "480P": 0.05, "768P": 0.06, "2K": 0.13, "4K": 0.16 };
  const TURBO = { "480P": 0.025, "768P": 0.04, "1080P": 0.08 };
  const oldH3 = (perSecond: number, seconds: number) => Math.round(perSecond * seconds * 1000) / 1000;

  it.each([
    // Reference to video costs the same up to five reference images; the rest of its price is below.
    ["minimax/h3/text-to-video@v1", H3], ["minimax/h3/image-to-video@v1", H3], ["minimax/h3/reference-to-video@v1", H3],
    ["minimax/h3-max-turbo/image-to-video@v1", TURBO],
  ])("%s: per second by resolution, 4 to 15 s", (id, table) => {
    expect(profileOf(id).parameterSchema.find((f) => f.name === "resolution")!.enumValues).toEqual(Object.keys(table));
    for (const [resolution, perSecond] of Object.entries(table)) {
      for (let duration = 4; duration <= 15; duration++) expect(usd(profileOf(id), { resolution, duration }), `${resolution} ${duration}`).toBe(oldH3(perSecond, duration));
    }
  });

  it("lip sync: per second of audio by resolution, 1.2 times over 15 s, every tenth and some odd lengths", () => {
    const table = { "480P": 0.05, "768P": 0.08, "1080P": 0.16, "2K": 0.32 } as const;
    const old = (perSecond: number, seconds: number) => Math.round(perSecond * seconds * (seconds > 15 ? 1.2 : 1) * 1e6) / 1e6;
    const lengths = [...Array.from({ length: 551 }, (_, i) => (50 + i) / 10), 7.333333, 14.999, 15.000001, 22.05];
    for (const [resolution, perSecond] of Object.entries(table)) {
      for (const seconds of lengths) {
        expect(usd(profileOf("minimax/h3-max/lip-sync/image-to-video@v1"), { resolution }, { seconds }), `${resolution} ${seconds}`).toBe(old(perSecond, seconds));
        expect(h3MaxLipSyncPriceUsd(resolution as keyof typeof table, seconds)).toBe(old(perSecond, seconds));
      }
    }
  });

  it("Wan 2.2 turbo: per video by resolution", () => {
    for (const [resolution, price] of Object.entries({ "480p": 0.05, "580p": 0.075, "720p": 0.1 })) expect(usd(wan22TurboImageToVideo, { resolution })).toBe(price);
    expect(usd(wan22TurboImageToVideo)).toBe(0.1);
  });

  it("Tripo H3.1: textures, detailed geometry, quad", () => {
    const base = { none: 0.2, standard: 0.3, detailed: 0.4 };
    for (const texture of ["none", "standard", "detailed"] as const) for (const detailedGeometry of [undefined, false, true]) for (const quad of [undefined, false, true]) {
      const old = Math.round((base[texture] + (detailedGeometry ? 0.2 : 0) + (quad ? 0.05 : 0)) * 100) / 100;
      // As pva_generate_model writes the request.
      const request = {
        texture: texture !== "none", pbr: texture !== "none", ...(texture === "detailed" ? { texture_quality: "detailed" } : {}),
        ...(detailedGeometry ? { geometry_quality: "detailed" } : {}), ...(quad ? { quad: true } : {}),
      };
      expect(usd(tripoH31ImageTo3d, request), JSON.stringify(request)).toBe(old);
      expect(tripoH31PriceUsd({ texture, detailedGeometry, quad })).toBe(old);
    }
    expect(usd(tripoH31ImageTo3d, { texture: false }), "PBR implies textures").toBe(0.3);
  });

  it("the rigs and the motion: one price, and Meshy's preset clip", () => {
    expect([usd(hyper3dRigging), usd(meshyRigging), usd(hunyuanMotion, { duration: 12 })]).toEqual([0.2, 0.2, 0.08]);
    expect([usd(meshyRigging, { enable_animation: true }), meshyRigPriceUsd({ animation: true })]).toEqual([0.32, 0.32]);
  });
});

describe("the two pictures that were wrong", () => {
  it("FLUX dev is paid by the megapixel, rounded up, for each picture, and says what is not verified", () => {
    const sizes = { square_hd: 0.05, square: 0.025, portrait_4_3: 0.025, portrait_16_9: 0.025, landscape_4_3: 0.025, landscape_16_9: 0.025 };
    expect(Object.keys(sizes)).toEqual(fluxDevV1.parameterSchema.find((f) => f.name === "image_size")!.enumValues);
    for (const [image_size, price] of Object.entries(sizes)) expect(usd(fluxDevV1, { image_size }), image_size).toBe(price);
    expect(usd(fluxDevV1, { image_size: "square_hd", num_images: 4 })).toBe(0.2);
    expect(priceOf(fluxDevV1, { image_size: "square_hd" })).toMatchObject({ note: expect.stringMatching(/1024×1024 is counted as 2 megapixels, rounded up as fal bills them\. The pixels behind fal's names for a size are not on its pages/) });
    expect(priceOf(fluxDevV1, { image_size: "landscape_16_9" })).toMatchObject({ note: expect.stringMatching(/1024×576 is counted as 1 megapixel, rounded up/) });
  });

  it("Nano Banana Pro is $0.15 a picture, double at 4K, and web search is more", () => {
    const nano = profileOf("fal-ai/nano-banana-pro@v1");
    expect(["1K", "2K", "4K"].map((resolution) => usd(nano, { resolution }))).toEqual([0.15, 0.15, 0.3]);
    expect(usd(nano, { resolution: "2K", num_images: 3 })).toBe(0.45);
    expect(usd(nano, { resolution: "2K", enable_web_search: true })).toBe(0.165);
    expect(priceOf(nano, { resolution: "2K" })).not.toHaveProperty("note");
  });
});

describe("H3 reference to video", () => {
  const price = (images: number, more = {}) => usd(profileOf("minimax/h3/reference-to-video@v1"), { resolution: "768P", duration: 5, reference_image_urls: Array(images).fill("https://a.example/i.png"), ...more });

  it("adds $0.08 for each reference image past the fifth, whatever the length", () => {
    expect([0, 1, 5, 6, 9].map((n) => price(n))).toEqual([0.3, 0.3, 0.3, 0.38, 0.62]);
    expect(price(6, { duration: 10 })).toBe(0.68);
    expect(priceOf(profileOf("minimax/h3/reference-to-video@v1"), { reference_image_urls: "one" }).known).toBe(false);
  });
});

describe("a rule is checked when the profile is defined", () => {
  const source = { readOn: "2026-12-22", from: "this test" };
  const define = (pricing: unknown) => defineProfile({
    profileId: "a/model@v1", endpointId: "a/model", operation: "text-to-image", contractVersion: "v1", parameterSchema: [], inputs: {}, outputs: [{ kind: "image" }], capabilities: fluxDevV1.capabilities,
    pricing: pricing as PriceDeclaration,
  });
  const megapixel = (pixels: unknown) => ({ per: "megapixel", amount: 1, size: { parameter: "size", pixels } });
  const bad: [string, unknown, RegExp][] = [
    ["an amount of zero", { per: "request", amount: 0 }, /rule\.amount/],
    ["no amount", { per: "request" }, /rule\.amount/],
    ["an amount that is not finite", { per: "second", amount: Number.POSITIVE_INFINITY, seconds: { parameter: "duration" } }, /rule\.amount/],
    ["a negative amount in a table", { per: "request", amount: { parameter: "size", amounts: { big: 1, small: -1 } } }, /rule\.amount\.amounts\.small/],
    ["an empty table", { per: "request", amount: { parameter: "size", amounts: {} } }, /rule\.amount\.amounts/],
    ["a table that names no parameter", { per: "request", amount: { amounts: { big: 1 } } }, /rule\.amount\.parameter/],
    ["an extra of nothing", { per: "request", amount: 1, extras: [{ when: { quad: true }, add: 0 }] }, /rule\.extras\.0\.add/],
    ["an extra for no parameter", { per: "request", amount: 1, extras: [{ when: {}, add: 1 }] }, /rule\.extras\.0\.when/],
    ["no seconds", { per: "second", amount: 1 }, /rule\.seconds/],
    ["a multiplier of zero", { per: "second", amount: 1, seconds: { parameter: "duration" }, longer: { overSeconds: 15, multiplier: 0 } }, /rule\.longer\.multiplier/],
    ["an empty table of sizes", megapixel({}), /rule\.size\.pixels/],
    ["a size of no pixels", megapixel({ square: [0, 0] }), /rule\.size\.pixels\.square/],
    ["a size of one side", megapixel({ square: [512] }), /rule\.size\.pixels\.square/],
    ["a reserve of zero", { per: "token", reserve: 0 }, /rule\.reserve/],
    ["an unknown kind", { per: "minute", amount: 1 }, /rule\.per/],
    ["no rule", undefined, /rule/],
  ];

  it.each(bad)("refuses %s, naming the profile and the field; and priceOf, handed it, says not known", (_what, rule, field) => {
    const pricing = { rule, currency: "USD", source };
    expect(() => define(pricing)).toThrow(FalValidationError);
    expect(() => define(pricing)).toThrow(/^a\/model@v1: pricing\./);
    expect(() => define(pricing)).toThrow(field);
    expect(priceOf({ profileId: "a/model@v1", parameterSchema: [], pricing: pricing as PriceDeclaration }, { size: "square", duration: 5 })).toMatchObject({ known: false, reason: expect.stringMatching(field) });
  });

  it("refuses a price with no date, unless it is marked as never read and says what is not verified", () => {
    const rule = { per: "request", amount: 1 };
    for (const wrong of [undefined, { from: "x" }, { readOn: "yesterday", from: "x" }, { readOn: "2026-02-31", from: "x" }]) {
      expect(() => define({ rule, currency: "USD", source: wrong }), JSON.stringify(wrong)).toThrow(/^a\/model@v1: pricing\.source\.readOn/);
    }
    expect(() => define({ rule, currency: "USD", source: { readOn: null, from: "x" } })).toThrow(/pricing\.unverified/);
    expect(() => define({ rule, currency: "USD", source: { readOn: "2026-12-22" } })).toThrow(/pricing\.source\.from/);
    expect(define({ rule, currency: "USD", source: { readOn: null, from: "x" }, unverified: "Nobody has read it" }).pricing.estimatedUnitCost).toBe(1);
  });

  it("an amount too small to count is not known, never nothing", () => {
    expect(priceOf(withRule({ per: "request", amount: 1e-9 }))).toMatchObject({ known: false });
  });
});

describe("a price that is not known says why", () => {
  it("a value the rule has no price for", () => {
    expect(priceOf(profileOf("minimax/h3/image-to-video@v1"), { resolution: "1080P" }))
      .toEqual({ known: false, currency: "USD", reason: "minimax/h3/image-to-video@v1 has no price for resolution 1080P: it has one for 480P, 768P, 2K, 4K" });
    expect(priceOf(fluxDevV1, { image_size: "toString" }).known).toBe(false);
  });

  it("a length nobody measured, or a count that is none", () => {
    expect(priceOf(profileOf("minimax/h3-max/lip-sync/image-to-video@v1"))).toMatchObject({ known: false, reason: expect.stringMatching(/priced by the second, and the length of the audio is undefined/) });
    for (const duration of [0, -1, Number.NaN, "5"]) expect(priceOf(profileOf("minimax/h3/image-to-video@v1"), { duration }).known, String(duration)).toBe(false);
    for (const num_images of [0, 1.5, "2"]) expect(priceOf(fluxDevV1, { num_images }).known, String(num_images)).toBe(false);
  });

  it("by tokens: not known, or what is declared to be held for it", () => {
    expect(priceOf(withRule({ per: "token" }))).toEqual({ known: false, currency: "USD", reason: "a/model@v1 is paid by the token: what a call costs is not known before it is made" });
    expect(priceOf(withRule({ per: "token", reserve: 0.2 }))).toEqual({ known: true, amount: 0.2, currency: "USD", note: expect.stringMatching(/paid by the token/) });
    expect(() => requirePrice(withRule({ per: "token" }))).toThrow(FalValidationError);
  });
});

describe("every profile's price", () => {
  it("says the day it was read and where, or that nobody has verified it", () => {
    for (const { profileId, pricing } of listProfiles()) {
      expect(pricing.source.from, profileId).toBeTruthy();
      if (pricing.source.readOn === null) expect(pricing.unverified, profileId).toBeTruthy();
      else expect(pricing.source.readOn, profileId).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(fluxFillV1.pricing).toMatchObject({ estimatedUnitCost: 0.006, source: { readOn: null }, unverified: expect.stringMatching(/was not found at fal on 2026-12-22/) });
    expect(priceOf(fluxFillV1)).toMatchObject({ known: true, amount: 0.006, note: expect.stringMatching(/was not found at fal on 2026-12-22/) });
  });

  it("turns on parameters the endpoint has, and prices every value they can take", () => {
    // Nano Banana's web search is in fal's price and not in the profile's schema: no request can ask for it yet.
    const notAsked = ["fal-ai/nano-banana-pro@v1 enable_web_search"];
    for (const profile of listProfiles()) {
      const { rule } = profile.pricing;
      const tables = [
        ...(rule.per !== "token" && typeof rule.amount === "object" ? [[rule.amount.parameter, rule.amount.amounts] as const] : []),
        ...(rule.per === "megapixel" ? [[rule.size.parameter, rule.size.pixels] as const] : []),
      ];
      const names = [
        ...tables.map(([name]) => name),
        ...(rule.per === "request" ? (rule.extras ?? []).flatMap((e) => Object.keys(e.when)) : []),
        ...(rule.per === "second" && "parameter" in rule.seconds ? [rule.seconds.parameter] : []),
        ...(rule.per === "second" && rule.beyond ? [rule.beyond.parameter] : []),
        ...("times" in rule && rule.times ? [rule.times] : []),
      ];
      const schema = profile.parameterSchema.map((f) => f.name);
      expect(names.filter((n) => !schema.includes(n) && !notAsked.includes(`${profile.profileId} ${n}`)), profile.profileId).toEqual([]);
      for (const [name, table] of tables) {
        expect(Object.keys(table), profile.profileId).toEqual(expect.arrayContaining([...profile.parameterSchema.find((f) => f.name === name)!.enumValues!]));
      }
    }
  });

  it("cannot be changed", () => {
    expect(Object.isFrozen(fluxDevV1.pricing.rule)).toBe(true);
    expect(Object.isFrozen((flux3MaxTextToVideo.pricing.rule as { amount: { amounts: object } }).amount.amounts)).toBe(true);
  });

  it("keeps one number for the default request, worked out from the rule", () => {
    for (const p of listProfiles()) expect(p.pricing.estimatedUnitCost, p.profileId).toBe(defaultPrice(p));
    // What these came to when their prices were read. A new model's price is in its profile alone: it needs no line here.
    expect(Object.fromEntries(listProfiles().map((p) => [p.profileId, p.pricing.estimatedUnitCost]))).toMatchObject({
      "fal-ai/flux/dev@v1": 0.025, "fal-ai/flux/fill@v1": 0.006, "fal-ai/nano-banana-pro@v1": 0.15,
      "blackforestlabs/flux-3-max/text-to-video@v1": 0.85, "blackforestlabs/flux-3-max/image-to-video@v1": 0.85,
      "minimax/h3/text-to-video@v1": 0.65, "minimax/h3/image-to-video@v1": 0.65, "minimax/h3/reference-to-video@v1": 0.65,
      "minimax/h3-max-turbo/image-to-video@v1": 0.2, "minimax/h3-max/lip-sync/image-to-video@v1": 0.4, "wan/v2.2-a14b/image-to-video/turbo@v1": 0.1,
      "tripo3d/h3.1/image-to-3d@v1": 0.3, "hyper3d/rigging@v1": 0.2, "meshy/rigging@v1": 0.2, "fal-ai/hunyuan-motion@v1": 0.08, "fal-ai/legacy/model@v1": 0.01,
    });
  });

  it("a finished call fal gave no cost for is counted at its own price, not the default's", () => {
    expect(countedPrice(profileOf("minimax/h3/text-to-video@v1"), { resolution: "480P", duration: 4 })).toBe(0.2);
    expect(countedPrice(profileOf("minimax/h3-max/lip-sync/image-to-video@v1"), { resolution: "2K" })).toBe(0.4);
  });
});

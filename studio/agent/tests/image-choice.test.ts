// ---------------------------------------------------------------------------
// A picture says what made it, and a person chooses with what (ADR-0086)
// ---------------------------------------------------------------------------
// pva_generate_image(s) with fal and the ChatGPT plan both faked at fetch:
// what is sent with no new input is pinned, each input is followed into the
// provider's request, what a provider cannot honour is refused before
// anything is spent, and the record beside each picture is read back.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fluxDevV1, type ParameterField } from "@av/fal-media";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { validateImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { registerArchiveTools } from "../src/archive-tools.js";
import { registerCapabilityTools } from "../src/capability-tools.js";

const REF = { channel: "sample", series: "stories", episode: "one" };
const TOKEN = (() => {
  const encode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } })}.sig`;
})();
/** A 1×1 PNG: a picture whose size can be read. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** While true, no file can be renamed into place: a record that cannot be written. */
let noRename = false;
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: async (from: string, to: string) => {
    if (noRename && to.endsWith(".provenance.json")) throw new Error("EROFS: read-only file system");
    return actual.rename(from, to);
  } };
});

/** What fal's registry has besides its own, by the test that puts it there. */
const more = vi.hoisted(() => [] as unknown[]);
vi.mock("@av/fal-media", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/fal-media")>();
  return { ...actual, listProfiles: () => [...actual.listProfiles(), ...more], modelProfiles: () => [...actual.modelProfiles(), ...more.map((one) => actual.modelProfileOf(one as never))] };
});
/** A made-up model that draws from words, declared with these parameters besides the prompt. */
const declare = (endpointId: string, ...fields: Partial<ParameterField>[]) => more.push({
  ...fluxDevV1, profileId: `${endpointId}@v1`, endpointId, inputs: { prompt: { kind: "text" } }, outputs: [{ kind: "image" }], pricing: { ...fluxDevV1.pricing, rule: { per: "request", amount: 0.05 }, unverified: undefined },
  parameterSchema: [fluxDevV1.parameterSchema[0], ...fields.map((field) => ({ required: false, description: "", ...field }))],
});

interface Tool { name: string; parameters: { properties: Record<string, { description?: string }> }; execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: Record<string, any>; isError?: boolean }> }

let root: string;
let dir: string;
let tools: Map<string, Tool>;
let sent: { url: string; body: Record<string, any> }[];
let falAnswer: Record<string, unknown>;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-choice-"));
  dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  mkdirSync(join(dir, "journal"), { recursive: true });
  for (const name of ["AVG_LIBRARY_ROOT", "FAL_KEY"]) saved[name] = process.env[name];
  process.env.AVG_LIBRARY_ROOT = root;
  process.env.FAL_KEY = "a-key-for-tests";
  sent = [];
  more.length = 0;
  noRename = false;
  falAnswer = { images: [{ url: "https://cdn.example/out.jpg" }], seed: 7 };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.startsWith("https://fal.run/")) {
      sent.push({ url, body: JSON.parse(init!.body!) });
      return new Response(JSON.stringify(falAnswer));
    }
    if (url.includes("chatgpt.com")) {
      sent.push({ url, body: JSON.parse(init!.body!) });
      const events = [
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_item.done", item: { type: "image_generation_call", result: PNG.toString("base64"), revised_prompt: "A tall lighthouse, at dusk" } },
      ];
      return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }
    if (url.startsWith("https://cdn.example/")) return new Response(PNG);
    throw new Error(`unexpected fetch ${url}`);
  }));
  tools = new Map();
  const pi = { registerTool: (t: Tool) => tools.set(t.name, t) } as never;
  registerCapabilityTools(pi);
  registerArchiveTools(pi);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(root, { recursive: true, force: true });
});

const ctx = { modelRegistry: { getApiKeyForProvider: async () => TOKEN } };
const draw = (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
  tools.get("pva_generate_image")!.execute("c", { ...REF, sceneId: "s1", prompt: "a lighthouse at dusk", ...params }, signal, undefined, ctx);
const record = (name = "s1") => JSON.parse(readFileSync(join(dir, "assets", "images", `${name}.provenance.json`), "utf-8"));
const journal = () => existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")) : [];
const configure = (provider: string) => writeFileSync(join(root, REF.channel, "pipeline.yaml"), `image:\n  provider: ${provider}\n`);

it("fal's key and the prompt are not sent on to where fal.run redirects", async () => {
  const asked: { url: string; redirect?: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ url, redirect: init?.redirect });
    return new Response(null, { status: 307, headers: { location: "https://elsewhere.example/fal-ai/flux/dev" } });
  });
  await expect(draw()).rejects.toThrow(/elsewhere\.example/);
  expect(asked).toEqual([{ url: "https://fal.run/fal-ai/flux/dev", redirect: "manual" }]);
});

describe("with no new input, a picture is asked for as it always was", () => {
  it("fal: FLUX dev, 16:9, 28 steps, and nothing else", async () => {
    await draw();
    expect(sent).toEqual([{ url: "https://fal.run/fal-ai/flux/dev", body: { prompt: "a lighthouse at dusk", image_size: "landscape_16_9", num_inference_steps: 28 } }]);
  });

  it("fal: the configured model, schnell at 4 steps, Nano Banana by its own names, and a model nobody knows as before", async () => {
    configure("fal-ai/flux/schnell"); await draw();
    configure("fal-ai/nano-banana-pro"); await draw();
    configure("someone/elses-model"); await draw();
    expect(sent.map((s) => s.body)).toEqual([
      { prompt: "a lighthouse at dusk", image_size: "landscape_16_9", num_inference_steps: 4 },
      { prompt: "a lighthouse at dusk", aspect_ratio: "16:9", resolution: "2K", output_format: "png", num_images: 1 },
      { prompt: "a lighthouse at dusk", image_size: "landscape_16_9", num_inference_steps: 28 },
    ]);
  });

  it("the ChatGPT plan: the default model, a PNG, no size", async () => {
    configure("openai-codex");
    await draw();
    expect(sent[0]!.body.model).toBe("gpt-6.1-sol");
    expect(sent[0]!.body.tools).toEqual([{ type: "image_generation", output_format: "png" }]);
  });
});

describe("a model is asked for by the names in its profile", () => {
  const asked = () => sent.map(({ body: { prompt: _prompt, ...body } }) => body);

  it("a shape, a seed and steps only where it says it takes them", async () => {
    declare("someone/plain");
    declare("someone/ratios", { name: "aspect_ratio", type: "enum", enumValues: ["1:1", "16:9"], defaultValue: "1:1" }, { name: "seed", type: "integer" });
    declare("someone/sizes", { name: "image_size", type: "enum", enumValues: ["square_hd", "landscape_16_9"] }, { name: "num_inference_steps", type: "integer", defaultValue: 12 });
    await draw({ provider: "fal", model: "someone/plain" });
    await draw({ provider: "fal", model: "someone/ratios", aspectRatio: "16:9", seed: 3 });
    await draw({ provider: "fal", model: "someone/sizes", aspectRatio: "1:1" });
    expect(asked()).toEqual([{}, { aspect_ratio: "16:9", seed: 3 }, { image_size: "square_hd", num_inference_steps: 12 }]);
  });

  it("whatever it is called: a name like a shipped model's says nothing of what it takes", async () => {
    declare("acme/nano-banana-mini", { name: "aspect_ratio", type: "enum", enumValues: ["1:1", "4:3"], defaultValue: "1:1" });
    declare("acme/nano-banana-large", { name: "aspect_ratio", type: "enum", enumValues: ["1:1", "16:9"] }, { name: "resolution", type: "enum", enumValues: ["1K", "2K"] }, { name: "output_format", type: "enum", enumValues: ["jpeg", "webp"] });
    declare("someone/small", { name: "resolution", type: "enum", enumValues: ["0.5K", "1K"] }, { name: "output_format", type: "enum", enumValues: ["png"] }, { name: "num_images", type: "integer" });
    await draw({ provider: "fal", model: "acme/nano-banana-mini" });
    await expect(draw({ provider: "fal", model: "acme/nano-banana-mini", aspectRatio: "16:9" })).rejects.toThrow(/draws no 16:9: it is one of 1:1, 4:3/);
    await draw({ provider: "fal", model: "acme/nano-banana-large" });
    await draw({ provider: "fal", model: "someone/small" });
    expect(asked()).toEqual([{}, { aspect_ratio: "16:9", resolution: "2K" }, {}]);
  });

  // Every shape, with a seed and without, of each model that ships: taken from the code before a request was read from the profile.
  const SIZES = { "16:9": "landscape_16_9", "9:16": "portrait_16_9", "1:1": "square_hd", "4:3": "landscape_4_3", "3:4": "portrait_4_3" };
  it.each([
    ["fal-ai/flux/dev", (shape: keyof typeof SIZES) => `"image_size":"${SIZES[shape]}","num_inference_steps":28`],
    ["fal-ai/flux/schnell", (shape: keyof typeof SIZES) => `"image_size":"${SIZES[shape]}","num_inference_steps":4`],
    ["fal-ai/nano-banana-pro", (shape: keyof typeof SIZES) => `"aspect_ratio":"${shape}","resolution":"2K","output_format":"png","num_images":1`],
  ] as const)("%s is sent what it always was, to the byte", async (model, body) => {
    const shapes = [undefined, ...Object.keys(SIZES) as (keyof typeof SIZES)[]];
    for (const aspectRatio of shapes) for (const seed of [undefined, 3]) await draw({ provider: "fal", model, ...(aspectRatio ? { aspectRatio } : {}), ...(seed !== undefined ? { seed } : {}) });
    expect(sent.map((one) => JSON.stringify(one.body))).toEqual(shapes.flatMap((shape) => ["", ',"seed":3'].map((seed) => `{"prompt":"a lighthouse at dusk",${body(shape ?? "16:9")}${seed}}`)));
  });

  it("a shape it does not have is refused when asked for, and left to the model when not", async () => {
    declare("someone/squares", { name: "aspect_ratio", type: "enum", enumValues: ["1:1", "4:3"], defaultValue: "1:1" });
    await expect(draw({ provider: "fal", model: "someone/squares", aspectRatio: "16:9" })).rejects.toThrow(/someone\/squares draws no 16:9: it is one of 1:1, 4:3/);
    expect(sent).toEqual([]);
    await draw({ provider: "fal", model: "someone/squares" });
    expect(asked()).toEqual([{}]);
  });
});

describe("a person chooses with what", () => {
  it("each choice reaches fal's request", async () => {
    await draw({ model: "fal-ai/flux/schnell", aspectRatio: "9:16", seed: 41 });
    await draw({ model: "fal-ai/nano-banana-pro", aspectRatio: "1:1" });
    expect(sent).toEqual([
      { url: "https://fal.run/fal-ai/flux/schnell", body: { prompt: "a lighthouse at dusk", image_size: "portrait_16_9", num_inference_steps: 4, seed: 41 } },
      { url: "https://fal.run/fal-ai/nano-banana-pro", body: { prompt: "a lighthouse at dusk", aspect_ratio: "1:1", resolution: "2K", output_format: "png", num_images: 1 } },
    ]);
  });

  it("Nano Banana Pro takes a seed, and a request without one is what it was, byte for byte", async () => {
    await draw({ model: "fal-ai/nano-banana-pro" });
    await draw({ model: "fal-ai/nano-banana-pro", seed: 3 });
    const before = '{"prompt":"a lighthouse at dusk","aspect_ratio":"16:9","resolution":"2K","output_format":"png","num_images":1}';
    expect(sent.map((s) => JSON.stringify(s.body))).toEqual([before, before.replace("}", ',"seed":3}')]);
  });

  it("the provider of one call wins over the series', and takes that provider's model", async () => {
    await draw({ provider: "openai-codex", model: "gpt-another" });
    expect(sent[0]!.url).toContain("chatgpt.com");
    expect(sent[0]!.body.model).toBe("gpt-another");
    configure("openai-codex");
    await draw({ provider: "fal" });
    expect(sent[1]!.url).toBe("https://fal.run/fal-ai/flux/dev");
  });

  it("each picture of a batch has its own", async () => {
    const out = await tools.get("pva_generate_images")!.execute("c", { ...REF, images: [
      { sceneId: "a", prompt: "one", seed: 1 }, { sceneId: "b", prompt: "two", provider: "openai-codex" }, { sceneId: "c", prompt: "three", provider: "openai-codex", seed: 1 },
    ] }, undefined, undefined, ctx);
    expect(out.content[0]!.text).toMatch(/^2\/3 images generated/);
    expect(out.content[0]!.text).toMatch(/c: ❌ Failed: openai-codex takes no seed/);
    expect(record("a")).toMatchObject({ tool: "pva_generate_images", provider: "fal", prompt: "one" });
    expect(record("b")).toMatchObject({ tool: "pva_generate_images", provider: "openai-codex", prompt: "two" });
  });

  it.each([
    [{ provider: "openai-codex", aspectRatio: "1:1" }, /openai-codex takes no aspectRatio/],
    [{ provider: "openai-codex", seed: 3 }, /openai-codex takes no seed/],
    [{ provider: "openai-codex", model: "fal-ai/flux/dev" }, /for a fal model pass provider "fal"/],
    [{ provider: "comfyui" }, /made with pva_comfyui_run/],
    [{ model: "gpt-6.1-sol" }, /not a fal model id/],
    [{ model: "fal-ai/../queue" }, /not a fal model id/],
    [{ model: "fal-ai/nano-banana", seed: 3 }, /seed cannot be promised/],
    [{ model: "someone/elses-model", seed: 3 }, /seed cannot be promised/],
    [{ model: "someone/elses-model", aspectRatio: "1:1" }, /aspectRatio cannot be promised/],
    [{ model: "minimax/h3/image-to-video" }, /does not draw a picture from a prompt/],
    [{ model: "fal-ai/flux/fill" }, /does not draw a picture from a prompt/],
    [{ aspectRatio: "7:5" }, /is not offered/],
    [{ referenceImagePaths: ["assets/images/x.png"] }, /referenceImagePaths requires provider "openai-codex"/],
    [{ referenceIds: ["ferry"] }, /referenceIds requires provider "openai-codex"/],
    [{ provider: "openai-codex", referenceImagePaths: ["a.png", "b.png", "c.png"], referenceIds: ["a", "b", "c"] }, /5 others at most, and 6 are given/],
    [{ provider: "openai-codex", referenceIds: ["ferry"] }, /there is no reference picture ferry seen from/],
  ])("%j is refused with a sentence, before anything is sent, reserved or written", async (choice, why) => {
    await expect(draw(choice)).rejects.toThrow(why);
    expect(sent).toEqual([]);
    expect(journal()).toEqual([]);
    expect(existsSync(join(dir, "assets"))).toBe(false);
  });

  it("says what each input does: a panel is drawn from the schema", () => {
    const { properties } = tools.get("pva_generate_image")!.parameters;
    for (const name of ["sceneId", "prompt", "provider", "model", "aspectRatio", "seed", "outputWidth", "outputHeight", "referenceImagePaths", "referenceIds"]) {
      expect(properties[name]?.description, name).toBeTruthy();
    }
  });
});

describe("a picture says what made it", () => {
  it("fal: the prompt, the model, the settings, the seed fal gave, and the price the ledger settled", async () => {
    const out = await draw({ aspectRatio: "4:3" });
    const made = record();
    expect(validateImageProvenance(made)).toEqual([]);
    expect(made).toEqual({
      apiVersion: "studio.video/v1alpha1", kind: "ImageProvenance", tool: "pva_generate_image",
      provider: "fal", model: "fal-ai/flux/dev", prompt: "a lighthouse at dusk", aspectRatio: "4:3", seed: 7, references: [],
      binding: { role: "still-from-prompt", rule: "default", provider: "fal", model: "fal:fal-ai/flux/dev@v1", revision: "v1", declared: true, where: ["cloud"] },
      reserveId: journal().find((e) => e.type === "spend-settled")!.data.reserveId,
      request: { image_size: "landscape_4_3", num_inference_steps: 28 },
      again: { provider: "fal", model: "fal-ai/flux/dev", prompt: "a lighthouse at dusk", aspectRatio: "4:3", seed: 7 },
      cost: { basis: "estimate", amount: 0.025, currency: "USD", profile: "fal-ai/flux/dev@v1" },
      output: { path: "assets/images/s1.jpg", sha256: sha(PNG) }, size: { width: 1, height: 1 },
      completedAt: expect.any(String),
    });
    expect(journal().filter((e) => e.type.startsWith("spend-")).at(-1)!.data).toMatchObject({ basis: "estimate", cost: { currency: "USD", micros: 25_000 } });
    expect(out.details.provenancePath).toMatch(/s1\.provenance\.json$/);
  });

  it("the seed sent when fal gives none back, none when nobody said one, and no amount for a model with no price", async () => {
    falAnswer = { images: [{ url: "https://cdn.example/out.jpg" }] };
    await draw({ seed: 5 });
    expect(record().seed).toBe(5);
    configure("someone/elses-model");
    await draw();
    expect(record()).not.toHaveProperty("seed");
    expect(record().cost).toEqual({ basis: "unpriced", profile: "someone/elses-model" });
  });

  it("the ChatGPT plan: the revised prompt, the references by hash, and a subscription's cost", async () => {
    mkdirSync(join(dir, "assets", "images"), { recursive: true });
    writeFileSync(join(dir, "assets", "images", "hero.png"), PNG);
    await draw({ provider: "openai-codex", referenceImagePaths: ["assets/images/hero.png"] });
    const made = record();
    expect(validateImageProvenance(made)).toEqual([]);
    expect(made).toMatchObject({
      provider: "openai-codex", model: "gpt-6.1-sol", prompt: "a lighthouse at dusk", revisedPrompt: "A tall lighthouse, at dusk", providerRequestId: "resp_1",
      references: [{ path: "assets/images/hero.png", sha256: sha(PNG) }],
      cost: { basis: "subscription", amount: 0, currency: "USD", profile: "gpt-6.1-sol (subscription)" },
      output: { path: "assets/images/s1.png" },
    });
    expect(made).not.toHaveProperty("aspectRatio");
    expect(made).not.toHaveProperty("seed");
  });

  it("a picture guided by a reference-only one says which, by its id; one of no record says nothing", async () => {
    const still = Buffer.concat([PNG, Buffer.from("a frame")]);
    mkdirSync(join(dir, "references"), { recursive: true });
    mkdirSync(join(dir, "assets", "images"), { recursive: true });
    writeFileSync(join(dir, "references", "ferry.png"), still);
    writeFileSync(join(dir, "assets", "images", "hero.png"), PNG);
    writeFileSync(join(dir, referenceRecordPath("ferry")), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${sha(still)}`, bytes: still.length, mime: "image/png", width: 1, height: 1 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
    await draw({ provider: "openai-codex", referenceImagePaths: ["references/ferry.png", "assets/images/hero.png"] });
    expect(validateImageProvenance(record())).toEqual([]);
    expect(record().references).toEqual([
      { path: "references/ferry.png", sha256: sha(still), reference: { id: "ferry", use: "reference-only", at: { level: "episode", ...REF } } }, { path: "assets/images/hero.png", sha256: sha(PNG) },
    ]);
    expect(record().again.referenceImagePaths).toEqual(["references/ferry.png", "assets/images/hero.png"]);
  });

  describe("a reference kept above the unit guides a picture in it, named by its id", () => {
    const FILM = { channel: "tide", series: "010-shore", episode: "010-sky" };
    const keep = (folder: string, id: string, mark: string, use = "reference-only") => {
      const still = Buffer.concat([PNG, Buffer.from(mark)]);
      mkdirSync(join(root, folder, "references"), { recursive: true });
      writeFileSync(join(root, folder, "references", `${id}.png`), still);
      writeFileSync(join(root, folder, referenceRecordPath(id)), JSON.stringify({
        apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id, use, useSetBy: "human",
        file: { path: `references/${id}.png`, hash: `sha256:${sha(still)}`, bytes: still.length, mime: "image/png", width: 1, height: 1 },
        from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
      }));
      return still;
    };
    const cases = [
      ["an episode, its series' and its channel's", REF, `${REF.channel}/series/${REF.series}/episodes/${REF.episode}`, `${REF.channel}/series/${REF.series}`, REF.channel, ["series", "channel"]],
      ["a shot, its scene's and its film's", FILM, "tide/scenes/010-shore/shots/010-sky", "tide/scenes/010-shore", "tide", ["scene", "film"]],
    ] as const;

    beforeEach(() => {
      mkdirSync(join(root, "tide/scenes/010-shore/shots/010-sky/journal"), { recursive: true });
      writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
    });

    it.each(cases)("%s: the nearest wins, the bytes sent are that level's, nothing is copied, and the record says which and where", async (_name, unit, own, middle, top, [near, far]) => {
      const nearest = keep(middle, "ferry", "near");
      keep(top, "ferry", "hidden");
      const highest = keep(top, "salt", "far", "free");
      const made = () => JSON.parse(readFileSync(join(root, own, "assets/images/s1.provenance.json"), "utf-8"));
      await draw({ ...unit, provider: "openai-codex", referenceIds: ["ferry", "salt"] });
      const { series, channel } = unit;
      for (const bytes of [nearest, highest]) expect(JSON.stringify(sent.at(-1)!.body)).toContain(bytes.toString("base64"));
      expect(validateImageProvenance(made())).toEqual([]);
      expect(made().references).toEqual([
        { path: "references/ferry.png", sha256: sha(nearest), reference: { id: "ferry", use: "reference-only", at: { level: near, channel, series }, byId: true } },
        { path: "references/salt.png", sha256: sha(highest), reference: { id: "salt", use: "free", at: { level: far, channel }, byId: true } },
      ]);
      expect(existsSync(join(root, own, "references"))).toBe(false);
      // Asked again as its record says, the same guide it; and a near one of its own is then the nearest.
      expect(made().again).toEqual(expect.objectContaining({ referenceIds: ["ferry", "salt"] }));
      expect(made().again).not.toHaveProperty("referenceImagePaths");
      const mine = keep(own, "ferry", "mine");
      const { again } = made();
      await draw({ ...unit, prompt: undefined, ...again });
      expect(made().references[0]).toMatchObject({ sha256: sha(mine), reference: { at: { level: near === "series" ? "episode" : "shot" } } });
    });

    it.each(cases)("%s: none by an unknown id, by a record that cannot be read though one farther can, or by a path that leaves the unit", async (_name, unit, own, middle, top) => {
      keep(top, "ferry", "far");
      mkdirSync(join(root, middle, "references"), { recursive: true });
      writeFileSync(join(root, middle, referenceRecordPath("ferry")), "{");
      for (const [params, why] of [
        [{ referenceIds: ["nobody"] }, /no reference picture nobody seen from/], [{ referenceIds: ["ferry"] }, /record of the reference ferry, of the (series|scene), cannot be read/],
        [{ referenceIds: ["../../../references/ferry"] }, /no reference picture/], [{ referenceImagePaths: ["../../references/ferry.png"] }, /outside|escapes/],
      ] as const) await expect(draw({ ...unit, provider: "openai-codex", ...params })).rejects.toThrow(why);
      expect(existsSync(join(root, own, "assets/images/s1.png"))).toBe(false);
    });
  });

  it("a picture to be scaled is asked of nobody where FFmpeg does not run, and one that is not is drawn", async () => {
    const broken = join(root, "broken-ffmpeg");
    writeFileSync(broken, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    for (const program of [join(root, "no-ffmpeg"), broken]) {
      vi.stubEnv("FFMPEG_PATH", program);
      for (const provider of ["fal", "openai-codex"]) {
        await expect(draw({ provider, outputWidth: 64, outputHeight: 96 })).rejects.toThrow(`a picture is scaled to its output size with FFmpeg, and it was not found, or does not run (${program}): install it, or name it in FFMPEG_PATH. Nothing was reserved or spent`);
      }
    }
    expect([sent, journal()]).toEqual([[], []]);
    await draw();
    expect(sent).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("a picture scaled to a size is described with the one it was made from", async () => {
    await draw({ provider: "openai-codex", outputWidth: 64, outputHeight: 96 });
    const made = record();
    expect(made.size).toEqual({ width: 64, height: 96 });
    expect(made.source).toEqual({ path: "assets/images/source/s1.png", sha256: sha(PNG) });
    expect(made.output.sha256).toBe(sha(readFileSync(join(dir, "assets", "images", "s1.png"))));
  });

  it("asked again with a corrected prompt, the record is the new picture's; by another provider, the picture left behind is named", async () => {
    await draw();
    await draw({ prompt: "a lighthouse at dawn" });
    expect(record().prompt).toBe("a lighthouse at dawn");
    const out = await draw({ provider: "openai-codex" });
    expect(record().output.path).toBe("assets/images/s1.png");
    expect(out.content[0]!.text).toMatch(/also in assets\/images: s1\.jpg/);
  });

  it("asked again as its record says, the same request is made, whoever draws and whatever is known of the model", async () => {
    mkdirSync(join(dir, "assets", "images"), { recursive: true });
    writeFileSync(join(dir, "assets", "images", "hero.png"), PNG);
    for (const [first, seeded] of [
      [{}, true], [{ aspectRatio: "3:4", seed: 9, outputWidth: 64, outputHeight: 96 }, true], [{ model: "fal-ai/nano-banana-pro", aspectRatio: "9:16" }, true],
      [{ model: "fal-ai/nano-banana" }, false], [{ model: "someone/elses-model" }, false], [{ provider: "openai-codex", referenceImagePaths: ["assets/images/hero.png"] }, false],
    ] as [Record<string, unknown>, boolean][]) {
      sent = [];
      await draw(first);
      const { again, seed } = record();
      const what = JSON.stringify(first);
      expect(again.seed, what).toBe(seeded ? seed : undefined);
      await draw({ prompt: undefined, ...again });
      const strip = (b: Record<string, any>) => ({ ...b, prompt_cache_key: undefined });
      expect(strip(sent[1]!.body), what).toEqual({ ...strip(sent[0]!.body), ...(seeded ? { seed } : {}) });
      expect(sent[1]!.url).toBe(sent[0]!.url);
      expect(record().size, what).toEqual(first.outputWidth ? { width: 64, height: 96 } : { width: 1, height: 1 });
    }
  });

  it("a record that cannot be written: the picture is said made, paid and without one, and the older record does not stay to describe it", async () => {
    await draw({ prompt: "the first" });
    noRename = true;
    const out = await draw({ prompt: "the second" });
    expect(out.isError).toBeFalsy();
    expect(out.content[0]!.text).toMatch(/s1\.jpg .*has no record.*EROFS.*was made and is on the ledger/s);
    expect(out.details).toMatchObject({ provenancePath: null, recordProblem: expect.stringMatching(/EROFS/) });
    expect(readdirSync(join(dir, "assets", "images"))).toEqual(["s1.jpg"]);
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-settled", "spend-reserved", "spend-settled"]);
  });

  it("a record whose path is taken by a folder says that it could not be cleared either", async () => {
    mkdirSync(join(dir, "assets", "images", "s1.provenance.json", "x"), { recursive: true });
    const out = await draw();
    expect(out.content[0]!.text).toMatch(/has no record/);
    expect(out.content[0]!.text).toMatch(/could not be removed/);
    expect(readdirSync(join(dir, "assets", "images")).sort()).toEqual(["s1.jpg", "s1.provenance.json"]);
  });

  it("pva_check_provenance holds each picture to its record, and lets one with none be", async () => {
    const check = () => tools.get("pva_check_provenance")!.execute("c", REF);
    await draw();
    writeFileSync(join(dir, "assets", "images", "old.png"), PNG);
    const fine = await check();
    expect(fine.isError).toBeFalsy();
    expect(fine.details).toMatchObject({ ok: true, files: 0, pictures: 1 });
    writeFileSync(join(dir, "assets", "images", "s1.jpg"), "retouched");
    const changed = await check();
    expect(changed.isError).toBe(true);
    expect(changed.content[0]!.text).toMatch(/changed since it was generated/);
  });
});

describe("stopping", () => {
  /** A fetch that waits until its signal aborts, for addresses that match; the rest as before. */
  const hang = (match: string, reached: () => void) => {
    const before = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (!url.startsWith(match)) return before(url, init);
      reached();
      return new Promise((_resolve, reject) => {
        if (!init?.signal) return; // Without the signal it would wait for ever, and the test would time out.
        init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }));
  };

  it("a call given up after it was sent stops waiting, keeps its price on the ledger, and says fal may have billed it", async () => {
    const stop = new AbortController();
    hang("https://fal.run/", () => queueMicrotask(() => stop.abort()));
    await expect(draw({}, stop.signal)).rejects.toThrow(/cancelled: stopped waiting for fal.*may have made the picture and billed it.*stays on the ledger/s);
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(journal()[1]!.data).toMatchObject({ basis: "estimate", cost: { micros: 25_000 } });
    expect(existsSync(join(dir, "assets"))).toBe(false);
  });

  it("pictures cancelled in flight cannot be used to draw past the budget", async () => {
    const N = 3;
    writeFileSync(join(root, REF.channel, "settings.yaml"), `budget:\n  currency: USD\n  limitMicros: ${N * 25_000}\n`);
    const drawing = globalThis.fetch;
    for (let i = 0; i < N; i++) {
      const stop = new AbortController();
      hang("https://fal.run/", () => queueMicrotask(() => stop.abort()));
      await expect(draw({ sceneId: `s${i}` }, stop.signal)).rejects.toThrow(/cancelled/);
      vi.stubGlobal("fetch", drawing);
    }
    expect(await readBudget(dir)).toMatchObject({ spentMicros: N * 25_000, open: [] });
    await expect(draw({ sceneId: "more" })).rejects.toThrow(/budget/);
    expect(sent).toEqual([]);
  });

  it.each([[503, "spend-settled", /may have made the picture and billed it/], [429, "spend-settled", /may have made the picture and billed it/], [422, "spend-released", /fal\.ai error: 422/]])(
    "given up while the body of a %i is read, it ends %s", async (status, ending, says) => {
      const stop = new AbortController();
      const body = () => new ReadableStream({ pull(c) { stop.abort(); c.error(new DOMException("aborted", "AbortError")); } });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body(), { status })));
      await expect(draw({}, stop.signal)).rejects.toThrow(says);
      expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", ending]);
    });

  it("one given up while the finished picture comes down keeps its price too", async () => {
    const stop = new AbortController();
    hang("https://cdn.example/", () => queueMicrotask(() => stop.abort()));
    await expect(draw({}, stop.signal)).rejects.toThrow(/its estimated price stays on the ledger/);
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
  });

  it("one cancelled before it began sends nothing", async () => {
    await expect(draw({}, AbortSignal.abort())).rejects.toThrow(/cancelled before anything was sent/);
    expect(sent).toEqual([]);
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-released"]);
  });

  it.each([["a preset voice", {}], ["a clone", { voice: "clone:01234567-89ab-cdef-0123-456789abcdef" }]])("local speech with %s stops waiting for the worker, and writes nothing", async (_what, voice) => {
    const stop = new AbortController();
    hang("http://127.0.0.1", () => queueMicrotask(() => stop.abort()));
    process.env.AVG_TTS_WORKER_URL = "http://127.0.0.1:1";
    try {
      const out = await tools.get("pva_synthesize_speech")!.execute("c", { ...REF, sceneId: "s1", text: "Once upon a time", ...voice }, stop.signal);
      expect(out.isError).toBe(true);
      expect(out.content[0]!.text).toMatch(/cancelled: stopped waiting for the voice worker and wrote nothing/);
      expect(existsSync(join(dir, "artifacts"))).toBe(false);
      expect(journal()).toEqual([]);
    } finally { delete process.env.AVG_TTS_WORKER_URL; }
  });
});

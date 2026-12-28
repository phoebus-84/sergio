// A tool's work read from a profile: what it takes, what it costs, what it
// sends and what it keeps, with every service and fal itself made up.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FalClientImpl } from "../src/client.js";
import { SoundProfileContract, VideoProfileContract } from "../src/contracts/v1.js";
import { NoopSleeper } from "../src/sleeper.js";
import { describePrice } from "../src/pricing.js";
import { defineProfile, minimaxH3MaxLipSync, tripoH31ImageTo3d, wan22TurboImageToVideo } from "../src/profiles.js";
import type { CostBreakdown, GenerationInput, OutputAsset, PriceRule } from "../src/types.js";
import { extensionOf, falWork, type WorkCall } from "../src/work.js";

const CAPABILITIES = { supportedAspectRatios: [], supportsSeed: true, supportsReferenceImages: true, maxReferenceImages: 1, supportsNegativePrompt: false, defaultImageSize: "auto" };
const priced = (rule: PriceRule) => ({ rule, currency: "USD", source: { readOn: "2026-12-24", from: "made up" } });

/** A made-up clip, from words, or from the picture it opens on and others it is drawn after. */
const clip = defineProfile({
  profileId: "acme/clip@v1", endpointId: "acme/clip", operation: "image-to-video", contractVersion: "v1",
  parameterSchema: [
    { name: "prompt", type: "string", required: true, description: "What happens." },
    { name: "image_url", type: "string", required: false, description: "The opening." },
    { name: "reference_image_urls", type: "array", required: false, max: 2, description: "Others." },
    { name: "duration", type: "integer", required: false, defaultValue: 5, min: 3, max: 10, description: "Seconds." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The seed." },
  ],
  inputs: { prompt: { kind: "text" }, image_url: { kind: "image", role: "first-frame" }, reference_image_urls: { kind: "image", role: "reference" } },
  outputs: [{ kind: "video", seconds: { parameter: "duration" } }], capabilities: CAPABILITIES,
  pricing: priced({ per: "second", amount: 0.06, seconds: { parameter: "duration" }, beyond: { parameter: "reference_image_urls", free: 1, add: 0.01 } }),
});

let dir: string;
const making = new Set<string>();
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "fal-work-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A call whose services are in memory, and what each was asked. */
const BYTES: Record<string, Buffer> = {
  "out.webm": Buffer.from("\x1a\x45\xdf\xa3 a clip", "latin1"), "out.mp4": Buffer.from("\0\0\0\x18ftypisom a clip", "latin1"), m: Buffer.from("Kaydara FBX Binary  "), p: Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"),
};
function called(outputs: OutputAsset[], { lost, gives, cost = null }: { lost?: string; gives?: Buffer; cost?: CostBreakdown | null } = {}) {
  const seen = { uploads: [] as string[], asked: [] as GenerationInput[], put: {} as Record<string, string>, paid: [] as unknown[], spend: [] as string[], outcome: [] as unknown[], own: [] as string[] };
  const call: WorkCall = {
    signal: undefined, onUpdate: undefined, unit: { label: "a/b/c" },
    services: {
      keys: { get: async () => "a-key" },
      models: { own: (when, model) => { seen.own.push(`${when}: ${model}`); return { model }; } },
      paths: { inside: async (relative) => join(dir, relative), read: async (relative) => Buffer.from(`bytes of ${relative}`) },
      files: {
        alone: async (path, work) => {
          if (making.has(path)) throw new Error(`${path} is being made by another call`);
          making.add(path);
          try { return await work(); } finally { making.delete(path); }
        },
        put: async (files) => { for (const { path, content } of files) seen.put[path] = Buffer.from(content).toString(); },
      },
      money: {
        paid: async (request, perform) => {
          seen.paid.push(request);
          const { value, ...outcome } = await perform({ reserveId: "r1", sending: () => { seen.spend.push("sending"); }, refused: () => { seen.spend.push("refused"); } });
          seen.outcome.push(outcome);
          return value;
        },
        fetch: async (address) => { if (address === lost) throw new Error("HTTP 404"); return gives ?? BYTES[address.split("/").at(-1)!]!; },
      },
    },
  };
  const client = () => ({
    uploadFile: async ({ fileName, contentType }: { fileName: string; contentType: string }) => { seen.uploads.push(`${fileName} ${contentType}`); return `https://up.example/${seen.uploads.length}`; },
    submitAndWait: async (input: GenerationInput) => {
      seen.asked.push(input);
      return { idempotencyKey: input.idempotencyKey, status: "completed" as const, outputs, providerRequestId: "q1", profileId: "the-one-that-ran@v1", schemaFingerprint: "f", cost, startedAt: new Date(0), completedAt: new Date(0) };
    },
  });
  return { call, seen, client };
}
const file = (url: string, more: Partial<OutputAsset> = {}): OutputAsset => ({ url, contentType: "application/octet-stream", contentLength: null, sha256: null, ...more });
const at = { capability: "video.generate", folder: "assets/video/x" };

describe("a tool's work, from the profile", () => {
  it("takes what the endpoint takes: a file by its path, a setting with its limits, and a name", () => {
    const { parameters } = falWork(clip, at);
    expect(parameters.required).toEqual(["name", "prompt"]);
    expect(Object.keys(parameters.properties)).toEqual(["name", "prompt", "imagePath", "referenceImagePaths", "duration", "seed"]);
    expect(parameters.properties["duration"]).toMatchObject({ type: "integer", minimum: 3, maximum: 10, default: 5 });
    expect(parameters.properties["referenceImagePaths"]).toMatchObject({ type: "array", items: { type: "string" } });
  });

  it("costs what the rule says of the call, and refuses what the endpoint has not", () => {
    const { price } = falWork(clip, at);
    expect(price({}).estimate).toEqual({ amount: 0.3, currency: "USD" });
    expect(price({ duration: 10, referenceImagePaths: ["a.png", "b.png"] })).toEqual({ capability: "video.generate", provider: "fal", model: "acme/clip@v1", estimate: { amount: 0.61, currency: "USD" } });
    expect(price({ channel: "a", episode: "b" }).estimate.amount).toBe(0.3);
    expect(() => price({ name: "../x" })).toThrow("name must contain only");
    expect(() => price({ imagePath: "a.txt" })).toThrow("a.txt is not one of .png");
  });

  it("sends the files it is given, and keeps what came back beside its record", async () => {
    const { call, seen, client } = called([file("https://cdn.example/out.webm")]);
    const answer = await falWork(clip, { ...at, client }).make("from a picture", { name: "s1", prompt: "a lantern", imagePath: "a/s1.jpg", referenceImagePaths: ["r.png"], seed: 7 }, call);
    expect(seen.uploads).toEqual(["input.jpg image/jpeg", "input.png image/png"]);
    expect(seen.asked[0]!.parameters).toEqual({ prompt: "a lantern", seed: 7, image_url: "https://up.example/1", reference_image_urls: ["https://up.example/2"] });
    expect(seen.paid).toEqual([{ capability: "video.generate", provider: "fal", model: "acme/clip@v1", estimate: { amount: 0.3, currency: "USD" }, purpose: "video s1", binding: { model: "fal:acme/clip@v1" } }]);
    expect(Object.keys(seen.put)).toEqual(["assets/video/x/s1.webm", "assets/video/x/s1.provenance.json"]);
    expect(JSON.parse(seen.put["assets/video/x/s1.provenance.json"]!)).toMatchObject({
      endpointId: "acme/clip", binding: { model: "fal:acme/clip@v1" }, reserveId: "r1", prompt: "a lantern", parameters: { seed: 7 }, references: [{ parameter: "image_url", path: "a/s1.jpg", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }, { path: "r.png" }], outputSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(answer.content[0]!.text).toContain("✅ assets/video/x/s1.webm");
  });

  it("picks a seed when none is said, and records it", async () => {
    const { call, seen, client } = called([file("https://cdn.example/out.mp4")]);
    await falWork(clip, { ...at, client }).make("from words", { name: "s1", prompt: "x" }, call);
    expect(seen.asked[0]!.parameters["seed"]).toEqual(expect.any(Number));
    expect(JSON.parse(seen.put["assets/video/x/s1.provenance.json"]!).parameters.seed).toBe(seen.asked[0]!.parameters["seed"]);
  });

  it("refuses a value the endpoint does not take, and a name that is taken, before anything is sent or reserved", async () => {
    const { call, seen, client } = called([]);
    const { make } = falWork(clip, { ...at, client });
    await expect(make("w", { name: "s1", prompt: "x", duration: 99, imagePath: "a.png" }, call)).rejects.toThrow("Parameter validation failed");
    await expect(make("w", { name: "s1" }, call)).rejects.toThrow("Parameter validation failed");
    await expect(make("w", { name: "s1", prompt: "x", size: "2K" }, call)).rejects.toThrow("there is no parameter size");
    const taken = join(dir, "assets/video/x/S1.mp4");
    mkdirSync(dirname(taken), { recursive: true });
    writeFileSync(taken, "");
    await expect(make("w", { name: "s1", prompt: "x" }, call)).rejects.toThrow("already exists: pick another name");
    expect([seen.uploads, seen.asked, seen.paid]).toEqual([[], [], []]);
  });

  describe("asked of fal's queue", () => {
    afterEach(() => vi.unstubAllGlobals());
    const queue = "https://queue.fal.run/acme/clip";
    /** fal, which answers `status` at one place, and the clip's own client: the endpoint is not in the registry, so its contract is found by no name. */
    const fal = (where: "sent" | "status" | "result", status: number) => vi.fn(async (input: string | URL) => {
      const at = String(input).endsWith("/status") ? "status" : String(input).includes("/requests/") ? "result" : "sent";
      if (at === where) return Response.json({ detail: "no" }, { status });
      return Response.json(at === "sent" ? { request_id: "q7", status_url: `${queue}/requests/q7/status`, response_url: `${queue}/requests/q7` } : { status: "COMPLETED" });
    });
    const client = () => new FalClientImpl({ config: { falKey: "k", baseUrl: "https://fal.run", defaultTimeoutMs: 1000, maxRetries: 0 }, contracts: [new VideoProfileContract(clip)], sleeper: new NoopSleeper() });

    it.each([401, 404, 422].flatMap((status) => (["status", "result"] as const).map((where) => [status, where] as const)))("and taken, then %i at its %s: the money stays counted, and the request is named", async (status, where) => {
      const { call, seen } = called([]);
      vi.stubGlobal("fetch", fal(where, status));
      await expect(falWork(clip, { ...at, client }).make("w", { name: "s1", prompt: "x" }, call)).rejects.toThrow(/fal has the job.*request q7/);
      expect(seen.spend).toEqual(["sending"]);
    });

    it.each([[422, ["sending", "refused"]], [401, ["sending", "refused"]], [429, ["sending"]], [500, ["sending"]]])("and answered %i as it is sent: %j", async (status, said) => {
      const { call, seen } = called([]);
      vi.stubGlobal("fetch", fal("sent", status));
      await expect(falWork(clip, { ...at, client }).make("w", { name: "s1", prompt: "x" }, call)).rejects.toThrow();
      expect(seen.spend).toEqual(said);
    });
  });

  it("puts nothing where a clip goes when what came is none: an empty file, a page, another kind; the money stays counted and the request is named", async () => {
    for (const gives of [Buffer.alloc(0), Buffer.from("<!DOCTYPE html><html>Not found</html>"), Buffer.from("{\"detail\":\"expired\"}"), Buffer.from("\x89PNG\r\n\x1a\n", "latin1")]) {
      const { call, seen, client } = called([file("https://cdn.example/out.mp4", { contentType: "video/mp4", fileName: "out.mp4" })], { gives });
      await expect(falWork(clip, { ...at, client }).make("w", { name: "s1", prompt: "x" }, call)).rejects.toThrow(/no video.*request q1/);
      expect([seen.put, seen.spend, seen.outcome]).toEqual([{}, ["sending"], [{ cost: null, providerRequestId: "q1" }]]);
    }
  });

  it("is made once for one name: a second call at once is refused, and fal is asked once", async () => {
    const { call, seen, client } = called([file("https://cdn.example/out.mp4")]);
    const { make } = falWork(clip, { ...at, client });
    const both = await Promise.allSettled([make("w", { name: "s1", prompt: "x" }, call), make("w", { name: "S1", prompt: "y" }, call)]);
    expect(both.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect([seen.asked.length, seen.paid.length]).toEqual([1, 1]);
  });

  it("hands on what fal says it charged, in fal's own currency, and records the model that ran", async () => {
    const cost = { amount: 0.42, currency: "EUR", breakdown: {} };
    const { call, seen, client } = called([file("https://cdn.example/out.mp4")], { cost });
    const answer = await falWork(clip, { ...at, client }).make("w", { name: "s1", prompt: "x" }, call);
    expect(seen.outcome).toEqual([{ cost, providerRequestId: "q1" }]);
    expect(JSON.parse(seen.put["assets/video/x/s1.provenance.json"]!)).toMatchObject({ cost, profileId: "the-one-that-ran@v1", schemaFingerprint: "f" });
    expect(answer.details).toMatchObject({ profileId: "the-one-that-ran@v1" });
    expect(answer.content[0]!.text).toContain("0.42 EUR");
  });

  it("reserves in the currency of the profile", () => {
    const euro = defineProfile({ ...clip, parameterSchema: [...clip.parameterSchema], deprecation: undefined, pricing: { ...priced({ per: "request", amount: 2 }), currency: "EUR" } } as unknown as Parameters<typeof defineProfile>[0]);
    expect(falWork(euro, at).price({}).estimate).toEqual({ amount: 2, currency: "EUR" });
  });

  it("records what was sent: a default nobody asked for too, and a file by what it was", async () => {
    const { call, seen, client } = called([file("https://cdn.example/out.mp4")]);
    await falWork(clip, { ...at, client }).make("w", { name: "s1", prompt: "x", imagePath: "a.png", seed: 7 }, call);
    expect(JSON.parse(seen.put["assets/video/x/s1.provenance.json"]!).parameters).toEqual({ prompt: "x", duration: 5, seed: 7 });
  });

  it("has a key of its own for each name, and the same one for the same call", async () => {
    const { call, seen, client } = called([file("https://cdn.example/out.mp4")]);
    for (const [name, prompt] of [["s1", "x"], ["s2", "x"], ["s1", "x"], ["s1", "y"]]) await falWork(clip, { ...at, client }).make("w", { name, prompt, seed: 7 }, call);
    const [one, other, again, changed] = seen.asked.map(({ idempotencyKey }) => idempotencyKey);
    expect(again).toBe(one);
    expect(new Set([one, other, changed]).size).toBe(3);
  });

  it("keeps a 3D model with its preview, by the names fal gave them; and without the preview when it does not come", async () => {
    const outputs = [file("https://cdn.example/m", { role: "model", fileName: "m.fbx" }), file("https://cdn.example/p", { role: "preview", contentType: "image/webp" })];
    const work = { capability: "model.generate", folder: "assets/models" };
    const whole = called(outputs);
    await falWork(tripoH31ImageTo3d, { ...work, client: whole.client }).make("w", { name: "m1", imagePath: "a.png" }, whole.call);
    expect(Object.keys(whole.seen.put)).toEqual(["assets/models/m1.fbx", "assets/models/m1.preview.webp", "assets/models/m1.provenance.json"]);
    const alone = called(outputs, { lost: "https://cdn.example/p" });
    const answer = await falWork(tripoH31ImageTo3d, { ...work, client: alone.client }).make("w", { name: "m1", imagePath: "a.png" }, alone.call);
    expect(Object.keys(alone.seen.put)).toEqual(["assets/models/m1.fbx", "assets/models/m1.provenance.json"]);
    expect(answer.content[0]!.text).toContain("⚠️ preview did not come: HTTP 404");
  });

  it("is not made for a price nobody knows from the call", () => {
    expect(() => falWork(minimaxH3MaxLipSync, at)).toThrow("its tool has to be written");
  });
});

describe("what came back", () => {
  it.each([
    ["video", "\0\0\0\x18ftypisom", ".mp4"], ["video", "\0\0\0\x14ftypqt  ", ".mov"], ["video", "\x1a\x45\xdf\xa3", ".webm"], ["video", "<html>", null], ["video", "", null],
    ["audio", "RIFF\0\0\0\0WAVEfmt ", ".wav"], ["audio", "ID3\x04", ".mp3"], ["audio", "\xff\xfb\x90", ".mp3"], ["audio", "\xff\xf1\x50", ".aac"], ["audio", "fLaC", ".flac"], ["audio", "OggS", ".ogg"], ["audio", "\0\0\0\x18ftypM4A ", ".m4a"], ["audio", "RIFF\0\0\0\0WEBP", null],
    ["image", "\x89PNG\r\n\x1a\n", ".png"], ["image", "\xff\xd8\xff", ".jpg"], ["image", "RIFF\0\0\0\0WEBP", ".webp"], ["image", "GIF8", null],
    ["model3d", "glTF\x02", ".glb"], ["model3d", "Kaydara FBX Binary", ".fbx"], ["model3d", "{\"detail\"", null],
  ] as const)("asked for a %s, %j is %s", (kind, head, extension) => {
    expect(extensionOf(Buffer.from(head, "latin1"), kind)).toBe(extension);
  });
});

describe("a price in words", () => {
  it("is the rule's own amounts", () => {
    expect(describePrice(wan22TurboImageToVideo)).toBe("$0.05 at resolution 480p, $0.075 at resolution 580p, $0.1 at resolution 720p, a call");
    expect(describePrice(clip)).toBe("$0.06 a second; +$0.01 for each of reference_image_urls past 1");
    const other = (rule: PriceRule) => describePrice({ ...clip, pricing: priced(rule) });
    expect(other({ per: "request", amount: 0.2, times: "count" })).toBe("$0.2 each");
    expect(other({ per: "megapixel", amount: 0.025, size: { parameter: "s", pixels: { a: [1, 1] } } })).toBe("$0.025 a megapixel");
    expect(other({ per: "token", reserve: 0.5 })).toBe("up to $0.5 held, and what it used charged");
    expect(describePrice({ ...clip, pricing: { ...priced({ per: "request", amount: 1 }), unverified: "Nobody read it" } })).toBe("$1 a call. Nobody read it");
  });
});

describe("a sound's answer", () => {
  const sound = defineProfile({
    profileId: "acme/song@v1", endpointId: "acme/song", operation: "text-to-audio", contractVersion: "v1",
    parameterSchema: [{ name: "prompt", type: "string", required: true, description: "What it is." }], inputs: { prompt: { kind: "text" } },
    outputs: [{ kind: "audio", role: "music" }], capabilities: CAPABILITIES, pricing: priced({ per: "request", amount: 0.02 }),
  });
  const parse = (result: Record<string, unknown>) => new SoundProfileContract(sound).parseResponse(
    { idempotencyKey: "k", binding: { endpointId: "acme/song", contractVersion: "v1", baseUrl: "" }, parameters: { prompt: "x" }, timeoutMs: 1 }, { request_id: "q", status: "COMPLETED", result },
  );

  // "audio_file (File, required)": https://fal.ai/models/fal-ai/stable-audio/llms.txt
  // "audio (File, required)": https://fal.ai/models/fal-ai/minimax-music/llms.txt and
  // https://fal.ai/models/fal-ai/elevenlabs/tts/turbo-v2.5/llms.txt (all read 2026-12-27).
  // The first one's example says "image/png" of its sound: the type is not to be trusted.
  it("is its file, under either of the names fal gives it", () => {
    for (const name of ["audio", "audio_file"]) expect(parse({ [name]: { url: "https://cdn.example/a", file_name: "a.mp3" } }).outputs).toEqual([expect.objectContaining({ url: "https://cdn.example/a", fileName: "a.mp3" })]);
  });

  it("is refused without one", () => {
    expect(() => parse({ images: [] })).toThrow();
  });
});

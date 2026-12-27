// ---------------------------------------------------------------------------
// What a call would cost, asked first (ADR-0086)
// ---------------------------------------------------------------------------
// One source of the price: for every tool pva_estimate_cost prices, the tool
// itself is run against a provider that refuses, and what its ledger reserved
// is compared with what the estimate said. The estimate writes no ledger line
// and reaches no provider.
// ---------------------------------------------------------------------------

import { promptPathOf } from "@studio/contracts/src/generation-assets.mjs";
import { assetsAsked } from "../mcp/made-assets.mjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { validateCostEstimate } from "@studio/contracts/src/cost-estimate.mjs";
import createExtension from "../extensions/index.js";
import { fluxFillV1 } from "@av/fal-media";
import { costOf, FREE_TOOLS, PRICED_TOOLS, UNKNOWN_COST_TOOLS } from "../src/cost-tools.js";
import { falCall } from "../src/spend.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { BIPED, rigGlb } from "./fixtures/rig-glb.js";
import { walkerGlb } from "./fixtures/walker.js";

const REF = { channel: "sample", series: "stories", episode: "one" };
const KEYS = ["AVG_LIBRARY_ROOT", "FAL_KEY", "ELEVENLABS_API_KEY", "AVG_MACHINES", "BLENDER_BIN"];

interface Tool { name: string; execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: Record<string, any> }> }

let media: string;
let root: string;
let dir: string;
let tools: Map<string, Tool>;
const fetched = vi.fn();
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  media = mkdtempSync(join(tmpdir(), "pva-cost-media-"));
  const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", ...args]);
  ffmpeg("sine=frequency=220:duration=7.3", "-ar", "8000", "-ac", "1", join(media, "line.wav"));
  ffmpeg("color=c=gray:s=640x640", "-frames:v", "1", join(media, "face.png"));
  // A motion is paid for only where a Blender can put it on a two-legged rig: here, one that says its version.
  writeFileSync(join(media, "blender"), "#!/bin/sh\necho 'Blender 4.5.1'\n", { mode: 0o755 });
});
afterAll(() => rmSync(media, { recursive: true, force: true }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-cost-"));
  dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  for (const name of KEYS) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  process.env.FAL_KEY = "a-key-for-tests";
  process.env.ELEVENLABS_API_KEY = "a-key-for-tests";
  process.env.BLENDER_BIN = join(media, "blender");
  mkdirSync(join(dir, "journal"), { recursive: true });
  mkdirSync(join(dir, "assets", "models"), { recursive: true });
  const face = readFileSync(join(media, "face.png"));
  writeFileSync(join(dir, "assets", "face.png"), face);
  writeFileSync(join(dir, "assets", "line.wav"), readFileSync(join(media, "line.wav")));
  writeFileSync(join(dir, "assets", "models", "body.glb"), rigGlb(BIPED));
  writeFileSync(join(dir, "assets", "models", "walker.glb"), walkerGlb());
  writeFileSync(join(dir, "consent.json"), JSON.stringify({
    confirmed: true, source: "synthetic", statement: "A face made for this test, of nobody", license_or_terms: "test only",
    recorded_at: "2026-01-01T00:00:00Z", image_sha256: createHash("sha256").update(face).digest("hex"),
  }));
  fetched.mockReset();
  // Every provider refuses: a tool gets as far as its reservation, and no further.
  fetched.mockImplementation(async () => new Response(JSON.stringify({ detail: "refused by the test" }), { status: 422 }));
  vi.stubGlobal("fetch", fetched);
  tools = new Map();
  createExtension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (t: Tool) => tools.set(t.name, t) : () => undefined) }) as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of KEYS) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
  rmSync(root, { recursive: true, force: true });
});

const ctx = { modelRegistry: { getApiKeyForProvider: async () => undefined } };
const estimate = async (tool: string, params: Record<string, unknown> = {}) =>
  (await tools.get("pva_estimate_cost")!.execute("c", { tool, params }, undefined, undefined, ctx));
const events = () => existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")) : [];
const reserved = () => events().filter((e) => e.type === "spend-reserved").map((e) => e.data as { capability: string; provider: string; profile: string; priced?: boolean; estimate: { currency: string; micros: number } });

const PAID: [string, string, Record<string, unknown>][] = [
  ["a fal picture", "pva_generate_image", { sceneId: "s1", prompt: "p" }],
  ["a fal picture of another model and shape", "pva_generate_image", { sceneId: "s1", prompt: "p", model: "fal-ai/nano-banana-pro", aspectRatio: "9:16" }],
  ["a batch of pictures", "pva_generate_images", { images: [{ sceneId: "a", prompt: "p" }, { sceneId: "b", prompt: "p", model: "fal-ai/nano-banana-pro" }] }],
  ["an H3 clip", "pva_generate_minimax_h3_video", { shotId: "a", prompt: "p", firstFramePath: "assets/face.png", durationSeconds: 7 }],
  ["an H3 turbo clip", "pva_generate_minimax_h3_video", { shotId: "a", prompt: "p", firstFramePath: "assets/face.png", durationSeconds: 9, model: "h3-max-turbo", resolution: "1080P" }],
  ["a Wan clip", "pva_generate_wan_video", { name: "a", prompt: "p", imagePath: "assets/face.png" }],
  ["a small Wan clip", "pva_generate_wan_video", { name: "a", prompt: "p", imagePath: "assets/face.png", resolution: "580p" }],
  ["a person who speaks", "pva_generate_avatar_speech", { shotId: "a", imagePath: "assets/face.png", audioPath: "assets/line.wav", likenessConsentPath: "consent.json", resolution: "480P" }],
  ["cloud speech", "pva_synthesize_speech", { sceneId: "s1", text: "Once upon a time, there was a price.", provider: "elevenlabs", voiceId: "v" }],
  ["a 3D model", "pva_generate_model", { modelId: "m", imagePath: "assets/face.png", texture: "detailed", quad: true }],
  ["a rig", "pva_rig_model", { rigId: "r", modelPath: "assets/models/body.glb", engine: "meshy" }],
  ["a motion", "pva_generate_motion", { rigPath: "assets/models/walker.glb", name: "wave", prompt: "A person waves" }],
];

describe("the estimate is what the tool reserves", () => {
  it.each(PAID)("%s (%s)", async (_what, tool, params) => {
    const found = (await estimate(tool, { ...REF, ...params })).details;
    expect(found).toMatchObject({ tool, answer: "priced", basis: "estimate" });
    expect(validateCostEstimate(found)).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
    expect(events()).toEqual([]);

    await tools.get(tool)!.execute("c", { ...REF, ...params }, undefined, undefined, ctx).catch(() => undefined);
    const lines = reserved();
    expect(lines.length).toBeGreaterThan(0);
    // A batch reserves its pictures at the same time: their order on the ledger is not promised.
    const byProfile = (a: { profile: string }, b: { profile: string }) => (a.profile < b.profile ? -1 : a.profile > b.profile ? 1 : 0);
    expect(found.calls.map((c: any) => ({ capability: c.capability, provider: c.provider, profile: c.profile, estimate: c.amount })).sort(byProfile))
      .toEqual(lines.map(({ capability, provider, profile, estimate: e }) => ({ capability, provider, profile, estimate: e })).sort(byProfile));
    expect(found.amount).toEqual({ currency: "USD", micros: lines.reduce((n, l) => n + l.estimate.micros, 0) });
  });

  it("covers every tool it prices", () => {
    const free = ["pva_align_take", "pva_blender_render", "pva_make_face", "pva_rig_sheet", "pva_rig_shot", "pva_stage_shot", "pva_comfyui_run", "pva_compose_video"];
    expect([...new Set(PAID.map(([, tool]) => tool))].sort()).toEqual([...Object.keys(PRICED_TOOLS).filter((t) => !free.includes(t)), "pva_generate_wan_video"].sort());
  });

  it("fills in the tool's own defaults, and can be asked before the prompt is written", async () => {
    expect((await estimate("pva_generate_minimax_h3_video")).details.amount).toEqual({ currency: "USD", micros: 650_000 });
    expect((await estimate("pva_generate_image", REF)).details.amount).toEqual({ currency: "USD", micros: 25_000 });
    expect((await estimate("pva_generate_image", REF)).content[0]!.text).toMatch(/pva_generate_image: \$0\.025, an estimate .* nothing was reserved or spent/);
  });
});

describe("what is not certain about a price is said with it", () => {
  it("FLUX dev: the megapixels, rounded up, of a size nobody has verified; Nano Banana Pro: nothing to say", async () => {
    const square = await estimate("pva_generate_image", { ...REF, aspectRatio: "1:1" });
    expect(square.details).toMatchObject({ answer: "priced", amount: { micros: 50_000 }, calls: [{ note: expect.stringMatching(/1024×1024 is counted as 2 megapixels, rounded up/) }] });
    expect(square.content[0]!.text).toMatch(/2 megapixels, rounded up as fal bills them\. The pixels behind fal's names for a size are not on its pages/);
    const nano = await estimate("pva_generate_image", { ...REF, model: "fal-ai/nano-banana-pro" });
    expect(nano.details).toMatchObject({ amount: { micros: 150_000 } });
    expect(nano.details.calls[0]).not.toHaveProperty("note");
  });

  it("FLUX fill: a number nobody has read at fal", () => {
    expect(costOf([falCall("image.edit", fluxFillV1, {})])).toMatchObject({ answer: "priced", amount: { micros: 6_000 }, calls: [{ note: expect.stringMatching(/was not found at fal on 2026-12-22/) }] });
  });
});

describe("nothing, and not known", () => {
  it("nothing: what the subscription covers, local speech, a local tool, an integration that pays nothing", async () => {
    const covered = (await estimate("pva_generate_image", { ...REF, provider: "openai-codex" })).details;
    expect(covered).toMatchObject({ answer: "nothing", reason: expect.stringMatching(/subscription/), calls: [{ profile: "gpt-6.1-sol (subscription)", amount: { micros: 0 } }] });
    for (const [tool, params] of [["pva_synthesize_speech", { ...REF, text: "hello" }], ["pva_synthesize_sound", REF], ["pva_render_graphics", REF], ["pva_blender_render", REF]] as const) {
      expect((await estimate(tool, params)).details, tool).toMatchObject({ answer: "nothing", reason: expect.stringMatching(/this machine/) });
    }
  });

  it("not known: a model with no price, a price only fal can say, a take not measured", async () => {
    expect((await estimate("pva_generate_image", { ...REF, model: "someone/elses-model" })).details).toMatchObject({ answer: "not-known", reason: expect.stringMatching(/no price for someone\/elses-model \(the studio has no profile of this model/) });
    expect((await estimate("pva_generate_flux3_max_video", REF)).details).toMatchObject({ answer: "not-known", reason: expect.stringMatching(/a call to fal/) });
    expect((await estimate("pva_align_take", { ...REF, provider: "elevenlabs" })).details.answer).toBe("not-known");
    expect((await estimate("pva_generate_avatar_speech", { ...REF, audioPath: "assets/none.wav" })).details.reason).toMatch(/there is no assets\/none\.wav yet/);
  });

  it("refused on a machine the studio does not know, in the tool's own sentence", async () => {
    for (const [tool, more] of [["pva_blender_render", {}], ["pva_rig_sheet", { rigPath: "assets/models/body.glb" }], ["pva_comfyui_run", { workflow: "w" }]] as const) {
      expect((await estimate(tool, { ...REF, ...more, machine: "../../x" })).details, tool).toMatchObject({ answer: "would-be-refused", reason: 'there is no machine "../../x" in the library\'s machines file' });
    }
    // A render may name a host the machines file does not hold: it is not said to be unknown.
    expect((await estimate("pva_compose_video", { ...REF, host: "desk-in-render-hosts" })).details).toMatchObject({ answer: "nothing" });
  });

  it("stopped while it measures a sound, not answered", async () => {
    const slow = join(root, "ffprobe");
    const started = join(root, "ffprobe-started");
    writeFileSync(slow, `#!/bin/sh\n: > "${started}"\nexec sleep 25\n`, { mode: 0o755 });
    vi.stubEnv("FFPROBE_PATH", slow);
    // Stopped once it is known to be measuring, by the ffprobe it was given, and not before.
    const stop = new AbortController();
    const watch = setInterval(() => { if (existsSync(started)) stop.abort(); }, 10);
    const asked = { tool: "pva_generate_avatar_speech", params: { ...REF, shotId: "a", imagePath: "assets/face.png", audioPath: "assets/line.wav", likenessConsentPath: "consent.json" } };
    await expect(tools.get("pva_estimate_cost")!.execute("call", asked, stop.signal)).rejects.toMatchObject({ name: "AbortError" }).finally(() => clearInterval(watch));
    expect(existsSync(started)).toBe(true);
    vi.unstubAllEnvs();
  }, 20_000);

  it("not known on a rented machine, nothing on the operator's own, whoever names it", async () => {
    mkdirSync(join(root, ".render"), { recursive: true });
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({ machines: {
      desk: { ssh: "desk", roles: { blender: { bin: "blender" }, comfyui: {} } },
      cloud: { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 40, maxPerHour: 1 }, roles: { blender: { bin: "blender" }, "heavy-gpu": {}, comfyui: {} } },
    } }));
    expect((await estimate("pva_blender_render", { ...REF, machine: "cloud" })).details).toMatchObject({ answer: "not-known", reason: expect.stringMatching(/cloud, a rented machine paid by the hour/) });
    expect((await estimate("pva_blender_render", { ...REF, machine: "desk" })).details).toMatchObject({ answer: "nothing" });
    expect((await estimate("pva_synthesize_speech", { ...REF, provider: "qwen" })).details).toMatchObject({ answer: "nothing" });
    expect((await estimate("pva_synthesize_speech", { ...REF, provider: "qwen", machine: "desk" })).details).toMatchObject({ answer: "would-be-refused", reason: expect.stringMatching(/desk is a fixed workstation/) });
    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: { speech: "cloud" } }));
    expect((await estimate("pva_synthesize_speech", { ...REF, provider: "qwen" })).details).toMatchObject({ answer: "not-known" });
  });

  it("an unknown tool, or an input the tool has not, is a question it cannot answer", async () => {
    await expect(estimate("pva_nothing_of_the_kind")).rejects.toThrow(/there is no tool/);
    await expect(estimate("pva_generate_wan_video", { ...REF, resolutions: "480p" })).rejects.toThrow(/has no input resolutions/);
  });

  it("a value the tool's schema does not take would be refused", async () => {
    expect((await estimate("pva_generate_minimax_h3_video", { ...REF, durationSeconds: 60 })).details)
      .toEqual({ tool: "pva_generate_minimax_h3_video", answer: "would-be-refused", reason: expect.stringMatching(/durationSeconds must be <= 15/), calls: [] });
  });

  const IMAGE = { ...REF, sceneId: "s1", prompt: "p" };
  const RIG = { ...REF, rigId: "r", modelPath: "assets/models/body.glb" };
  const LINE = { ...REF, sceneId: "s1", text: "hello" };
  it.each([
    ["pva_generate_image", { ...IMAGE, outputWidth: 640 }],
    ["pva_generate_image", { ...IMAGE, sceneId: "../s1" }],
    ["pva_generate_image", { ...IMAGE, provider: "openai-codex", seed: 1 }],
    ["pva_generate_image", { ...IMAGE, provider: "openai-codex", aspectRatio: "1:1" }],
    ["pva_generate_image", { ...IMAGE, model: "minimax/h3/image-to-video" }],
    ["pva_generate_image", { channel: REF.channel, source: "desk", sceneId: "s1", prompt: "p" }],
    ["pva_generate_image", { channel: REF.channel, sceneId: "s1", prompt: "p" }],
    ["pva_generate_images", { ...REF, images: [{ sceneId: "a", prompt: "p" }, { sceneId: "A", prompt: "p" }] }],
    ["pva_generate_minimax_h3_video", { ...REF, shotId: "a", prompt: "p", firstFramePath: "assets/face.png", durationSeconds: 5, resolution: "1080P" }],
    ["pva_generate_minimax_h3_video", { ...REF, shotId: "a b", prompt: "p", firstFramePath: "assets/face.png", durationSeconds: 5 }],
    ["pva_generate_wan_video", { ...REF, name: "a", prompt: "p", imagePath: "assets/face.png", loop: true, endImagePath: "assets/other.png" }],
    ["pva_generate_avatar_speech", { ...REF, shotId: "a b", imagePath: "assets/face.png", audioPath: "assets/line.wav", likenessConsentPath: "consent.json" }],
    ["pva_generate_model", { ...REF, modelId: "a b", imagePath: "assets/face.png" }],
    ["pva_rig_model", { ...RIG, engine: "meshy", skinning: "core" }],
    ["pva_rig_model", { ...RIG, fingers: true }],
    ["pva_generate_motion", { ...REF, rigPath: "assets/models/body.glb", name: "a b", prompt: "A person waves" }],
    ["pva_synthesize_speech", { ...LINE, provider: "elevenlabs" }],
    ["pva_synthesize_speech", { ...LINE, provider: "elevenlabs", voiceId: "v", language: "italian" }],
    ["pva_synthesize_speech", { ...LINE, voiceId: "v" }],
    ["pva_synthesize_speech", { ...LINE, voice: "clone:nobody" }],
    ["pva_synthesize_speech", { channel: REF.channel, source: "desk", sceneId: "s1", text: "x", provider: "elevenlabs", voiceId: "v" }],
  ] as [string, Record<string, unknown>][])("%s %j would be refused, in the tool's own sentence", async (tool, params) => {
    mkdirSync(join(root, REF.channel, "sources", "desk"), { recursive: true });
    const found = await estimate(tool, params);
    expect(found.details).toMatchObject({ tool, answer: "would-be-refused", calls: [] });
    expect(validateCostEstimate(found.details)).toEqual([]);
    const said = await tools.get(tool)!.execute("c", params, undefined, undefined, ctx).then((r) => r.content[0]!.text, (e: Error) => e.message);
    expect(said.replace(/^❌ (Failed: )?/, "")).toBe(found.details.reason);
    expect(found.content[0]!.text).toContain(found.details.reason);
    expect(fetched).not.toHaveBeenCalled();
    // Nothing is on the ledger. That the agent asked and was refused is said, with the prompts the call named well, and no other file (ADR-0105).
    const asked = params.episode ? assetsAsked(tool, params) : [];
    const lines = events().map((e) => [e.type, e.type === "file-changed" ? e.data.path : e.data.outcome ?? null]);
    expect(lines).toEqual(!params.episode ? [] : [
      ...(asked.length > 0 ? [["tool-run-started", null]] : []),
      ...asked.flatMap(({ asset, text }) => (asset !== null && text !== undefined ? [["file-changed", promptPathOf(asset)]] : [])),
      ["tool-run", "failed"],
    ]);
  });

  it("a batch with a picture it would refuse is priced for the others, as the tool draws them", async () => {
    const params = { ...REF, images: [{ sceneId: "a", prompt: "p" }, { sceneId: "b", prompt: "p", provider: "openai-codex", seed: 1 }] };
    const found = await estimate("pva_generate_images", params);
    expect(found.details).toMatchObject({ answer: "priced", amount: { micros: 25_000 }, refused: [{ index: 1, sceneId: "b", reason: expect.stringMatching(/takes no seed/) }] });
    expect(found.details.calls).toHaveLength(1);
    expect(found.content[0]!.text).toMatch(/b would be refused: openai-codex takes no seed/);
    expect(validateCostEstimate(found.details)).toEqual([]);
    await tools.get("pva_generate_images")!.execute("c", params, undefined, undefined, ctx).catch(() => undefined);
    expect(reserved()).toHaveLength(1);
  });

  it("a batch of which every picture would be refused would be refused", async () => {
    const found = await estimate("pva_generate_images", { ...REF, images: [{ sceneId: "b", prompt: "p", provider: "openai-codex", seed: 1 }] });
    expect(found.details).toMatchObject({ answer: "would-be-refused", refused: [{ index: 0, sceneId: "b" }] });
  });

  it("writes nothing", async () => {
    const before = readdirSync(dir, { recursive: true });
    for (const tool of tools.keys()) {
      const found = await estimate(tool, tool.startsWith("pva_generate_image") ? { ...REF, ...(tool.endsWith("s") ? { images: [{}] } : {}) } : {});
      expect(validateCostEstimate(found.details), tool).toEqual([]);
    }
    expect(readdirSync(dir, { recursive: true })).toEqual(before);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("finding media by what they show", () => {
  it("has nothing to reserve, whether its model is installed or not", async () => {
    for (const [tool, params] of [
      ["pva_index_media_meaning", REF], ["pva_find_by_meaning", { ...REF, description: "rain" }],
      ["pva_find_similar_media", { ...REF, id: "held:x" }], ["pva_pick_different_media", { ...REF, ids: ["held:x"], keep: 1 }],
    ] as const) {
      const { details, content } = await tools.get("pva_estimate_cost")!.execute("ask", { tool, params });
      expect(details, content[0]!.text).toMatchObject({ tool, answer: "nothing", calls: [] });
      expect(validateCostEstimate(details)).toEqual([]);
    }
  });
});

describe("every tool is in one table", () => {
  it("a tool written here is priced, not known or free, once; an integration's says its price", () => {
    const integration = INTEGRATIONS.flatMap((i) => i.tools as readonly { name: string; price?: unknown }[]);
    const own = [...tools.keys()].filter((name) => !integration.some((t) => t.name === name)).sort();
    expect([...Object.keys(PRICED_TOOLS), ...Object.keys(UNKNOWN_COST_TOOLS), ...FREE_TOOLS].sort()).toEqual(own);
    for (const tool of integration) expect(typeof tool.price, tool.name).toBe("function");
  });
});

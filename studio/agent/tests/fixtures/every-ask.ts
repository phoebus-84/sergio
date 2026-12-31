// Every way a tool asks a model, run on fakes: what is sent and reserved, in
// units made for each. Two tests share it: that no request has changed
// (requests-unchanged.test.ts), and that what is made says which model was
// chosen and why (model-choice.test.ts).
//
// Every provider is a fake; bytes and seeds are fixed. What a request holds
// that is long (a picture in it) is given as its hash, and an id made at
// random as <id>.

import { expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { FAKE_API_ROOT } from "@av/worldlabs-atlas";
import { createFilm } from "@studio/film";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import createExtension from "../../extensions/index.js";
import { COMFY, VOICES, fakeNetwork, writePrograms, type FakeNetwork } from "./fake-studio.js";
import { walkerGlb } from "./walker.js";

/** Whether this machine has the programs the asks measure and join with. */
export const canAsk = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const CLONE = "11111111-2222-3333-4444-555555555555";
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** A picture of one colour, stored and not compressed, so that its bytes are the same wherever this runs. */
function png(width: number, height: number, label = ""): Buffer {
  const crc = (bytes: Buffer) => {
    let c = ~0;
    for (const byte of bytes) { c ^= byte; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const out = Buffer.alloc(named.length + 8);
    out.writeUInt32BE(body.length, 0); named.copy(out, 4); out.writeUInt32BE(crc(named), named.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8;
  const raw = Buffer.alloc((width + 1) * height);
  const blocks: Buffer[] = [];
  for (let at = 0; at < raw.length; at += 65_535) {
    const part = raw.subarray(at, at + 65_535);
    const lead = Buffer.alloc(5);
    lead[0] = at + part.length >= raw.length ? 1 : 0; lead.writeUInt16LE(part.length, 1); lead.writeUInt16LE(~part.length & 0xffff, 3);
    blocks.push(lead, part);
  }
  let a = 1; let b = 0;
  for (const byte of raw) { a = (a + byte) % 65_521; b = (b + a) % 65_521; }
  const adler = Buffer.alloc(4); adler.writeUInt32BE(((b << 16) | a) >>> 0);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), ...(label ? [chunk("tEXt", Buffer.from(`Title\0${label}`, "latin1"))] : []),
    chunk("IDAT", Buffer.concat([Buffer.from([0x78, 0x01]), ...blocks, adler])), chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** A tone, as a WAV. */
function wav(seconds: number): Buffer {
  const rate = 16_000;
  const body = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) body.writeInt16LE((i % 80) < 40 ? 6000 : -6000, i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + body.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
}

const LOOK = png(640, 640);
const LINE = wav(6);
const REF = { series: "basics", episode: "one" };
export interface Ask { tool: string; params: Record<string, unknown>; /** The unit's or its channel's files. */ files?: Record<string, string | Buffer>; film?: true; first?: Ask[] }

const FRAMES = { "assets/images/s1.png": LOOK, "assets/images/s2.png": png(640, 640, "two") };
const MODEL = { "assets/models/guide.glb": Buffer.from(walkerGlb()) };
const SOUND = { "assets/line.wav": LINE, "assets/voice-consent.json": consent({ reference_audio_sha256: sha(LINE) }), "assets/saved-consent.json": consent({ saved_voice: "saved:Anna" }), "assets/design-consent.json": consent({ saved_voice: "saved:Host" }) };
function consent(about: Record<string, unknown>): string {
  return JSON.stringify({ confirmed: true, source: "synthetic", statement: "Only a synthetic fixture is used in this test.", license_or_terms: "Synthetic test fixture", recorded_at: "2026-11-16T00:00:00Z", ...about });
}
const TAKE = {
  "artifacts/narration/line.wav": LINE,
  "artifacts/narration/takes.json": JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes",
    takes: [{ id: "line", audio: { path: "artifacts/narration/line.wav", hash: `sha256:${sha(LINE)}`, durationSeconds: 6 }, text: "Good morning and welcome.", language: "en", voice: { provider: "a-person" } }],
    units: [{ id: "one", sequence: [{ take: "line" }] }],
  }),
};
const VIEWS = Object.fromEntries(["gate", "wall", "lamp"].map((name) => [`locations/yard/photos/${name}.png`, png(1280, 720, name)]));
const SET = { location: "yard", set: "a" };
const makeSet: Ask = { tool: "pva_location_set", params: { ...SET, pictures: Object.keys(VIEWS) }, files: VIEWS, film: true };
const picture = (more: Record<string, unknown> = {}, files?: Ask["files"]): Ask => ({ tool: "pva_generate_image", params: { sceneId: "s1", prompt: "a lighthouse", ...more }, ...(files ? { files } : {}) });
const speech = (more: Record<string, unknown>): Ask => ({ tool: "pva_synthesize_speech", params: { sceneId: "n1", text: "Good morning.", ...more }, files: SOUND });

/** Each way a tool asks a model, first with nothing chosen, then with what its call could choose. */
export const ASKS: Record<string, Ask> = {
  "a picture": picture(),
  "a picture, its shape and seed": picture({ aspectRatio: "9:16", seed: 5 }),
  "a picture of another declared model": picture({ provider: "fal", model: "fal-ai/nano-banana-pro", aspectRatio: "1:1" }),
  "a picture of a model that is not declared": picture({ model: "fal-ai/flux/schnell", seed: 3 }),
  "a picture of a model nothing is known of": picture({ model: "someone/new-one" }),
  "a picture by the plan": picture({ provider: "openai-codex" }),
  "a picture by the plan, another routing model": picture({ provider: "openai-codex", model: "gpt-5.5-mini" }),
  "a picture by the plan, from others": picture({ provider: "openai-codex", referenceImagePaths: Object.keys(FRAMES) }, FRAMES),
  "a picture as the series says": picture({}, { "../../pipeline.yaml": "image:\n  provider: openai-codex\n" }),
  "a picture from others as the series says": picture({ referenceImagePaths: ["assets/images/s1.png"] }, { ...FRAMES, "../../pipeline.yaml": "image:\n  provider: openai-codex/gpt-5.5\n" }),
  "a picture as the channel says": picture({}, { "../../../../pipeline.yaml": "providers:\n  imageGeneration: fal-ai/nano-banana-2\n" }),
  "two pictures": { tool: "pva_generate_images", params: { images: [{ sceneId: "s1", prompt: "one" }, { sceneId: "s2", prompt: "two", aspectRatio: "3:4" }] } },
  "a clip, H3": { tool: "pva_generate_minimax_h3_video", params: { shotId: "c1", prompt: "it moves", firstFramePath: "assets/images/s1.png", durationSeconds: 5, seed: 11 }, files: FRAMES },
  "a clip to a last frame, H3": { tool: "pva_generate_minimax_h3_video", params: { shotId: "c1", prompt: "it moves", firstFramePath: "assets/images/s1.png", lastFramePath: "assets/images/s2.png", durationSeconds: 8, seed: 11 }, files: FRAMES },
  "a clip, H3 turbo": { tool: "pva_generate_minimax_h3_video", params: { shotId: "c1", model: "h3-max-turbo", prompt: "it moves", firstFramePath: "assets/images/s1.png", durationSeconds: 5, seed: 11 }, files: FRAMES },
  "a clip from words, FLUX 3": { tool: "pva_generate_flux3_max_video", params: { name: "c1", prompt: "a storm", durationSeconds: 5, seed: 11 } },
  "a clip, FLUX 3": { tool: "pva_generate_flux3_max_video", params: { name: "c1", prompt: "a storm", durationSeconds: 5, imagePath: "assets/images/s1.png", seed: 11 }, files: FRAMES },
  "a clip to a last frame, FLUX 3": { tool: "pva_generate_flux3_max_video", params: { name: "c1", prompt: "a storm", durationSeconds: 5, imagePath: "assets/images/s1.png", endImagePath: "assets/images/s2.png", seed: 11 }, files: FRAMES },
  "a clip, Wan": { tool: "pva_generate_wan_video", params: { name: "c1", prompt: "it moves", imagePath: "assets/images/s1.png", seed: 11 }, files: FRAMES },
  "a loop, Wan": { tool: "pva_generate_wan_video", params: { name: "c1", prompt: "it moves", imagePath: "assets/images/s1.png", loop: true, resolution: "480p", seed: 11 }, files: FRAMES },
  "a picture that speaks": { tool: "pva_generate_avatar_speech", params: { shotId: "talk", imagePath: "assets/images/s1.png", audioPath: "assets/line.wav", likenessConsentPath: "assets/consent.json", seed: 11 }, files: { ...FRAMES, ...SOUND, "assets/consent.json": consent({ image_sha256: sha(LOOK), source: "licensed" }) } },
  "a model": { tool: "pva_generate_model", params: { modelId: "deer", imagePath: "assets/images/s1.png", seed: 11 }, files: FRAMES },
  "a model, detailed": { tool: "pva_generate_model", params: { modelId: "deer", imagePath: "assets/images/s1.png", texture: "detailed", detailedGeometry: true, quad: true, seed: 11 }, files: FRAMES },
  "a rig": { tool: "pva_rig_model", params: { rigId: "rigged", modelPath: "assets/models/guide.glb" }, files: MODEL },
  "a rig, the other engine": { tool: "pva_rig_model", params: { rigId: "rigged", modelPath: "assets/models/guide.glb", engine: "meshy", heightMeters: 1.2 }, files: MODEL },
  "a motion": { tool: "pva_generate_motion", params: { rigPath: "assets/models/guide.glb", name: "greet", prompt: "A person waves.", seed: 11 }, files: MODEL },
  "a place, posed": makeSet,
  "a place, seen": { tool: "pva_location_views", params: { ...SET, viewsId: "around", path: "orbit", count: 3 }, film: true, first: [makeSet] },
  "a place, a draft splat": { tool: "pva_location_splat", params: SET, film: true, first: [makeSet] },
  "a place, a refined splat": { tool: "pva_location_splat", params: { ...SET, quality: "refined", approvedBy: "the operator" }, film: true, first: [makeSet, { tool: "pva_location_splat", params: SET, film: true }] },
  "a place, its mesh": { tool: "pva_location_mesh", params: SET, film: true, first: [makeSet, { tool: "pva_location_splat", params: SET, film: true }] },
  "a workflow, a picture": { tool: "pva_comfyui_run", params: { workflow: "z-image-turbo", name: "s1", inputs: { prompt: "a lighthouse", seed: 9 } } },
  "a workflow, a picture edited": { tool: "pva_comfyui_run", params: { workflow: "flux2-klein-edit", name: "s9", inputs: { prompt: "at night", image: "assets/images/s1.png", seed: 9 } }, files: FRAMES },
  "a workflow, a clip": { tool: "pva_comfyui_run", params: { workflow: "wan22-ti2v-5b", name: "s1", inputs: { prompt: "it moves", seed: 9 } } },
  "a workflow, music": { tool: "pva_comfyui_run", params: { workflow: "ace-step-v1-music", name: "bed", inputs: { tags: "slow piano", seed: 9 } } },
  "a line": speech({}),
  "a line, its speaker and manner": speech({ voice: "serena", language: "italian", instruct: "calm", seed: 4 }),
  "a line, a voice enrolled": speech({ voice: `clone:${CLONE}`, seed: 4 }),
  "a line, the worker by another name": speech({ provider: "qwen" }),
  "a line by ComfyUI": speech({ provider: "comfyui-qwen", voice: "serena", seed: 4 }),
  "a line by ComfyUI, a saved voice": speech({ provider: "comfyui-qwen", voice: "saved:Anna", voiceConsentPath: "assets/saved-consent.json", seed: 4 }),
  "a line by ComfyUI, like a recording": speech({ provider: "comfyui-qwen", referenceAudioPath: "assets/line.wav", voiceConsentPath: "assets/voice-consent.json", seed: 4 }),
  "a line by ComfyUI, like a recording cleaned, its words known": speech({ provider: "comfyui-qwen", referenceAudioPath: "assets/line.wav", referenceText: "What it says.", cleanReference: true, voiceConsentPath: "assets/voice-consent.json", seed: 4 }),
  "a line by ComfyUI, a voice described": speech({ provider: "comfyui-qwen", voiceDesign: "an old sailor", saveVoiceAs: "Host", voiceConsentPath: "assets/design-consent.json", seed: 4 }),
  "a line by ElevenLabs": speech({ provider: "elevenlabs", voiceId: "aVoice01", seed: 4 }),
  "a line by ElevenLabs, another model": speech({ provider: "elevenlabs", voiceId: "aVoice01", model: "eleven_flash_v2_5", languageCode: "en" }),
  "a line like a recording, with nobody named to speak it": speech({ referenceAudioPath: "assets/line.wav", voiceConsentPath: "assets/voice-consent.json" }),
  "a line in a voice described, with nobody named to speak it": speech({ voiceDesign: "an old sailor" }),
  "a picture from others, with nobody named to draw it": picture({ referenceImagePaths: ["assets/images/s1.png"] }, FRAMES),
  "words timed": { tool: "pva_align_take", params: { take: "line" }, files: TAKE },
  "words timed by ElevenLabs": { tool: "pva_align_take", params: { take: "line", provider: "elevenlabs" }, files: TAKE },
  "a voice cleaned": { tool: "pva_clean_voice", params: { inputPath: "assets/line.wav", outputPath: "assets/clean.wav" }, files: SOUND },
};

export interface Sent { to: string; headers?: Record<string, string>; body?: unknown }
export interface Kept { sent: Sent[]; reserved: unknown[]; refused?: string; price: string }

/** A request's text as it is kept: what is long in it by its hash, what is random as <id>. */
const plain = (text: string): string => text.replaceAll(library, "<library>").replaceAll(work, "<work>")
  .replace(/[A-Za-z0-9+/=]{300,}/g, (long) => `<${long.length} characters, sha256 ${sha(long)}>`)
  .replace(/(?<![0-9a-z])[0-9a-z]{7,9}-[0-9a-f]{8}(?![0-9a-f])/g, "<id>").replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g, "<id>");

async function bodyOf(body: unknown): Promise<unknown> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return plain(body);
  if (body instanceof FormData) return Promise.all([...body.entries()].map(async ([name, value]) => (typeof value === "string" ? [name, plain(value)] : [name, plain(value.name), value.type, sha(new Uint8Array(await value.arrayBuffer()))])));
  if (body instanceof Blob) return `sha256 ${sha(new Uint8Array(await body.arrayBuffer()))}`;
  if (body instanceof Uint8Array || body instanceof ArrayBuffer) return `sha256 ${sha(new Uint8Array(body as ArrayBuffer))}`;
  throw new Error("a request with a body this record does not know");
}

let library: string;
let work: string;
let network: FakeNetwork;
let sent: Sent[];
let lastPrompt = "";
let tools: Map<string, { execute: (...a: unknown[]) => Promise<{ isError?: boolean; content: { text: string }[] }> }>;
const saved = { ...process.env };

/** A key, and nothing of it, is all a request says of who asks. */
const SECRET = /^(authorization|xi-api-key|x-api-key|wlt-api-key|chatgpt-account-id)$/i;
async function answer(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const headers = Object.fromEntries([...new Headers(init?.headers).entries()].filter(([name]) => !SECRET.test(name)).map(([name, value]) => [name, plain(value)]).sort());
  const body = await bodyOf(init?.body);
  sent.push({ to: `${init?.method ?? "GET"} ${plain(url)}`, ...(Object.keys(headers).length > 0 ? { headers } : {}), ...(body !== undefined ? { body } : {}) });
  if (failing && (init?.method ?? "GET") === "POST" && !/upload|assets/.test(url)) return failing(url, init);
  if (url.startsWith("https://chatgpt.com/")) {
    const item = { type: "image_generation_call", id: "ig_1", status: "completed", output_format: "png", result: LOOK.toString("base64") };
    return new Response(`event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", item })}\n\nevent: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [item] } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  }
  if (url.startsWith("https://api.elevenlabs.io/")) {
    if (url.includes("forced-alignment")) return Response.json({ words: "Good morning and welcome.".split(" ").map((text, i) => ({ text, start: i, end: i + 0.9, loss: 0 })), loss: 0 });
    const { text } = JSON.parse(String(init!.body)) as { text: string };
    const at = [...text].map((_, i) => i * 0.1);
    return Response.json({ audio_base64: LINE.subarray(44).toString("base64"), alignment: { characters: [...text], character_start_times_seconds: at, character_end_times_seconds: at.map((s) => s + 0.1) } });
  }
  if (url === `${VOICES}/align`) return Response.json({ words: "Good morning and welcome.".split(" ").map((text, i) => ({ text, start: i, end: i + 0.9 })), model: "somebody/an-aligner", language: "English" });
  if (url.startsWith(`${VOICES}/voices/`)) {
    return Response.json({ synthesis_id: "s", voice_id: CLONE, voice_revision_sha256: "a", reference_audio_sha256: "c", reference_text_sha256: "d", model_profile: "base", model_size: "1.7B", provider_mode: "live", wav_path: join(work, "said.wav"), wav_sha256: sha(readFileSync(join(work, "said.wav"))), duration_seconds: 1 });
  }
  if (url.startsWith(`${COMFY}/object_info/`)) {
    const name = decodeURIComponent(url.slice(`${COMFY}/object_info/`.length));
    // A server that has every node and every file.
    const required = name === "FB_Qwen3TTSLoadSpeaker" ? { filename: [["Anna.wav"]] } : name === "FB_Qwen3TTSCustomVoice" ? { speaker: [["Ryan", "Serena"]] } : {};
    return Response.json({ [name]: { input: { required } } });
  }
  if (url.startsWith(`${COMFY}/history/`)) {
    // The network's fakes save no video.
    const answered = await (await network.fetch(input, init)).json() as Record<string, { outputs: Record<string, unknown> }>;
    const prompt = JSON.parse(lastPrompt).prompt as Record<string, { class_type: string }>;
    for (const { outputs } of Object.values(answered)) for (const [node, { class_type }] of Object.entries(prompt)) if (class_type === "SaveVideo") outputs[node] = { images: [{ filename: "made_00001_.mp4", subfolder: "", type: "output" }], animated: [true] };
    return Response.json(answered);
  }
  if (url === `${COMFY}/prompt`) lastPrompt = String(init!.body);
  return network.fetch(input, init);
}

/** While set, every provider answers this in place of doing the work it was sent. */
let failing: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
export async function withFailing<T>(how: NonNullable<typeof failing>, work: () => Promise<T>): Promise<T> {
  failing = how;
  try { return await work(); } finally { failing = null; }
}

const channelOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** The folder of the unit an ask works in, once it has asked. */
export const folderOf = (name: string, ask: Ask): string => (ask.film ? join(library, channelOf(name)) : episodePath(library, channelOf(name), REF.series, REF.episode));

/** Runs an ask in a unit of its own, with what the library says first; what was sent is its own alone, not that of the asks before it. */
export async function make(name: string, ask: Ask, says: Record<string, string> = {}, signal?: AbortSignal, last?: (channelFolder: string) => void) {
  const channel = channelOf(name);
  if (ask.film) createFilm(library, { slug: channel, title: channel });
  const dir = folderOf(name, ask);
  mkdirSync(join(dir, "journal"), { recursive: true });
  for (const [path, body] of Object.entries(says)) {
    mkdirSync(dirname(join(library, channel, path)), { recursive: true });
    writeFileSync(join(library, channel, path), body);
  }
  const where = ask.film ? { film: channel } : { channel, ...REF };
  const journal = () => (existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")) : []);
  let already = 0;
  const before: string[] = [];
  const run = async (one: Ask) => {
    for (const [path, body] of Object.entries(one.files ?? {})) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    const ctx = { modelRegistry: { getApiKeyForProvider: async () => TOKEN } };
    return tools.get(one.tool)!.execute("call-1", { ...where, ...one.params }, signal, (told: { content?: { text?: string }[] }) => {
      // Told before its money is held: what an update says after that is not kept.
      if (!journal().slice(already).some((event) => event.type === "spend-reserved")) before.push(...(told?.content ?? []).map((part) => part.text ?? ""));
    }, ctx)
      .then((r) => ({ failed: Boolean(r.isError), said: r.content.map((part) => part.text).join("\n") }), (e: Error) => ({ failed: true, said: e.message }));
  };
  for (const one of ask.first ?? []) expect(await run(one)).toMatchObject({ failed: false });
  // Once the steps it follows are done.
  last?.(join(library, channel));
  already = journal().length;
  before.length = 0;
  sent = [];
  const { failed, said } = await run(ask);
  const mine = sent;
  const priced = await tools.get("pva_estimate_cost")!.execute("call-2", { tool: ask.tool, params: { ...where, ...ask.params } }, undefined, undefined, undefined);
  return { dir, failed, said, before: before.join("\n"), sent: mine, closed: journal().slice(already).filter((event) => ["spend-released", "spend-settled"].includes(event.type)).map(({ type, data }): Record<string, unknown> => ({ type, ...(data as Record<string, unknown>) })), reserved: journal().slice(already).filter((event) => event.type === "spend-reserved").map(({ data }) => asReserved(data as Record<string, unknown>)), price: priced.content[0]!.text };
}

/** A reservation without the mark that a ledger's first one has (ADR-0115): of two made at once, either may be the first. */
const asReserved = ({ older: _first, ...reserved }: Record<string, unknown>) => reserved;

/** What is kept of an ask: its requests, its reservations and its price. */
export async function kept(name: string, ask: Ask): Promise<Kept & { said: string }> {
  const { failed, said, sent, reserved, price } = await make(name, ask);
  // The pictures of a batch, and the files of a place, are asked for at once: which is first says nothing.
  const inOrder = <T>(list: T[]): T[] => (ask.tool === "pva_generate_images" || ask.film ? list.map((one) => [JSON.stringify(one), one] as const).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, one]) => one) : list);
  return {
    sent: inOrder(sent),
    // The mark of the machine is made up on each (place-jobs.ts).
    reserved: inOrder(reserved.map(({ reserveId: _id, detail, ...rest }) => ({ ...rest, ...(detail ? { detail: { ...detail, ...("mark" in (detail as object) ? { mark: "of this machine" } : {}) } } : {}) }))),
    // That it is refused, and nothing is sent, is what is held: how it is said may get better.
    ...(failed ? { refused: "yes" } : {}),
    price: price.includes("would be refused") ? `${ask.tool}: would be refused` : price,
    said,
  };
}

const TOKEN = (() => {
  const encode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } })}.sig`;
})();

export async function openStudio(): Promise<void> {
  library = mkdtempSync(join(tmpdir(), "pva-requests-"));
  work = mkdtempSync(join(tmpdir(), "pva-requests-work-"));
  const flac = join(work, "sound.flac");
  writeFileSync(join(work, "line.wav"), LINE);
  spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-i", join(work, "line.wav"), "-ac", "2", flac]);
  const programs = writePrograms(work, "ffmpeg");
  Object.assign(process.env, {
    AVG_LIBRARY_ROOT: library, FAL_KEY: "a-key-for-tests", WLT_API_KEY: "a-key-for-tests", WLT_API_BASE_URL: FAKE_API_ROOT, ELEVENLABS_API_KEY: "a-key-for-tests",
    AVG_COMFYUI_URL: COMFY, AVG_TTS_WORKER_URL: VOICES, BLENDER_BIN: programs.blender,
  });
  network = fakeNetwork({ flac: () => readFileSync(flac), wav: join(work, "said.wav"), writeWav: () => writeFileSync(join(work, "said.wav"), LINE) });
  network.next();
  vi.stubGlobal("fetch", answer);
  tools = new Map();
  createExtension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (tool: { name: string }) => tools.set(tool.name, tool as never) : () => undefined) }) as never);
}

export function closeStudio(): void {
  vi.unstubAllGlobals();
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  for (const dir of [library, work]) rmSync(dir, { recursive: true, force: true });
}

/** Every binding in the records a unit's folder holds, by the record's file. */
export function bindingsIn(dir: string): { file: string; binding: Record<string, unknown> }[] {
  const found: { file: string; binding: Record<string, unknown> }[] = [];
  const look = (file: string, value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    const { binding } = value as { binding?: unknown };
    if (binding !== undefined) found.push({ file, binding: binding as Record<string, unknown> });
    else Object.values(value).forEach((one) => look(file, one));
  };
  for (const file of (readdirSync(dir, { recursive: true }) as string[]).filter((name) => name.endsWith(".json") && !name.startsWith(".cache") && statSync(join(dir, name)).isFile()).sort()) look(file.split("\\").join("/"), JSON.parse(readFileSync(join(dir, file), "utf-8")));
  return found;
}

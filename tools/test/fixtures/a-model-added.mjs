// What docs/how-to/add-a-model.md says of a model once it is added, looked at
// on the copy of the code where tools/test/add-a-model.test.mjs added it: it is
// on trial in its stage, has a price, is chosen for a unit, and is proven when a
// person approves what it made. Every provider is a recorded answer: a request
// to any other address fails. It is put among the agent's tests of that copy,
// whose setup hands a test's `fetch` to what asks a provider; WAY_IN says which
// model was added. Never run from here.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "vitest";
import { readLibraryPairings } from "@studio/contracts/src/model-pairings.mjs";
import { ExecutionService, JournalReviewGate } from "@studio/runtime";
import createExtension from "../extensions/index.js";
import { readModels } from "../src/model-profiles.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const TEXT = "Good morning.";
const work = mkdtempSync(join(tmpdir(), "a-model-added-"));
const root = join(work, "library");
const REF = { channel: "a-channel", series: "a-series", episode: "ep001" };
const unitOf = ({ channel, series, episode }) => join(root, channel, "series", series, "episodes", episode);
const unit = unitOf(REF);
/** Another unit, where the work is done before the model is there. */
const EARLIER = { ...REF, episode: "ep000" };
const json = (body) => Response.json(body);
/** A second of silence, as a WAV. */
const WAV = (() => {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + 32_000, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(32_000, 40);
  return Buffer.concat([head, Buffer.alloc(32_000)]);
})();

/** What the voice worker says it loaded, all from the one folder: the checkpoint of before, until `before` installs the new one. */
let loaded = { repository: "acme/Voice-Of-Before", revision: "before", verified: false };
const installed = { repository: "acme/Lantern-Voice", revision: "0123456789abcdef0123456789abcdef01234567", verified: true };

const picture = { role: "still-from-prompt", stage: { pipeline: "narrated-illustrated-video", stage: "illustrations" } };
const line = { role: "speech-from-text", stage: { pipeline: "series-production", stage: "takes" } };

/** Each way in: the model, what is chosen in the unit, the call that has it work, its price, and what its provider answers. */
const WAYS = {
  "A picture model at fal": {
    ...picture, model: "fal:acme/paper-lantern@v1", revision: "v1",
    call: ["pva_generate_image", { sceneId: "s1", prompt: "a lantern", aspectRatio: "1:1", seed: 3 }], makes: "assets/images/s1.jpg", price: { answer: "priced", amount: { currency: "USD", micros: 40_000 } },
    sent: { prompt: "a lantern", aspect_ratio: "1:1", seed: 3 }, spend: { basis: "estimate", currency: "USD", micros: 40_000 },
    answers: { "https://fal.run/acme/paper-lantern": () => json({ images: [{ url: "https://cdn.example/out.jpg" }], seed: 3 }), "https://cdn.example/out.jpg": () => new Response(PNG) },
  },
  "A ComfyUI workflow": {
    ...picture, model: "comfyui:lantern-local",
    call: ["pva_comfyui_run", { workflow: "lantern-local", name: "s1", inputs: { prompt: "a lantern", seed: 3 } }], makes: "assets/images/s1.png", price: { answer: "nothing" }, spend: { basis: "own-machine" },
    answers: {
      "http://comfy.test:8188/system_stats": () => json({ system: { comfyui_version: "9.9.9" }, devices: [{ name: "a GPU" }] }),
      "http://comfy.test:8188/object_info/": () => json(Object.fromEntries(["CheckpointLoaderSimple", "CLIPTextEncode", "EmptyLatentImage", "KSampler", "VAEDecode", "SaveImage"].map((name) => [name, { input: { required: name === "CheckpointLoaderSimple" ? { ckpt_name: [["lantern.safetensors"], {}] } : {} } }]))),
      "http://comfy.test:8188/prompt": () => json({ prompt_id: "p1", number: 1, node_errors: {} }),
      "http://comfy.test:8188/history/p1": () => json({ p1: { status: { status_str: "success", completed: true, messages: [["execution_start", { timestamp: 1000 }], ["execution_success", { timestamp: 3500 }]] }, outputs: { 7: { images: [{ filename: "s1.png", subfolder: "", type: "output" }] } } } }),
      "http://comfy.test:8188/view": () => new Response(PNG),
    },
  },
  "A checkpoint of the local voice": {
    ...line, model: "local:acme/Lantern-Voice", revision: installed.revision, chosen: "local:worker", before: () => { loaded = installed; },
    call: ["pva_synthesize_speech", { sceneId: "s1", text: TEXT }], makes: "artifacts/narration/s1.wav", price: { answer: "nothing" }, spend: { basis: "own-machine" },
    answers: { "http://voices.test/": () => {
      writeFileSync(join(work, "said.wav"), WAV);
      return json({ ok: true, result: { job_id: "job-1", wav_path: join(work, "said.wav"), duration_sec: 1, model_path: "/models/qwen3-tts-0.6b-customvoice-torch", model_source: loaded, completed_at: "2026-12-24T10:00:00Z" } });
    } },
  },
  "A voice model of ElevenLabs": {
    ...line, model: "elevenlabs:eleven_lantern",
    call: ["pva_synthesize_speech", { sceneId: "s1", text: TEXT, voiceId: "aVoice01" }], makes: "artifacts/narration/s1.wav",
    // Thirteen characters at 0.15 dollars a thousand.
    price: { answer: "priced", amount: { currency: "USD", micros: 1950 } }, sent: { model_id: "eleven_lantern" }, spend: { basis: "estimate", currency: "USD", micros: 1950 },
    answers: { "https://api.elevenlabs.io/v1/text-to-speech/": () => json({
      audio_base64: Buffer.alloc(48_000).toString("base64"),
      alignment: { characters: [...TEXT], character_start_times_seconds: [...TEXT].map((_, i) => i * 0.05), character_end_times_seconds: [...TEXT].map((_, i) => (i + 1) * 0.05) },
    }) },
  },
};

const way = WAYS[process.env.WAY_IN];
assert.ok(way, `a way in of the page: ${Object.keys(WAYS).join(", ")}`);
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

/** One stage that asks the work, which a person accepts. */
put(join(root, "pipelines", "one-stage.yaml"), `pipeline:
  id: one-stage
  version: "1.0.0"
  stages:
    - id: made
      name: Made
      type: editorial
      asks: [${way.role}]
      outputs: [{ contract: made/, version: 1.0.0 }]
      gates: { autopilot: true, review: human, retry_on_failure: 2 }
      depends_on: []
`);
for (const one of [REF, EARLIER]) put(join(unitOf(one), "pipeline.yaml"), `pipeline: one-stage\nmodels:\n  ${way.role}: ${way.chosen ?? way.model}\n`);
Object.assign(process.env, { AVG_LIBRARY_ROOT: root, FAL_KEY: "a-key-for-tests", ELEVENLABS_API_KEY: "a-key-for-tests", AVG_COMFYUI_URL: "http://comfy.test:8188", AVG_TTS_WORKER_URL: "http://voices.test" });
const sent = [];
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const [, answer] = Object.entries(way.answers).filter(([start]) => url.startsWith(start)).sort(([a], [b]) => b.length - a.length)[0] ?? [];
  assert.ok(answer, `no provider is asked: ${url}`);
  if (typeof init?.body === "string") sent.push(JSON.parse(init.body));
  return answer();
};

it("is offered on trial, priced, chosen for a unit, and proven by a person's approval", async () => {
  try {
    const tools = new Map();
    createExtension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (tool) => tools.set(tool.name, tool) : () => undefined) }));
    const call = async (name, params) => {
      const answer = await tools.get(name).execute("call-1", params, undefined, undefined, { modelRegistry: { getApiKeyForProvider: async () => undefined } });
      assert.ok(!answer.isError, answer.content[0].text);
      return answer.details;
    };

    // Offered: in the stage of a built-in pipeline that asks the work, on trial.
    const offered = await call("pva_list_models", { role: way.role, ...way.stage });
    const listed = offered.models.find(({ id }) => id === way.model);
    assert.ok(listed, `${way.model} is offered for ${way.role}`);
    assert.deepEqual(listed.standing, { standing: "on-trial" });
    if (way.revision) assert.equal(listed.revision, way.revision);

    // Chosen: by the unit's file.
    const here = { ...REF, role: way.role, pipeline: "one-stage", stage: "made" };
    const { choice } = await readModels(root, here);
    assert.equal(choice.refused, null, choice.refused?.reason);
    assert.equal(choice.binding.rule, "unit");
    if (!way.chosen) assert.equal(choice.binding.model, way.model);

    // Priced: what the call would reserve.
    const [tool, params] = way.call;
    const { answer, amount } = await call("pva_estimate_cost", { tool, params: { ...REF, ...params } });
    assert.deepEqual({ answer, ...(amount ? { amount } : {}) }, way.price);

    // Made, and approved by a person: proven, and only then.
    const make = (ref) => call(tool, { ...ref, ...params });
    if (!way.before) await make(REF);
    if (way.sent) for (const [name, value] of Object.entries(way.sent)) assert.deepEqual(sent.at(-1)[name], value, `${name}, as it is sent`);
    const key = "a-key-for-tests";
    const service = new ExecutionService({
      libraryRoot: root, operatorKey: key, review: new JournalReviewGate(key), budget: { maySpend: async () => ({ ok: true, value: { reserveId: "none", estimatedCost: 0 } }) },
      dispatcher: { dispatch: async (_stage, { ref }) => [join(unitOf(ref), way.makes)] },
    });
    const standing = async () => (await readModels(root, here)).models.find(({ id }) => id === way.model).standing;
    if (way.before) {
      // What the catalogue does not say yet of the files that are there: a person approves it, and it proves nothing.
      const { receipt } = await make(EARLIER);
      assert.equal(receipt.binding.declared, false);
      assert.match(receipt.binding.note, /acme\/Voice-Of-Before/);
      await service.run(EARLIER, "one-stage", { stage: "made" });
      const { value } = await service.review(EARLIER, "one-stage", "made", { decision: "approved", principal: "operator" });
      assert.equal(value.pairings.missing.length, 1, JSON.stringify(value));
      assert.deepEqual(await standing(), { standing: "on-trial" });
      way.before();
      await make(REF);
    }
    const ran = await service.run(REF, "one-stage", { stage: "made" });
    assert.equal(ran.ok && ran.value.status, "awaiting_review", JSON.stringify(ran));
    assert.deepEqual(await standing(), { standing: "on-trial" });
    await service.review(REF, "one-stage", "made", { decision: "approved", principal: "agent" });
    assert.deepEqual(await standing(), { standing: "on-trial" });
    const approved = await service.review(REF, "one-stage", "made", { decision: "approved", principal: "operator" });
    assert.deepEqual(approved.value?.pairings?.missing, [], JSON.stringify(approved));
    assert.deepEqual((await standing()).from, "library");
    const [{ evidence }] = readLibraryPairings(root).pairings;
    for (const [name, value] of Object.entries(way.spend)) assert.deepEqual(evidence.spend[name], value);
    // In a stage of another pipeline it is on trial still.
    assert.deepEqual((await readModels(root, { role: way.role, ...way.stage })).models.find(({ id }) => id === way.model).standing, { standing: "on-trial" });
    } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 60_000);

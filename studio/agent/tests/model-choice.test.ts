// How a model is chosen for a kind of work (ADR-0096), through the tools that
// ask for it: what is made says which and why, a unit's choice is what is
// sent, and one that cannot be taken is refused before anything is.

import type { Integration } from "@av/integration";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { load } from "js-yaml";
import { WORKERS, chooseModel, modelsIn } from "@studio/contracts/src/model-choice.mjs";
import { nameable } from "@studio/contracts/src/nameable.mjs";
import { validateImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { validateModelProfile, type ModelList } from "@studio/contracts/src/model-profile.mjs";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { validateWordTiming } from "@studio/contracts/src/word-timing.mjs";
import { MODEL_DEFAULTS, modelFor, passedOver } from "../src/model-choice.js";
import { gatherModels } from "../src/model-list.js";
import { checkPicture } from "../src/image-request.js";
import { describeModels } from "../src/model-profile-tools.js";
import { readModels } from "../src/model-profiles.js";
import { heldBy } from "../src/speech-model.js";
import { TOOL_ROLES } from "../src/tool-roles.js";
import { ASKS, bindingsIn, canAsk, closeStudio, make, openStudio, withFailing, type Ask } from "./fixtures/every-ask.js";

const H3 = "pva_generate_minimax_h3_video", FLUX = "pva_generate_flux3_max_video", WAN = "pva_generate_wan_video";
const [flux, plan, worker] = ["fal:fal-ai/flux/dev@v1", "codex:gpt-6.1-sol", undefined];
const IMAGE_CLIP = "fal:blackforestlabs/flux-3-max/image-to-video@v1", LOOP = "fal:wan/v2.2-a14b/image-to-video/turbo@v1";

/** What the last record of each ask says: the kind of work, the rule, where it is said, and the model; undefined where it is not declared. */
const SAID: Record<string, [role: string, rule: string, from: string | undefined, model: string | undefined]> = {
  "a picture": ["still-from-prompt", "default", undefined, flux],
  "a picture, its shape and seed": ["still-from-prompt", "default", undefined, flux],
  "a picture of another declared model": ["still-from-prompt", "call", "model", "fal:fal-ai/nano-banana-pro@v1"],
  "a picture of a model that is not declared": ["still-from-prompt", "call", "model", undefined],
  "a picture of a model nothing is known of": ["still-from-prompt", "call", "model", undefined],
  "a picture by the plan": ["still-from-prompt", "call", "provider", plan],
  "a picture by the plan, another routing model": ["still-from-prompt", "call", "model", undefined],
  "a picture by the plan, from others": ["still-from-references", "call", "provider", plan],
  "a picture as the series says": ["still-from-prompt", "unit", "a-picture-as-the-series-says/series/basics/pipeline.yaml (image.provider)", plan],
  "a picture from others as the series says": ["still-from-references", "unit", "a-picture-from-others-as-the-series-says/series/basics/pipeline.yaml (image.provider)", undefined],
  "a picture as the channel says": ["still-from-prompt", "unit", "a-picture-as-the-channel-says/pipeline.yaml (providers.imageGeneration)", undefined],
  "two pictures": ["still-from-prompt", "default", undefined, flux],
  "a clip, H3": ["clip-from-first-frame", "tool", H3, "fal:minimax/h3/image-to-video@v1"],
  "a clip to a last frame, H3": ["clip-between-frames", "tool", H3, "fal:minimax/h3/image-to-video@v1"],
  "a clip, H3 turbo": ["clip-from-first-frame", "tool", H3, "fal:minimax/h3-max-turbo/image-to-video@v1"],
  "a clip from words, FLUX 3": ["clip-from-prompt", "tool", FLUX, "fal:blackforestlabs/flux-3-max/text-to-video@v1"],
  "a clip, FLUX 3": ["clip-from-first-frame", "tool", FLUX, IMAGE_CLIP],
  "a clip to a last frame, FLUX 3": ["clip-between-frames", "tool", FLUX, IMAGE_CLIP],
  "a clip, Wan": ["clip-from-first-frame", "tool", WAN, LOOP],
  "a loop, Wan": ["clip-between-frames", "tool", WAN, LOOP],
  "a picture that speaks": ["picture-that-speaks", "default", undefined, "fal:minimax/h3-max/lip-sync/image-to-video@v1"],
  "a model": ["model-from-picture", "default", undefined, "fal:tripo3d/h3.1/image-to-3d@v1"],
  "a model, detailed": ["model-from-picture", "default", undefined, "fal:tripo3d/h3.1/image-to-3d@v1"],
  "a rig": ["rig-for-a-model", "default", undefined, "fal:hyper3d/rigging@v1"],
  "a rig, the other engine": ["rig-for-a-model", "call", "engine", "fal:meshy/rigging@v1"],
  "a motion": ["motion-from-words", "default", undefined, "fal:fal-ai/hunyuan-motion@v1"],
  "a place, posed": ["place-posed", "default", undefined, "atlas:images2PosedRGBD"],
  "a place, seen": ["place-seen", "default", undefined, "atlas:atlasGenerate.perView"],
  "a place, a draft splat": ["place-as-splat", "default", undefined, "atlas:posedImages2Splats.draft"],
  "a place, a refined splat": ["place-as-splat", "call", "quality", "atlas:posedImages2Splats.refined"],
  "a place, its mesh": ["place-as-mesh", "default", undefined, "atlas:splats2Mesh"],
  "a workflow, a picture": ["still-from-prompt", "call", "workflow", "comfyui:z-image-turbo"],
  "a workflow, a picture edited": ["picture-edited", "call", "workflow", "comfyui:flux2-klein-edit"],
  "a workflow, a clip": ["clip-from-prompt", "call", "workflow", "comfyui:wan22-ti2v-5b"],
  "a workflow, music": ["music-from-words", "call", "workflow", "comfyui:ace-step-v1-music"],
  "a line": ["speech-from-text", "default", undefined, worker],
  "a line, its speaker and manner": ["speech-from-text", "default", undefined, worker],
  "a line, a voice enrolled": ["speech-like-a-transcribed-sample", "default", undefined, worker],
  "a line, the worker by another name": ["speech-from-text", "call", "provider", worker],
  "a line by ComfyUI": ["speech-from-text", "call", "provider", "comfyui:speech/speaker"],
  "a line by ComfyUI, a saved voice": ["speech-from-text", "call", "provider", "comfyui:speech/saved-voice"],
  "a line by ComfyUI, like a recording": ["speech-like-a-sample", "call", "provider", "comfyui:speech/clone"],
  "a line by ComfyUI, like a recording cleaned, its words known": ["speech-like-a-transcribed-sample", "call", "provider", "comfyui:speech/clean-clone"],
  "a line by ComfyUI, a voice described": ["speech-in-a-described-voice", "call", "provider", "comfyui:speech/design"],
  "a line by ElevenLabs": ["speech-from-text", "call", "provider", "elevenlabs:text-to-speech"],
  "a line by ElevenLabs, another model": ["speech-from-text", "call", "model", undefined],
  "words timed": ["words-timed", "default", undefined, worker],
  "words timed by ElevenLabs": ["words-timed", "call", "provider", "elevenlabs:forced-alignment"],
  "a voice cleaned": ["voice-isolated", "default", undefined, "comfyui:speech/clean"],
};
const REFUSED = ["a line like a recording, with nobody named to speak it", "a line in a voice described, with nobody named to speak it", "a picture from others, with nobody named to draw it"];

const says = (models: Record<string, string>) => `models:\n${Object.entries(models).map(([role, id]) => `  ${role}: ${id}\n`).join("")}`;
/** An ask with some of its parameters taken away or changed. */
const but = (name: string, more: Record<string, unknown>): Ask => {
  const params = { ...ASKS[name]!.params, ...more };
  return { ...ASKS[name]!, params: Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)) };
};
const CHANNEL = "pipeline.yaml", SERIES = "series/basics/pipeline.yaml";

describe.skipIf(!canAsk)("a model is chosen for a kind of work", () => {
  beforeAll(openStudio, 60_000);
  afterAll(closeStudio);

  it("and the record of what is made is tried here for every way a tool asks", () => {
    expect([...Object.keys(SAID), ...REFUSED].sort()).toEqual(Object.keys(ASKS).sort());
    // Every time a tool says it asks is among them, but speech on a rented machine's, which its own test has. An integration's tool is
    // tried where it is written, and says the model through the one service that Wan's, here, goes through (`models.own`).
    const asked = new Set(Object.entries(SAID).map(([name, [role]]) => `${ASKS[name]!.tool} ${role}`));
    const ofIntegrations = new Set<string>((INTEGRATIONS as readonly Integration[]).flatMap(({ tools }) => tools.map(({ name }) => name)));
    const missing = Object.entries(TOOL_ROLES).flatMap(([tool, { asks }]) => Object.values(asks).map(({ role }) => `${tool} ${role}`)).filter((one) => !asked.has(one) && !one.startsWith("pva_generate_images ") && !ofIntegrations.has(one.split(" ")[0]!));
    expect([...new Set(missing)]).toEqual(["pva_comfyui_run clip-from-first-frame"]);
  });

  it.each(Object.keys(SAID))("%s: what is made says what was asked, the model, and by which rule", async (name) => {
    const { dir, failed, said } = await make(name, ASKS[name]!);
    expect(failed, said).toBe(false);
    const { file, binding } = bindingsIn(dir).at(-1)!;
    const [role, rule, from, model] = SAID[name]!;
    expect(binding).toMatchObject({ role, rule, declared: model !== undefined, ...(from ? { from } : {}), ...(model ? { model } : {}) });
    expect(from === undefined ? "from" in binding : false).toBe(false);
    expect(validateModelProfile("ModelBinding", binding), JSON.stringify(binding)).toEqual([]);
    const record = JSON.parse(readFileSync(join(dir, file), "utf-8"));
    if (record.kind === "ImageProvenance") expect(validateImageProvenance(record)).toEqual([]);
    if (record.kind === "WordTiming") expect(validateWordTiming(record)).toEqual([]);
  }, 60_000);

  it("a picture's model that nobody declares is said in the answer; one that is declared is not", async () => {
    expect((await make("undeclared, said", ASKS["a picture of a model nothing is known of"]!)).said).toMatch(/⚠️ fal:someone\/new-one: the studio has no declaration of this model: its price and its limits are not known/);
    expect((await make("declared, not said", ASKS["a picture"]!)).said).not.toContain("declaration");
  });

  it.each<[string, Ask, Record<string, string>, { to: RegExp; binding: Record<string, unknown> }]>([
    ["a channel's picture by the plan", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": plan! }) }, { to: /chatgpt\.com/, binding: { rule: "unit", from: "a-channel-s-picture-by-the-plan/pipeline.yaml", model: plan } }],
    ["a series' picture over its channel's", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": plan! }), [SERIES]: says({ "still-from-prompt": "fal:fal-ai/nano-banana-pro@v1" }) }, { to: /fal\.run\/fal-ai\/nano-banana-pro/, binding: { rule: "unit", from: "a-series-picture-over-its-channel-s/series/basics/pipeline.yaml" } }],
    ["a model over the older key beside it", ASKS["a picture"]!, { [CHANNEL]: `image:\n  provider: openai-codex\n${says({ "still-from-prompt": flux })}` }, { to: /fal\.run\/fal-ai\/flux\/dev/, binding: { rule: "unit", model: flux } }],
    ["the older key nearer over a model farther", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": flux }), [SERIES]: "image:\n  provider: openai-codex\n" }, { to: /chatgpt\.com/, binding: { rule: "unit", model: plan } }],
    ["a picture from others where the channel says who", but("a picture by the plan, from others", { provider: undefined }), { [CHANNEL]: says({ "still-from-references": plan! }) }, { to: /chatgpt\.com/, binding: { role: "still-from-references", rule: "unit" } }],
    ["a line by who the series says", but("a line by ElevenLabs", { provider: undefined }), { [SERIES]: says({ "speech-from-text": "elevenlabs:text-to-speech" }) }, { to: /api\.elevenlabs\.io/, binding: { rule: "unit", model: "elevenlabs:text-to-speech" } }],
    ["a cloned line by who the channel says", but("a line by ComfyUI, like a recording", { provider: undefined }), { [CHANNEL]: says({ "speech-like-a-sample": "comfyui:speech/clone" }) }, { to: /comfy\.test/, binding: { rule: "unit", model: "comfyui:speech/clone" } }],
    ["words timed by who the channel says", ASKS["words timed"]!, { [CHANNEL]: says({ "words-timed": "elevenlabs:forced-alignment" }) }, { to: /api\.elevenlabs\.io/, binding: { rule: "unit", model: "elevenlabs:forced-alignment" } }],
    ["a rig by who the series says", ASKS["a rig"]!, { [SERIES]: says({ "rig-for-a-model": "fal:meshy/rigging@v1" }) }, { to: /queue\.fal\.run\/meshy/, binding: { rule: "unit", model: "fal:meshy/rigging@v1" } }],
    ["a picture as the pipeline says", ASKS["a picture"]!, { [CHANNEL]: "pipeline: ours\n", "pipelines/ours.yaml": `pipeline:\n  id: ours\n  version: "1.0.0"\n  extends: { pipeline: narrated-illustrated-video }\n  models: { still-from-prompt: "${plan}" }\n  stages: []\n` }, { to: /chatgpt\.com/, binding: { rule: "pipeline", from: "ours", model: plan } }],
    ["the call over the unit", but("a rig", { engine: "hyper3d" }), { [SERIES]: says({ "rig-for-a-model": "fal:meshy/rigging@v1" }) }, { to: /queue\.fal\.run\/hyper3d/, binding: { rule: "call", from: "engine" } }],
    ["a tool of one model, whatever the unit says", ASKS["a clip, H3"]!, { [CHANNEL]: says({ "clip-from-first-frame": LOOP }) }, { to: /queue\.fal\.run\/minimax\/h3\//, binding: { rule: "tool", model: "fal:minimax/h3/image-to-video@v1" } }],
  ])("%s", async (name, ask, files, { to, binding }) => {
    const made = await make(name, ask, files);
    expect(made.failed, made.said).toBe(false);
    expect(made.sent.some((one) => to.test(one.to)), made.sent.map((one) => one.to).join("\n")).toBe(true);
    expect(bindingsIn(made.dir).at(-1)!.binding).toMatchObject(binding);
    expect(made.price).not.toContain("refused");
  }, 60_000);

  it("what a unit chose is what is priced", async () => {
    expect((await make("a line priced", but("a line by ElevenLabs", { provider: undefined }), { [SERIES]: says({ "speech-from-text": "elevenlabs:text-to-speech" }) })).price).toMatch(/pva_synthesize_speech: \$0\.0039/);
    expect((await make("a picture priced", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": plan! }) })).price).toContain("subscription covers it");
  });

  it.each<[string, Ask, Record<string, string>, RegExp]>([
    ["a model that is not there", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": "fal:someone/gone@v1" }) }, /pipeline\.yaml says fal:someone\/gone@v1 for still-from-prompt, and there is no such model\. These would do: .*fal:fal-ai\/flux\/dev@v1/],
    ["a model of other work", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": LOOP }) }, /it does other work: .*it does not make a picture/],
    ["a model the tool cannot use", ASKS["a picture"]!, { [CHANNEL]: says({ "still-from-prompt": "comfyui:z-image-turbo" }) }, /draws with fal or the ChatGPT plan alone.*pva_comfyui_run/],
    ["a worker's own checkpoint", ASKS["a line"]!, { [CHANNEL]: says({ "speech-from-text": "local:Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice" }) }, /speaks with the model it holds: choose local:worker/],
    ["a workflow for another voice", but("a line by ComfyUI, a saved voice", { provider: undefined }), { [CHANNEL]: says({ "speech-from-text": "comfyui:speech/speaker" }) }, /this line's voice is spoken by comfyui:speech\/saved-voice/],
    ["an older key that names no drawer from pictures", but("a picture by the plan, from others", { provider: undefined }), { [CHANNEL]: "image:\n  provider: fal-ai/flux/dev\n" }, /referenceImagePaths requires provider "openai-codex"/],
    ["a kind of work misspelt", ASKS["a picture"]!, { [SERIES]: says({ "still-from-promt": plan! }), [CHANNEL]: says({ "still-from-prompt": flux }) }, /series\/basics\/pipeline\.yaml cannot be read for the model of still-from-prompt: .*no kind of work "still-from-promt"/],
    ["a file that does not parse", ASKS["a line"]!, { [CHANNEL]: "models: [unclosed\n" }, /pipeline\.yaml does not parse/],
    ["a refined splat nobody approved", { ...ASKS["a place, a refined splat"]!, params: { location: "yard", set: "a" } }, {}, /already exists: a draft splat is made once/],
  ])("%s is refused, and nothing is sent or reserved", async (name, ask, files, why) => {
    const made = await make(name, ask, files);
    expect([made.failed, made.sent, made.reserved]).toEqual([true, [], []]);
    expect(made.said).toMatch(why);
    if (!ask.film) expect(made.price).toContain("would be refused");
  }, 60_000);

  // Every ask that names nothing, and each that names only a provider: what the unit chose decides it.
  const FOLLOWING = Object.entries(SAID).filter(([name, [, rule]]) => rule === "default" && ASKS[name]!.tool !== "pva_comfyui_run").map(([name]) => name);
  const wrong = (role: string) => (role === "motion-from-words" ? flux : "fal:fal-ai/hunyuan-motion@v1");
  it("is swept over every tool that follows a unit's choice", () => {
    const swept = new Set(FOLLOWING.map((name) => ASKS[name]!.tool));
    expect(Object.entries(TOOL_ROLES).filter(([tool, { picks }]) => picks?.how === "choice" && !swept.has(tool)).map(([tool]) => tool)).toEqual([]);
  });
  it.each(FOLLOWING.flatMap((name) => [[name, "gone"], [name, "of other work"], [name, "in a file that does not parse"], [name, "in a folder of that name"], [name, "in a link to nothing"]] as const))("%s, where the unit's choice is %s: refused, and nothing is sent or reserved", async (name, how) => {
    const [role] = SAID[name]!;
    const id = `${name} ${how}`;
    const ask = ASKS[name]!;
    const text = how === "gone" ? says({ [role]: "fal:someone/gone@v1" }) : how === "of other work" ? says({ [role]: wrong(role) }) : "models: [unclosed\n";
    const made = await make(id, ask, {}, undefined, (channel) => {
      if (how === "in a folder of that name") mkdirSync(join(channel, CHANNEL), { recursive: true });
      else if (how === "in a link to nothing") symlinkSync(join(channel, "nowhere.yaml"), join(channel, CHANNEL));
      else writeFileSync(join(channel, CHANNEL), text);
    });
    expect([made.failed, made.sent, made.reserved], made.said).toEqual([true, [], []]);
    expect(made.said).toContain("pipeline.yaml");
    // Neither the tool nor the price it is asked says where the library is on the machine.
    for (const answer of [made.said, made.price]) expect(answer).not.toMatch(/(?:^|[\s"'(:])\/[\w.-]+\/|\bE[A-Z]{4,}\b/);
  }, 60_000);

  const still = "still-from-prompt";
  const byProvider = (provider: string, more = {}) => ({ ...ASKS["a picture"]!, params: { ...ASKS["a picture"]!.params, provider, ...more } });
  it.each<[string, string, string, RegExp]>([
    ["a model of fal that is gone", "fal", says({ [still]: "fal:someone/gone@v1" }), /someone\/gone@v1.*there is no such model/],
    ["a clip model of fal", "fal", says({ [still]: LOOP }), /it does other work/],
    ["a filler under the older key", "fal", "image:\n  provider: fal-ai/flux/fill\n", /flux\/fill|other work/],
    ["a routing model that is gone", "openai-codex", says({ [still]: "codex:gpt-9" }), /codex:gpt-9.*there is no such model/],
  ])("a picture that names only its provider, where the unit chose %s: refused, not drawn with another", async (name, provider, file, why) => {
    const made = await make(`provider alone ${name}`, byProvider(provider), { [CHANNEL]: file });
    expect([made.failed, made.sent, made.reserved], made.said).toEqual([true, [], []]);
    expect(made.said).toMatch(why);
    expect(made.price).toContain("would be refused");
  });
  it("and one whose unit chose another provider's model is drawn by the one it names", async () => {
    for (const [name, provider, id, to] of [["fal over the plan", "fal", plan!, /fal\.run/], ["the plan over fal", "openai-codex", "fal:someone/gone@v1", /chatgpt/]] as const) {
      const made = await make(name, byProvider(provider), { [CHANNEL]: says({ [still]: id }) });
      expect([made.failed, made.sent.some((one) => to.test(one.to))], made.said).toEqual([false, true]);
    }
  });

  // One behaviour for whoever takes a provider's name: it says who, and not which model.
  const SPOKEN = "speech-from-text", TIMED = "words-timed";
  it.each<[string, string, string]>([
    ["a line by ElevenLabs", "a file that does not parse", "models: [unclosed\n"],
    ["a line by ElevenLabs", "a model of its that is gone", says({ [SPOKEN]: "elevenlabs:gone" })],
    ["a line", "a checkpoint it does not take", says({ [SPOKEN]: "local:mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit" })],
    ["a line", "a file that does not parse", "models: [unclosed\n"],
    ["a line by the name of a rented voice, and no machine", "a model of its that is gone", says({ [SPOKEN]: "local:gone" })],
    ["a line by the name of a rented voice, and no machine", "a file that does not parse", "models: [unclosed\n"],
    ["words timed by ElevenLabs", "a file that does not parse", "models: [unclosed\n"],
    ["words timed by ElevenLabs", "a model of its that is gone", says({ [TIMED]: "elevenlabs:gone" })],
  ])("%s, whose call names its provider alone, where the unit has %s: refused, and nothing is sent or reserved", async (name, what, file) => {
    const made = await make(`${name} alone ${what}`, name.startsWith("a line by the name") ? but("a line", { provider: "qwen" }) : but(name, name === "a line" ? { provider: "qwen-local" } : {}), { [CHANNEL]: file });
    expect([made.failed, made.sent, made.reserved], made.said).toEqual([true, [], []]);
    expect(made.said).toContain("pipeline.yaml");
  });
  it("and one whose unit chose another provider's model, or says this one's, is spoken by the one it names", async () => {
    for (const [name, id, rule] of [["another's", "comfyui:speech/speaker", "call"], ["its own", "elevenlabs:text-to-speech", "unit"]] as const) {
      const made = await make(`eleven named over ${name}`, ASKS["a line by ElevenLabs"]!, { [CHANNEL]: says({ [SPOKEN]: id }) });
      expect(made.failed, made.said).toBe(false);
      expect(bindingsIn(made.dir)[0]!.binding).toMatchObject({ rule, model: "elevenlabs:text-to-speech" });
    }
  });

  it.each([["does not parse", "pipeline:\n  id: ours\n  models: [unclosed\n"], ["does not parse, nor say whose it is", "[unclosed\n"]])("a pipeline of the channel's own that %s is refused, not read as saying nothing", async (how, manifest) => {
    const made = await make(`a pipeline that ${how}`, ASKS["a picture"]!, { [CHANNEL]: "pipeline: ours\n", "pipelines/ours.yaml": manifest });
    expect([made.failed, made.sent, made.reserved], made.said).toEqual([true, [], []]);
    expect(made.said).toContain("pipelines/ours.yaml");
  });
  it("a pipeline that is not there, or is no pipeline's name, leaves the default, and the record says it", async () => {
    for (const [name, file] of [["an unknown pipeline", "pipeline: gone\n"], ["a bad pipeline name", "pipeline: Not An Id\n"]]) {
      const made = await make(name!, ASKS["a picture"]!, { [CHANNEL]: file! });
      expect(made.failed, made.said).toBe(false);
      expect(bindingsIn(made.dir)[0]!.binding).toMatchObject({ rule: "default", model: flux, declared: true, note: expect.stringMatching(/no pipeline "gone"|by what is not a pipeline id/) });
    }
  });
  it("a role said well beside one misspelt still counts; the one it may be is refused", async () => {
    const file = says({ "still-from-promt": flux, "speech-from-text": "elevenlabs:text-to-speech" });
    expect((await make("a line beside a misspelling", but("a line by ElevenLabs", { provider: undefined }), { [CHANNEL]: file })).failed).toBe(false);
    const made = await make("a picture misspelt", ASKS["a picture"]!, { [CHANNEL]: file });
    expect([made.failed, made.sent]).toEqual([true, []]);
    expect(made.said).toMatch(/still-from-promt.*still-from-prompt/);
  });

  it("a name that is like no kind of work stops none, and what is taken in its place says it", async () => {
    const { failed, dir, said } = await make("a picture beside a stranger", ASKS["a picture"]!, { [CHANNEL]: says({ "clip-from-still": LOOP }) });
    expect(failed, said).toBe(false);
    expect(bindingsIn(dir)[0]!.binding).toMatchObject({ rule: "default", model: flux, note: expect.stringMatching(/no kind of work "clip-from-still": it is one of/) });
  });

  // Whatever the call and the model: what is passed over is said before it is paid, and in every answer.
  it.each(Object.keys(SAID))("%s, in a unit whose file names no kind of work: its estimate and its answer say so, and which model is used", async (name) => {
    const made = await make(`${name} strange`, ASKS[name]!, {}, undefined, (channel) => writeFileSync(join(channel, ASKS[name]!.film ? CHANNEL : "series/basics/episodes/one/pipeline.yaml"), says({ "still-prompt": plan! })));
    expect(made.failed, made.said).toBe(false);
    const [role, rule, , model] = SAID[name]!;
    for (const [what, text] of [["answer", made.said], ["estimate", made.price], ["before", made.before]] as const) {
      expect(text, what).toMatch(/⚠️ .*pipeline\.yaml: models \(line 2\): there is no kind of work "still-prompt": it is one of still-from-prompt, /);
      expect(text, what).toMatch(/This call uses |own model|the one its call names/);
    }
    if (model) expect(made.said).toContain(`This call uses ${model} for ${role}`);
    if (rule === "default") expect(made.said).toMatch(/This call uses .+: the studio's default/);
  }, 60_000);
  it("and one with nothing passed over says nothing more", async () => {
    const made = await make("a picture and no stranger", ASKS["a picture"]!, { [CHANNEL]: says({ "speech-from-text": "local:worker" }) });
    expect([made.said, made.price, made.before].join("\n")).not.toMatch(/no kind of work|This call uses/);
  });
  it("nor does a film's tool asked by a channel's name, or by one of a folder set aside", () => {
    const library = process.env.AVG_LIBRARY_ROOT!;
    mkdirSync(join(library, "harbour", "series"), { recursive: true });
    for (const params of [{ film: "harbour" }, { film: "nowhere" }, { film: "_old" }, { channel: "harbour", series: "boats", episode: "_" }, { channel: "harbour", series: "_", episode: "_" }]) {
      expect(passedOver(library, params), JSON.stringify(params)).toEqual([]);
    }
  });
  it("reads no file of a unit whose names lead out of the library, nor for its estimate", async () => {
    const library = process.env.AVG_LIBRARY_ROOT!;
    const away = mkdtempSync(join(dirname(library), "away-"));
    try {
      writeFileSync(join(away, CHANNEL), says({ stills: plan! }));
      expect(passedOver(library, { channel: `../${away.split("/").at(-1)}` })).toEqual([]);
      const strange = { ...ASKS["a picture"]!, params: { ...ASKS["a picture"]!.params, channel: `../${away.split("/").at(-1)}` } };
      // Its estimate throws, its names being no unit's: before a word of that file.
      const refused = await make("a unit away", strange).catch((error: Error) => error.message);
      expect(refused).toMatch(/^"[^"]+" is no name of a unit/);
      expect(refused).not.toContain("stills");
    } finally { rmSync(away, { recursive: true, force: true }); }
  });
  it("a picture drawn after references named by their id asks for that kind of work, and its choice", async () => {
    const library = process.env.AVG_LIBRARY_ROOT!;
    mkdirSync(join(library, "by-id/series/s/episodes/e"), { recursive: true });
    writeFileSync(join(library, "by-id", CHANNEL), says({ "still-from-references": plan!, "still-from-prompt": flux! }));
    const planned = (more: object) => checkPicture(library, { channel: "by-id", series: "s", episode: "e" }, more).plan.binding;
    expect(planned({ referenceIds: ["ferry"] })).toMatchObject({ role: "still-from-references", rule: "unit", model: plan });
    expect(planned({ referenceIds: [] })).toMatchObject({ role: "still-from-prompt", model: flux });
  });
  it("a refusal says it too", async () => {
    const made = await make("a stranger and a model gone", ASKS["a picture"]!, { [CHANNEL]: says({ stills: plan!, "still-from-prompt": "fal:someone/gone@v1" }) });
    expect(made.failed).toBe(true);
    for (const text of [made.said, made.price]) expect(text).toMatch(/there is no such model[^]*no kind of work "stills"/);
  });

  // No key is one: each has the shape of one.
  const KEY = "sk-live-1234", OTHER = "a1b2c3d4e5f6a7b8c9d0";
  const PLANTED: Record<string, Record<string, string>> = {
    "a kind of work": { [CHANNEL]: says({ [KEY]: flux!, [OTHER]: flux! }) }, "a model": { [CHANNEL]: says({ [still]: `fal:${KEY}`, "speech-from-text": OTHER, "words-timed": `local:${OTHER}` }) },
    "an alias": { [CHANNEL]: `models:\n  ${still}: *${KEY}\n` }, "a tag": { [CHANNEL]: `models:\n  ${still}: !${KEY} x\n` }, "an anchor and a comment": { [CHANNEL]: `# ${OTHER}\na: &${KEY} [\n` },
    "the older key": { [CHANNEL]: `image:\n  provider: ${KEY}\n` }, "the older key, of the plan": { [CHANNEL]: `image:\n  provider: openai-codex/${OTHER}\n` }, "the older key, no text": { [CHANNEL]: `image:\n  provider: [${KEY}]\n` },
    "a pipeline's name": { [CHANNEL]: `pipeline: ${KEY}\n` }, "a bad pipeline's name": { [CHANNEL]: `pipeline: "${KEY} ${OTHER}"\n` },
    "a manifest": { [CHANNEL]: "pipeline: ours\n", "pipelines/ours.yaml": `pipeline:\n  id: ours\n  extends: { pipeline: ${KEY} }\n  models: { ${OTHER}: x, ${still}: ${KEY} }\n` },
    "a manifest that does not parse": { [CHANNEL]: "pipeline: ours\n", "pipelines/ours.yaml": `pipeline:\n  id: ours\n  models: *${KEY}\n` },
    "a workflow": { "comfyui/workflows/mine.json": JSON.stringify({ kind: KEY, inputs: { [OTHER]: { type: KEY } }, outputs: { [KEY]: OTHER }, prompt: { [KEY]: { class_type: OTHER, inputs: { a: `{{${KEY}}}` } } } }), [CHANNEL]: says({ [still]: "comfyui:mine" }) },
  };
  it.each(Object.keys(PLANTED))("what has a key's shape is in no answer, estimate, read, record, journal or log: as %s", async (where) => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((on) => vi.spyOn(console, on).mockImplementation((...args) => { logged.push(args.map(String).join(" ")); }));
    const streams = [process.stdout, process.stderr].map((stream) => vi.spyOn(stream, "write").mockImplementation(((text: unknown) => { logged.push(String(text)); return true; }) as never));
    try {
      for (const name of ["a picture", "a line", "words timed by ElevenLabs", "a motion", "a clip, H3"]) {
        const made = await make(`${name} planted ${where}`, ASKS[name]!, {}, undefined, (channel) => {
          for (const [file, text] of Object.entries(PLANTED[where]!)) { mkdirSync(dirname(join(channel, file)), { recursive: true }); writeFileSync(join(channel, file), text); }
        });
        const channel = `${name} planted ${where}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const library = process.env.AVG_LIBRARY_ROOT!;
        const lists = await Promise.all([still, "speech-from-text", "words-timed"].map((role) => readModels(library, { channel, series: "basics", episode: "one", role }).catch((e: Error) => e.message)));
        const files = readdirSync(made.dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
        const all = { said: made.said, price: made.price, before: made.before, lists, files, logged };
        for (const key of [KEY, OTHER]) for (const [what, held] of Object.entries(all)) expect(JSON.stringify(held).includes(key), `${name}, ${what}`).toBe(false);
      }
    } finally { for (const spy of [...spies, ...streams]) spy.mockRestore(); }
  }, 60_000);

  it("another model asked of ElevenLabs is what the record says", async () => {
    const { dir } = await make("flash", ASKS["a line by ElevenLabs, another model"]!);
    expect(bindingsIn(dir)[0]!.binding).toMatchObject({ rule: "call", from: "model", provider: "elevenlabs", model: "elevenlabs:eleven_flash_v2_5", declared: false, note: expect.stringContaining("eleven_v3") });
  });

  const PAID = Object.keys(SAID).filter((name) => !ASKS[name]!.film && /^(pva_generate_(image|minimax|flux3|wan|avatar|model|motion)|pva_rig_model)/.test(ASKS[name]!.tool) && ASKS[name]!.tool !== "pva_generate_images").concat("a line by ElevenLabs", "words timed by ElevenLabs", "a place, posed");
  it.each(PAID)("%s, refused by its provider: the line that closes its money says which model failed", async (name) => {
    const made = await withFailing(async () => Response.json({ detail: "no" }, { status: 422 }), () => make(`${name} failing`, ASKS[name]!));
    expect(made.failed, made.said).toBe(true);
    const [role, rule] = SAID[name]!;
    expect(made.closed.length).toBeGreaterThan(0);
    for (const line of made.closed) expect(line.binding, JSON.stringify(line)).toMatchObject({ role, rule });
  }, 60_000);
  it("so does the line of a call given up while it ran", async () => {
    const stop = new AbortController();
    const made = await withFailing((_url, init) => new Promise((_resolve, reject) => { init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); setTimeout(() => stop.abort(), 20); }), () => make("a picture given up", ASKS["a picture"]!, {}, stop.signal));
    expect(made.failed).toBe(true);
    expect(made.closed).toMatchObject([{ type: "spend-settled", binding: { role: still, model: flux } }]);
  });

  it("a film that chose a refined splat still waits for the operator", async () => {
    const made = await make("a refined film", { ...ASKS["a place, a refined splat"]!, params: { location: "yard", set: "a" } }, {});
    expect(made.failed).toBe(true);
    const chosen = await make("a film of refined splats", { ...ASKS["a place, a refined splat"]!, first: [...ASKS["a place, a refined splat"]!.first!.slice(0, 1), { ...ASKS["a place, a refined splat"]!.first![1]!, params: { location: "yard", set: "a", quality: "draft" } }], params: { location: "yard", set: "a" } }, { [CHANNEL]: says({ "place-as-splat": "atlas:posedImages2Splats.refined" }) });
    expect([chosen.failed, chosen.sent]).toEqual([true, []]);
    expect(chosen.said).toContain("needs the operator's go-ahead");
  }, 60_000);

  it("a key that is not set refuses, saying who else would do the work, and asks none of them", async () => {
    for (const [key, name, other] of [["FAL_KEY", "a picture", plan!], ["FAL_KEY", "a motion", null], ["ELEVENLABS_API_KEY", "a line by ElevenLabs", "local:worker"], ["ELEVENLABS_API_KEY", "words timed by ElevenLabs", "local:worker"]] as const) {
      const saved = process.env[key];
      delete process.env[key];
      try {
        const made = await make(`${name} with no ${key}`, ASKS[name]!);
        expect([made.failed, made.sent], name).toEqual([true, []]);
        expect(made.said).toContain(key);
        if (other) expect(made.said).toMatch(new RegExp(`these would do the work: .*${other.replaceAll(".", "\\.")}`));
      } finally {
        process.env[key] = saved;
      }
    }
  }, 60_000);
});

describe("what a voice worker's answer says of its model", () => {
  const binding = { role: "speech-from-text", rule: "default", provider: "local", declared: false, note: WORKERS[0]!.note, where: ["this-machine"] } as const;
  const held = (said: Parameters<typeof heldBy>[2]) => { const { model, declared, note } = heldBy("/nowhere", binding as never, said); return [model, declared, note]; };
  const local = gatherModels("/nowhere", { provider: "local" }).models;

  const loaded = (repository: string, revision: string | undefined, verified = true) => ({ repository, revision: revision ?? null, verified });

  it("is the checkpoint whose files it loaded, wherever they were", () => {
    for (const { id, runs } of local) {
      expect(held({ source: loaded(runs.name, runs.version) })).toEqual([id, true, undefined]);
      expect(held({ source: loaded(runs.name, runs.version), folder: "/models/any-name" })).toEqual([id, true, undefined]);
    }
    // What is not known of the unit's pipeline is no less so once the worker has said its model.
    const [{ runs }] = local as [typeof local[number]];
    expect(heldBy("/nowhere", { ...binding, note: `${WORKERS[0]!.note}; there is no pipeline "gone"` } as never, { source: loaded(runs.name, runs.version) }).note).toBe('there is no pipeline "gone"');
  });
  it("and never one told by the folder, or by a download record nobody checked", () => {
    const [{ runs }] = local as [typeof local[number]];
    const folder = "/models/qwen3-tts-1.7b-customvoice-8bit";
    expect(held({ folder })).toEqual([undefined, false, "the voice worker does not say which checkpoint it loaded from qwen3-tts-1.7b-customvoice-8bit: update it and start it again to have it said"]);
    expect(held({ folder, source: loaded("someone/before", "r0", false) })).toEqual([undefined, false,
      "the files the voice worker loaded from qwen3-tts-1.7b-customvoice-8bit are not those of a checkpoint in its catalogue (their download record says someone/before@r0), so this proves no model: install the catalogue's again to have it said"]);
    for (const source of [loaded(runs.name, runs.version, false), { repository: null, revision: null, verified: false }]) expect(held({ folder, source }).slice(0, 2)).toEqual([undefined, false]);
    // The worker's catalogue is of another day than the studio's.
    expect(held({ source: loaded(runs.name, "another-revision") })).toEqual([undefined, false, `the voice worker loaded ${runs.name}@another-revision, which no profile declares`]);
  });
  it("or that it is not known, and why", () => {
    for (const said of [{}, { source: null }]) expect(held(said)).toEqual([undefined, false, "the voice worker does not say which checkpoint it loaded: update it and start it again to have it said"]);
    expect(held({ source: null, fake: true })).toEqual([undefined, false, "the voice worker is in fake mode: no model spoke"]);
    expect(held({ used: "someone/an-aligner" })).toEqual([undefined, false, "the voice worker says it used an-aligner, which no profile declares"]);
  });
});

describe("a name that a file gives", () => {
  it("is said back for every model there is, so that no model's own name is taken for a key", () => {
    expect(gatherModels("/nowhere").models.map(({ id }) => id).filter((id) => !nameable(id, "model"))).toEqual([]);
  });
});

describe("the modules that import each other", () => {
  it("a choice of a model loads no tool: a command that asks for one alone does not wait for them all", () => {
    const src = join(dirname(createRequire(import.meta.url).resolve("../package.json")), "src");
    /** What a module loads that a tool is written with, through those of this workspace it imports by value. */
    const loads = (file: string, seen = new Set<string>()): string[] => {
      if (seen.has(file)) return [];
      seen.add(file);
      const from = [...readFileSync(join(src, file), "utf-8").matchAll(/^(?:import|export) (?!type )[^;]*? from "([^"]+)"/gm)].map(([, name]) => name!);
      return from.flatMap((name) => (name.startsWith("./") ? loads(name.slice(2).replace(/\.js$/, ".ts"), seen) : /^(typebox|@earendil-works\/)/.test(name) ? [`${file}: ${name}`] : []));
    };
    expect(loads("model-choice.ts")).toEqual([]);
    expect(loads("model-window.ts")).not.toEqual([]);
  });
  it("load whichever is first, so that a host may start from any", async () => {
    const src = join(dirname(createRequire(import.meta.url).resolve("../package.json")), "src");
    const near = readdirSync(src).filter((file) => file.endsWith(".ts") && /from "\.\/(?:model-choice|model-list|model-runs|speech-model|image-provider)\.js"/.test(readFileSync(join(src, file), "utf-8")));
    expect(near.length).toBeGreaterThan(12);
    // A function in the circle is there early for some loaders and not for others (the gateway's tests load these with one that is not): so by the source.
    expect(readFileSync(join(src, "model-runs.ts"), "utf-8")).not.toMatch(/from "\.\.?\//);
    for (const file of near) expect(readFileSync(join(src, file), "utf-8"), file).not.toMatch(/export (?:const|function) (?:falId|runsOnly|drawsHere)\b|\b(?:falId|runsOnly|drawsHere)\b[^;]*from "\.\/(?!model-runs)/);
    for (const file of near) {
      vi.resetModules();
      await expect(import(`../src/${file.replace(/\.ts$/, ".js")}`), file).resolves.toBeDefined();
    }
  }, 120_000);
});

describe("what is chosen by default", () => {
  const { models } = gatherModels("/nowhere");

  it("is said for every kind of work, and does it, by the tools that follow it", () => {
    expect(Object.keys(MODEL_DEFAULTS)).toEqual(MODEL_ROLES.map((role) => role.id));
    for (const [role, model] of Object.entries(MODEL_DEFAULTS)) {
      const following = Object.entries(TOOL_ROLES).filter(([, { asks, picks }]) => picks?.how === "choice" && Object.values(asks).some((ask) => ask.role === role));
      if (model === null) {
        expect(() => modelFor("/nowhere", { role })).toThrow(/no model is chosen/);
        continue;
      }
      expect(following.length, `${role} has a default that no tool follows`).toBeGreaterThan(0);
      for (const [tool, { picks }] of following) expect(chooseModel({ role, choices: [{ rule: "default", model }], models, runs: (picks as unknown as { runs: never }).runs }).refused, `${tool}, ${role}`).toBeUndefined();
    }
  });

  it("and what a built-in pipeline says in its place does its work too", () => {
    const folder = join(dirname(createRequire(import.meta.url).resolve("@studio/pipelines/package.json")), "pipelines");
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".yaml"))) {
      const { models: said, problems } = modelsIn((load(readFileSync(join(folder, file), "utf-8")) as { pipeline: unknown }).pipeline);
      expect(problems, file).toEqual([]);
      for (const [role, model] of Object.entries(said)) expect(chooseModel({ role, choices: [{ rule: "pipeline", model }], models }).refused, `${file} ${role}`).toBeUndefined();
    }
  });
});

describe("a window's read of a unit's choice", () => {
  let root: string;
  const saved = { ...process.env };
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "pva-window-"));
    for (const [path, body] of Object.entries({
      "tides/pipeline.yaml": says({ "still-from-prompt": plan!, "clip-from-first-frame": LOOP, "speech-from-text": "fal:gone@v1" }),
      "tides/series/basics/episodes/one/pipeline.yaml": says({ "still-from-prompt": "comfyui:z-image-turbo" }),
      "a-film/film.yaml": "title: A film\n", "a-film/scenes/010/pipeline.yaml": says({ "still-from-prompt": flux }), "a-film/scenes/010/shots/020/shot.yaml": "title: A shot\n",
    })) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); }
    Object.assign(process.env, { FAL_KEY: "a-key-for-tests" });
    for (const name of ["ELEVENLABS_API_KEY", "AVG_COMFYUI_URL", "AVG_COMFYUI_CONFIG"]) delete process.env[name];
  });
  afterAll(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  });
  const read = async (role: string, unit: { channel: string; series?: string; episode?: string }) => {
    const list: ModelList = await readModels(root, { role, ...unit });
    expect(validateModelProfile("ModelList", list)).toEqual([]);
    expect(validateModelProfile("ModelChoice", list.choice)).toEqual([]);
    return list.choice!;
  };
  const EPISODE = { channel: "tides", series: "basics", episode: "one" };

  it("says the model, by whose choice, whether it can be used, and what else would do", async () => {
    const channel = await read("still-from-prompt", { channel: "tides" });
    expect(channel.binding).toMatchObject({ rule: "unit", from: "tides/pipeline.yaml", model: plan });
    expect([channel.usable, channel.refused]).toEqual([null, null]);
    expect(channel.wouldDo).toContainEqual({ model: flux, usable: true });
    expect(channel.wouldDo.find((one) => one.model === "comfyui:z-image-turbo")).toMatchObject({ usable: false, why: expect.stringContaining("AVG_COMFYUI_URL") });
    expect(channel.wouldDo.map((one) => one.model)).not.toContain(plan);
    expect(channel.tools.every((tool) => tool.uses === (tool.tool !== "pva_comfyui_run"))).toBe(true);
  });

  it("for a series' episode as for a film's shot, each by what is nearest to it", async () => {
    expect((await read("still-from-prompt", EPISODE)).binding).toMatchObject({ from: "tides/series/basics/episodes/one/pipeline.yaml", model: "comfyui:z-image-turbo" });
    expect((await read("still-from-prompt", { channel: "a-film", series: "010", episode: "020" })).binding).toMatchObject({ from: "a-film/scenes/010/pipeline.yaml", model: flux });
    expect((await read("still-from-prompt", { channel: "a-film", series: "_", episode: "_" })).binding).toMatchObject({ rule: "default", model: flux });
  });

  it("says on what a tool's use of the choice depends, where it may still refuse", async () => {
    for (const [name, role, model, needs] of [["eleven", "speech-from-text", "elevenlabs:text-to-speech", /voiceId/], ["comfy", "speech-from-text", "comfyui:speech/speaker", /speaker/], ["sampled", "speech-like-a-sample", "comfyui:speech/clone", /referenceAudioPath/], ["refined", "place-as-splat", "atlas:posedImages2Splats.refined", /approvedBy/]] as const) {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "pipeline.yaml"), says({ [role]: model }));
      const tool = (await read(role, { channel: name })).tools[0]!;
      expect([tool.uses, needs.test(tool.said)], tool.said).toEqual([null, true]);
    }
    const enrolled = (await read("speech-like-a-transcribed-sample", { channel: "a-film" })).tools[0]!;
    expect([enrolled.uses, enrolled.said.includes("clone:")]).toEqual([null, true]);
    mkdirSync(join(root, "lost"));
    writeFileSync(join(root, "lost", "pipeline.yaml"), "pipeline: gone\n");
    mkdirSync(join(root, "lost/series/s/episodes/e"), { recursive: true });
    expect((await read("still-from-prompt", { channel: "lost", series: "s", episode: "e" })).binding!.note).toContain("gone");
  });

  it("never shows a choice as if a tool that does not follow it did", async () => {
    const pictures = await read("still-from-prompt", EPISODE);
    expect(pictures.tools.find((tool) => tool.tool === "pva_generate_image")).toMatchObject({ uses: false, said: expect.stringContaining("refuses the one chosen") });
    const clips = await read("clip-from-first-frame", EPISODE);
    expect(clips.binding).toMatchObject({ model: LOOP });
    expect(clips.tools.map((tool) => [tool.tool, tool.uses])).toEqual(expect.arrayContaining([[H3, false], [FLUX, false], [WAN, false], ["pva_comfyui_run", false]]));
    expect(clips.tools.find((tool) => tool.tool === H3)!.said).toContain("one model's own tool and always uses that one, whatever is chosen");
  });

  it("says why nothing is chosen, or why what is cannot be", async () => {
    expect(await read("speech-from-text", { channel: "tides" })).toMatchObject({ binding: null, refused: { code: "not-found", model: "fal:gone@v1", from: "tides/pipeline.yaml" } });
    const none = await read("music-from-words", EPISODE);
    expect([none.binding, none.refused!.code]).toEqual([null, "none"]);
    expect(none.wouldDo.map((one) => one.model)).toContain("comfyui:ace-step-v1-music");
  });

  it("is in the tool's words too, before the list, and refuses a unit that is not there", async () => {
    const text = describeModels(await readModels(root, { role: "still-from-prompt", channel: "tides" }));
    expect(text.split("\n")[0]).toBe("In tides, still-from-prompt is done by codex:gpt-6.1-sol: the unit says so (tides/pipeline.yaml).");
    await expect(readModels(root, { role: "still-from-prompt", channel: "tides", series: "bassics" })).rejects.toThrow(/there is no tides\/bassics/);
    expect((await readModels(root, { channel: "tides" })).choice).toBeUndefined();
  });
});

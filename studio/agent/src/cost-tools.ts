// ---------------------------------------------------------------------------
// pva_estimate_cost: what a call would cost, asked before it is made (ADR-0086)
// ---------------------------------------------------------------------------
// A person who chooses a picture's model in the application, or a clip's
// length, wants the price before the spending. This tool is given a tool's
// name and its parameters and answers one of four things:
//
//   priced            what the ledger would reserve: an amount, a currency, a basis
//   nothing           no call of it is paid
//   not known         with the reason
//   would be refused  with the tool's own sentence
//
// What the tool refuses from its parameters alone is refused here by the same
// functions (checkPicture, checkSpeech, checkRig…). What it finds later is
// not looked at: a file that is missing, a key, room in the budget.
//
// It reserves nothing, writes nothing and calls no provider. It holds no price
// of its own: every amount comes from the function the paid tool itself hands
// to `paidCall` (planImage, h3Price, avatarPrice…; `price` of an integration's
// tool), and the ledger tests hold the two to each other.
//
// Every tool written here is in one of the three tables below, so that a new
// one is a decision and not a guess (cost-tools.test.ts); a tool in none, and
// an integration's tool with no `price`, is answered "not known", never "free".
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { H3_MAX_LIP_SYNC, type H3MaxLipSyncResolution, type TripoTexture } from "@av/fal-media";
import type { Integration, PriceRequest } from "@av/integration";
import { findMachine, isRented, LOCAL } from "@av/machines";
import { formatMoney } from "@studio/contracts/src/budget.mjs";
import type { CostEstimate, EstimatedCall, RefusedPart } from "@studio/contracts/src/cost-estimate.mjs";
import { voiceCleaner } from "./audio-tools.js";
import { AVATAR_SPEECH_TOOL, avatarAudioProblem, avatarModel, avatarPrice, avatarSound, checkAvatar } from "./avatar-tools.js";
import { checkRentedSpeech, checkSpeech, checkSpeechPlace, h3Model, h3Price, SPEECH_PROVIDERS, speechMachine, type SpeechAsk } from "./capability-tools.js";
import { COMFYUI_PROVIDER } from "./comfyui-speech.js";
import { ELEVENLABS_PROVIDER, elevenLabsSpeechPrice } from "./elevenlabs-speech.js";
import { chooseExecutor } from "./executors.js";
import { checkBatch, checkPicture, type PictureAsk } from "./image-request.js";
import { FLUX3_MAX_TOOL, flux3Model } from "./flux3-max-tools.js";
import { integrationPrice } from "./integration-host.js";
import { studioMachines } from "./machines.js";
import { LOCATION_ROLES, placeModelOf } from "./location-tools.js";
import { checkModel, MODEL_TOOL, modelMaker, modelPrice } from "./model-tools.js";
import { checkClipName, MOTION_TOOL, motionModel, motionPrice } from "./motion-tools.js";
import { DEFAULT_QWEN_SIZE, QWEN_RENTED_PROVIDER, qwenPins, type QwenSize } from "./qwen-rented.js";
import { unitOf as unitNamed } from "./model-choice.js";
import { alignerFor, elevenLabsSpeaks, speakerFor, spokenBy, type VoiceAsk } from "./speech-model.js";
import { checkRig, RIG_TOOL, rigEngine, rigPrice, type RigAsk } from "./rig-tools.js";
import { includedProfile, type PricedCall } from "./spend.js";
import { guardEpisodePath } from "./trust-guards.js";
import { episodeOf, workspaceOf, type WorkspaceParams } from "./workspace-target.js";

export const ESTIMATE_COST_TOOL = "pva_estimate_cost";

/** The answer without the tool's name, which estimateCost adds. */
type Unnamed<T> = T extends unknown ? Omit<T, "tool"> : never;
type Found = Unnamed<CostEstimate>;

type Params = Record<string, unknown>;
type Pricer = (params: any, libraryRoot: string, signal?: AbortSignal) => Found | Promise<Found>;

const nothing = (reason: string): Found => ({ answer: "nothing", reason, calls: [] });
const notKnown = (reason: string, calls: EstimatedCall[] = []): Found => ({ answer: "not-known", reason, calls });

/** What the calls say of their prices, each once. */
const notesOf = (calls: readonly EstimatedCall[]): string[] => [...new Set(calls.flatMap((c) => (c.note ? [c.note] : [])))];

/** What these calls would reserve together: each is its own reservation, as the tool makes them. */
export function costOf(calls: readonly PricedCall[]): Found {
  const seen = calls.map(({ capability, provider, model, estimate }): EstimatedCall => ({
    capability, provider, model,
    ...(estimate === "included" ? { profile: includedProfile(model), amount: { currency: "USD", micros: 0 } }
      : { profile: estimate.profile, amount: estimate.priced ? estimate.estimate : null, ...(estimate.note ? { note: estimate.note } : {}) }),
  }));
  const unpriced = [...new Set(seen.filter((c) => c.amount === null).map((c) => c.model))];
  if (unpriced.length > 0) {
    const why = notesOf(seen.filter((c) => c.amount === null));
    return notKnown(`the studio has no price for ${unpriced.join(", ")}${why.length > 0 ? ` (${why.join("; ")})` : ""}: under a budget the call is refused, and with none it is recorded as unpriced. The provider's own page says what it charges`, seen);
  }
  const paid = calls.flatMap((c) => (c.estimate === "included" ? [] : [c.estimate.estimate]));
  if (paid.length === 0) return { answer: "nothing", reason: "the operator's subscription covers it: it is recorded at zero and held to no budget", calls: seen };
  const currency = paid[0]!.currency;
  if (paid.some((m) => m.currency !== currency)) return notKnown("its calls are priced in different currencies: each is listed", seen);
  return { answer: "priced", amount: { currency, micros: paid.reduce((sum, m) => sum + m.micros, 0) }, basis: "estimate", calls: seen };
}

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const HERE = "it runs on this machine and calls no paid service";
const rentedReason = (machine: string, how = "call the tool without approvedUsd: it starts nothing and answers with its own estimate and the cap to approve") =>
  `it would run on ${machine}, a rented machine paid by the hour: ${how}`;
const unitOf = (p: Params) => (typeof p.channel === "string" ? { channel: p.channel, ...(typeof p.series === "string" ? { series: p.series } : {}) } : undefined);

/** A tool that is free here and on the operator's machines, and paid only where the call or a setting names a rented one. */
const unlessRented = (...jobs: string[]): Pricer => (p, root) => {
  const asked = p.machine ?? p.host ?? p.executor;
  const named = jobs.map((job) => chooseExecutor(root, job, asked, unitOf(p)).executor).find((name) => name !== undefined);
  const machine = named !== undefined && named !== LOCAL ? findMachine(studioMachines(root), named) : undefined;
  // A render may name another host than a machine of the file (render-hosts.json, a tailnet peer): only there is an unknown name not a refusal.
  if (named !== undefined && named !== LOCAL && !machine && !jobs.includes("render")) throw new Error(`there is no machine "${named}" in the library's machines file`);
  if (machine && isRented(machine)) return notKnown(rentedReason(machine.name));
  return nothing(named === undefined || named === LOCAL ? HERE : `it runs on ${named}, the operator's own machine, and calls no paid service`);
};

/** Tools with a price, or with one for some of what they can be asked. */
export const PRICED_TOOLS: Readonly<Record<string, Pricer>> = {
  // Each of several results is a call of its own (ADR-0106).
  pva_generate_image: ({ count = 1, ...p }: WorkspaceParams & PictureAsk & { count?: number }, root) => costOf(Array<PricedCall>(count).fill(checkPicture(root, p, p).plan.call)),
  // As the tool draws a batch: a repeated sceneId refuses it whole, and one picture refused leaves the others.
  pva_generate_images: ({ images, ...unit }: WorkspaceParams & { images?: PictureAsk[] }, root) => {
    if (!images?.length) return notKnown("each picture has its own price: say images");
    checkBatch(images);
    const calls: PricedCall[] = [];
    const refused: RefusedPart[] = [];
    images.forEach((image, index) => {
      try {
        calls.push(checkPicture(root, unit, image).plan.call);
      } catch (e) {
        refused.push({ index, ...(image.sceneId ? { sceneId: image.sceneId } : {}), reason: sentence(e) });
      }
    });
    if (calls.length === 0) return { answer: "would-be-refused", reason: `every picture of it: ${refused.map((r) => r.reason).join("; ")}`, calls: [], refused };
    return { ...costOf(calls), ...(refused.length > 0 ? { refused } : {}) };
  },
  pva_generate_minimax_h3_video: (p: Parameters<typeof h3Price>[0] & Partial<WorkspaceParams> & { lastFramePath?: string }, root) => {
    const { call } = h3Price(p);
    h3Model(root, p);
    return costOf([call]);
  },
  [AVATAR_SPEECH_TOOL]: async (p: WorkspaceParams & { shotId?: string; audioPath?: string; likenessConsentPath?: string; resolution?: H3MaxLipSyncResolution }, root, signal) => {
    checkAvatar(p);
    avatarModel(root, p);
    if (p.series === undefined || p.episode === undefined || p.audioPath === undefined) return notKnown("it is priced by the second of the audio the person says: name the episode and audioPath");
    const audio = await guardEpisodePath(root, p.channel, p.series, p.episode, p.audioPath);
    if (!audio.allowed) throw new Error(audio.reason ?? `Audio path rejected: ${p.audioPath}`);
    if (!existsSync(audio.resolved!)) return notKnown(`it is priced by the second of the audio the person says, and there is no ${p.audioPath} yet`);
    const { seconds: durationSeconds } = await avatarSound(audio.resolved!, signal);
    const problem = avatarAudioProblem(durationSeconds);
    if (problem) throw new Error(`${p.audioPath}: ${problem}`);
    return costOf([avatarPrice(p.resolution ?? H3_MAX_LIP_SYNC.defaultResolution, durationSeconds)]);
  },
  [MODEL_TOOL]: (p: { modelId?: string; texture?: TripoTexture; faceLimit?: number; detailedGeometry?: boolean; quad?: boolean } & Partial<WorkspaceParams>, root) => {
    checkModel(p);
    modelMaker(root, p);
    return costOf([modelPrice(p)]);
  },
  [RIG_TOOL]: (p: RigAsk & Partial<WorkspaceParams>, root) => {
    const { engine } = rigEngine(root, p);
    checkRig(p, engine);
    return costOf([rigPrice(engine)]);
  },
  [MOTION_TOOL]: (p: { name?: string } & Partial<WorkspaceParams>, root) => {
    motionModel(root, p);
    if (p.name !== undefined) checkClipName(p.name);
    return costOf([motionPrice()]);
  },
  pva_synthesize_speech: (p: SpeechAsk & Partial<WorkspaceParams> & { provider?: string; model?: string }, root) => {
    let speaker = speakerFor(root, unitNamed(p), p);
    const { provider } = speaker;
    checkSpeechPlace(p, provider);
    if (provider === QWEN_RENTED_PROVIDER || (provider === COMFYUI_PROVIDER && p.machine !== undefined)) {
      if (p.channel === undefined) return notKnown("where it is spoken is the channel's or series' setting: name the unit");
      const machine = speechMachine(root, { channel: p.channel, ...(p.series !== undefined ? { series: p.series } : {}) }, p.machine, provider);
      if (machine && isRented(machine)) {
        checkRentedSpeech(p);
        const pins = qwenPins((p.modelSize as QwenSize | undefined) ?? DEFAULT_QWEN_SIZE);
        for (const line of (p.lines ?? [p]) as VoiceAsk[]) spokenBy(root, unitNamed(p), line, speaker, pins[line.referenceAudioPath === undefined ? "voice" : "clone"].split("@")[0]);
        return notKnown(rentedReason(machine.name));
      }
      if (provider === QWEN_RENTED_PROVIDER) speaker = speakerFor(root, unitNamed(p), { ...p, provider: SPEECH_PROVIDERS[0] });
    }
    checkSpeech(p, provider === QWEN_RENTED_PROVIDER ? SPEECH_PROVIDERS[0] : provider);
    spokenBy(root, unitNamed(p), p, speaker);
    if (provider === ELEVENLABS_PROVIDER) {
      if (p.source !== undefined) episodeOf(workspaceOf(root, p as WorkspaceParams), "speech with ElevenLabs");
      return p.text === undefined ? notKnown("it is priced by the character: say the text") : costOf([elevenLabsSpeechPrice(p.text, elevenLabsSpeaks(p, speaker))]);
    }
    return nothing(provider === COMFYUI_PROVIDER ? "it runs on the operator's own ComfyUI server" : "it runs on this machine, in the local voice worker");
  },
  pva_align_take: (p: { provider?: string } & Partial<WorkspaceParams>, root) => alignerFor(root, unitNamed(p), p.provider).provider === ELEVENLABS_PROVIDER
    ? notKnown("ElevenLabs is paid by the minute of the take, which the tool measures when it aligns it. The other providers are free")
    : nothing(HERE),
  pva_blender_render: unlessRented("blender"),
  pva_make_face: unlessRented("blender"),
  pva_rig_sheet: unlessRented("blender"),
  pva_rig_shot: unlessRented("blender"),
  pva_stage_shot: unlessRented("blender"),
  pva_comfyui_run: unlessRented("comfyui"),
  pva_compose_video: unlessRented("render"),
};

/** Tools that can be paid and whose price this tool cannot say, with the reason. */
export const UNKNOWN_COST_TOOLS: Readonly<Record<string, string>> = {
  pva_generate_flux3_max_video: "it is reserved at the price fal gives this account when the clip is made, and asking for that price is a call to fal",
  pva_location_set: "World Labs is paid by what the set has to make, which the tool works out from the pictures it is given",
  pva_location_views: "World Labs is paid by the views asked of a set that is there: the tool works it out from the set",
  pva_location_splat: "World Labs is paid by the splat's quality and by what the set already has: the tool works it out from the set",
  pva_location_mesh: "World Labs is paid by what the set already has: the tool works it out from the set",
  pva_compose_videos: "it runs on a rented machine, paid by the hour: call it with estimateOnly, which starts nothing",
  pva_run_job: "a declared job is free here and on the operator's machines, and paid by the hour on a rented one: call it with action \"plan\", which runs nothing and lists every place with its time and cost",
  pva_run_stage: "a stage costs what its adapter does: pva_budget_status says what is left",
  pva_run_pipeline: "a pipeline costs what its stages do: pva_budget_status says what is left",
};

/** Tools no call of which is paid. */
export const FREE_TOOLS: readonly string[] = `
  pva_add_research_source pva_analyze_audio pva_apply_style pva_approach pva_assemble_cut pva_blender_create_scene pva_blender_probe pva_budget_status pva_build_timeline
  pva_capability_status pva_cast pva_channels pva_characters pva_check_cut pva_check_episode pva_check_provenance pva_check_staleness pva_choose_generation
  pva_citations pva_claim_stage pva_clean_voice pva_comfyui_workflows pva_compare_versions pva_complete_stage pva_compose_multitrack_video pva_config
  pva_create_channel pva_create_character pva_create_episode pva_create_film pva_create_place pva_create_scene pva_create_series pva_create_shot
  pva_create_source pva_cut_effects pva_cut_frame pva_derive_media pva_diagnostics pva_edit_audio pva_edit_cut pva_episode_detail
  pva_episode_sections pva_episodes pva_estimate_cost pva_extend_episode pva_face_timeline pva_fetch_media pva_film pva_find_by_meaning pva_find_similar_media
  pva_footage pva_gather_context pva_health
  pva_index_media_meaning pva_ingest_footage pva_init_spec pva_inspect_media pva_journal pva_kept_versions pva_layout_sheet pva_list_models pva_list_skills pva_load_skill pva_location_sets
  pva_mapillary pva_music pva_music_check pva_music_render pva_pick_different_media pva_places pva_plan_free_space pva_plan_rerun pva_poly_haven pva_probe_media
  pva_propose_reference pva_record_sheet_reading pva_reference_pictures pva_register_take pva_release_model pva_render_cut pva_render_sections pva_render_terminal
  pva_render_vector_animation pva_report_issue pva_request_approval pva_research_sources pva_retarget_clip pva_reuse_local_media pva_rpc_health
  pva_save_reference_picture pva_save_style pva_search_local_media pva_search_media pva_search_reference_pictures pva_series pva_set_approach pva_set_style
  pva_snapshot pva_sources pva_stitch_video_clips pva_stock_clips pva_style pva_styles
  pva_synthesize_nonverbal_audio pva_synthesize_sound pva_update_character pva_update_place pva_update_unit pva_upgrade_spec pva_use_places pva_verify_take pva_version
  pva_voices pva_write_narration_manifest
`.trim().split(/\s+/);

interface ToolDefinition { name: string; parameters?: unknown }

/** Pi's API as every tool registers through it, keeping each definition: what an estimate checks a call's parameters against. */
export function noteDefinitions(pi: ExtensionAPI, definitions: Map<string, ToolDefinition>): ExtensionAPI {
  return new Proxy(pi, {
    get(target, key, receiver) {
      if (key === "registerTool") {
        return (tool: ToolDefinition) => {
          definitions.set(tool.name, tool);
          return (target.registerTool as (tool: unknown) => unknown)(tool);
        };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * The parameters as the tool would take them, with the default of an input it
 * requires. A name it has not is a question nobody can answer; a value its
 * schema does not take is a refusal. What is missing is let through: a price
 * can be asked before the prompt is written.
 */
function checkedParams(tool: ToolDefinition, params: Params): Params {
  const schema = (tool.parameters ?? {}) as { properties?: Record<string, { default?: unknown }>; required?: string[] };
  const errors = [...Value.Errors(schema as never, params)].filter((e) => e.keyword !== "required");
  if (errors.length > 0) throw new Error(errors.map((e) => `${e.instancePath.slice(1).replaceAll("/", ".") || "params"} ${e.message}`).join("; "));
  const defaults = (schema.required ?? []).filter((name) => schema.properties?.[name]?.default !== undefined).map((name) => [name, schema.properties![name]!.default]);
  return { ...Object.fromEntries(defaults), ...params };
}

export interface EstimateDeps {
  definitions: ReadonlyMap<string, ToolDefinition>;
  integrations: readonly Integration[];
  libraryRoot: string;
  /** Ends what an estimate waits for (a sound measured); the estimate is then thrown as stopped, and not answered. */
  signal?: AbortSignal;
}

/** What calling `name` with `params` would reserve. Throws only on a tool, or an input, that is not there. */
export async function estimateCost(name: string, params: Params, deps: EstimateDeps): Promise<CostEstimate> {
  const definition = deps.definitions.get(name);
  if (!definition) throw new Error(`there is no tool "${name}"`);
  const known = (definition.parameters as { properties?: object } | undefined)?.properties ?? {};
  const unknown = Object.keys(params).filter((input) => !Object.hasOwn(known, input));
  if (unknown.length > 0) throw new Error(`${name} has no input ${unknown.join(", ")}`);
  let found: Found;
  try {
    found = await priceOf(name, checkedParams(definition, params), deps);
  } catch (e) {
    deps.signal?.throwIfAborted();
    found = { answer: "would-be-refused", reason: sentence(e), calls: [] };
  }
  return { tool: name, ...found } as CostEstimate;
}

/** The price of a call; throws the tool's own sentence when it would refuse it. */
async function priceOf(name: string, asked: Params, deps: EstimateDeps): Promise<Found> {
  if (Object.hasOwn(PRICED_TOOLS, name)) return PRICED_TOOLS[name]!(asked, deps.libraryRoot, deps.signal);
  // What it costs is not known here, and which model it uses is: said, or why the tool would refuse it.
  if (Object.hasOwn(LOCATION_ROLES, name) && (typeof asked.film === "string" || [asked.channel, asked.series, asked.episode].every((one) => typeof one === "string"))) placeModelOf(deps.libraryRoot, name, asked as Parameters<typeof placeModelOf>[2]);
  if (name === FLUX3_MAX_TOOL) flux3Model(deps.libraryRoot, asked);
  if (name === "pva_clean_voice") voiceCleaner(deps.libraryRoot, asked);
  if (Object.hasOwn(UNKNOWN_COST_TOOLS, name)) return notKnown(UNKNOWN_COST_TOOLS[name]!);
  if (FREE_TOOLS.includes(name)) return nothing(HERE);
  const tool = deps.integrations.flatMap((i) => i.tools).find((t) => t.name === name);
  if (!tool?.price) return notKnown("the tool does not say what it costs");
  const price: PriceRequest | null = tool.price(asked);
  return price ? costOf([integrationPrice(price)]) : nothing(HERE);
}

/** The answer in one or a few lines. */
export function describeEstimate(found: CostEstimate): string {
  const { tool, calls } = found;
  const refused = (found.refused ?? []).map((r) => `\n  ${r.sceneId ?? `the picture at ${r.index}`} would be refused: ${r.reason}`).join("");
  const listed = calls.length > 1 ? calls.map((c, i) => `\n  ${i + 1}. ${c.model}: ${c.amount ? formatMoney(c.amount.micros, c.amount.currency) : "not known"}`).join("") : "";
  if (found.answer !== "priced") {
    const what = { nothing: "nothing", "not-known": "not known", "would-be-refused": "would be refused, and nothing reserved" }[found.answer];
    return `${tool}: ${what}: ${found.reason}${listed}${refused}`;
  }
  const profiles = [...new Set(calls.map((c) => c.profile))].join(", ");
  const notes = notesOf(calls).map((note) => `\n  ${note}.`).join("");
  return `${tool}: ${formatMoney(found.amount.micros, found.amount.currency)}, an estimate from the price the studio keeps for ${profiles}. It is what the ledger would reserve; nothing was reserved or spent.${notes}${listed}${refused}`;
}

export function registerCostTools(pi: ExtensionAPI, definitions: ReadonlyMap<string, ToolDefinition>, integrations: readonly Integration[]): void {
  pi.registerTool({
    name: ESTIMATE_COST_TOOL,
    label: "Estimate Cost",
    description:
      "Ask what a call of another tool would cost, before making it: what the unit's spend ledger would reserve for it (amount, currency, basis), " +
      "nothing (it is local, or the operator's subscription covers it), not known, with the reason, or that the call would be refused, in the tool's own sentence. The price is the one the tool itself reserves with. " +
      "It reads only: nothing is reserved, spent or sent to a provider. It looks at the parameters, not at whether the files and keys are there or the budget has room: pva_budget_status says that.",
    parameters: Type.Object({
      tool: Type.String({ description: "The tool that would be called, e.g. pva_generate_image" }),
      params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
        description: "The parameters it would be called with, under that tool's own names. One it does not need for its price, such as the prompt of a picture, may be left out",
      })),
    }),
    async execute(_toolCallId, params, signal) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const found = await estimateCost(params.tool, (params.params ?? {}) as Params, { definitions, integrations, libraryRoot, ...(signal ? { signal } : {}) });
      return { content: [{ type: "text" as const, text: describeEstimate(found) }], details: found };
    },
  });
}

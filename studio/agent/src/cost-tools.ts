// ---------------------------------------------------------------------------
// pva_estimate_cost: what a call would cost, asked before it is made (ADR-0086)
// ---------------------------------------------------------------------------
// A person who chooses a picture's model in the application, or a clip's
// length, wants the price before the spending. This tool is given a tool's
// name and its parameters and answers one of three things:
//
//   priced     what the ledger would reserve: an amount, a currency, a basis
//   nothing    no call of it is paid
//   not known  with the reason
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
import { formatMoney, type Money } from "@studio/contracts/src/budget.mjs";
import { AVATAR_SPEECH_TOOL, avatarAudioProblem, avatarPrice, measure } from "./avatar-tools.js";
import { h3Price, SPEECH_PROVIDERS } from "./capability-tools.js";
import { COMFYUI_PROVIDER } from "./comfyui-speech.js";
import { ELEVENLABS_PROVIDER, elevenLabsSpeechPrice } from "./elevenlabs-speech.js";
import { chooseExecutor } from "./executors.js";
import { planImage, type ImageChoice } from "./image-request.js";
import { integrationPrice } from "./integration-host.js";
import { studioMachines } from "./machines.js";
import { MODEL_TOOL, modelPrice } from "./model-tools.js";
import { MOTION_TOOL, motionPrice } from "./motion-tools.js";
import { QWEN_RENTED_PROVIDER } from "./qwen-rented.js";
import { RIG_TOOL, rigPrice, type RigEngine } from "./rig-tools.js";
import { includedProfile, type PricedCall } from "./spend.js";
import { guardEpisodePath } from "./trust-guards.js";
import { episodeOf, workspaceOf, type WorkspaceParams } from "./workspace-target.js";

export const ESTIMATE_COST_TOOL = "pva_estimate_cost";

/** One paid call the tool would make, as its reservation would read. */
export interface EstimatedCall {
  capability: string;
  provider: string;
  model: string;
  /** Where the price comes from, as the ledger names it. */
  profile: string;
  /** null: nobody knows it. */
  amount: Money | null;
}

export type CostEstimate =
  /** `basis` is the ledger's word: an estimate, settled at what the provider reports when it reports. */
  | { answer: "priced"; amount: Money; basis: "estimate"; calls: EstimatedCall[] }
  | { answer: "nothing"; reason: string; calls: EstimatedCall[] }
  | { answer: "not-known"; reason: string; calls: EstimatedCall[] };

type Params = Record<string, unknown>;
type Pricer = (params: any, libraryRoot: string) => CostEstimate | Promise<CostEstimate>;

const nothing = (reason: string): CostEstimate => ({ answer: "nothing", reason, calls: [] });
const notKnown = (reason: string, calls: EstimatedCall[] = []): CostEstimate => ({ answer: "not-known", reason, calls });

/** What these calls would reserve together: each is its own reservation, as the tool makes them. */
export function costOf(calls: readonly PricedCall[]): CostEstimate {
  const seen = calls.map(({ capability, provider, model, estimate }): EstimatedCall => ({
    capability, provider, model,
    ...(estimate === "included" ? { profile: includedProfile(model), amount: { currency: "USD", micros: 0 } }
      : { profile: estimate.profile, amount: estimate.priced ? estimate.estimate : null }),
  }));
  const unpriced = [...new Set(seen.filter((c) => c.amount === null).map((c) => c.model))];
  if (unpriced.length > 0) {
    return notKnown(`the studio has no price for ${unpriced.join(", ")}: under a budget the call is refused, and with none it is recorded as unpriced. The provider's own page says what it charges`, seen);
  }
  const paid = calls.flatMap((c) => (c.estimate === "included" ? [] : [c.estimate.estimate]));
  if (paid.length === 0) return { answer: "nothing", reason: "the operator's subscription covers it: it is recorded at zero and held to no budget", calls: seen };
  const currency = paid[0]!.currency;
  if (paid.some((m) => m.currency !== currency)) return notKnown("its calls are priced in different currencies: each is listed", seen);
  return { answer: "priced", amount: { currency, micros: paid.reduce((sum, m) => sum + m.micros, 0) }, basis: "estimate", calls: seen };
}

const HERE = "it runs on this machine and calls no paid service";
const rentedReason = (machine: string, how = "call the tool without approvedUsd: it starts nothing and answers with its own estimate and the cap to approve") =>
  `it would run on ${machine}, a rented machine paid by the hour: ${how}`;
const unitOf = (p: Params) => (typeof p.channel === "string" ? { channel: p.channel, ...(typeof p.series === "string" ? { series: p.series } : {}) } : undefined);

/** A tool that is free here and on the operator's machines, and paid only where the call or a setting names a rented one. */
const unlessRented = (...jobs: string[]): Pricer => (p, root) => {
  const asked = p.machine ?? p.host ?? p.executor;
  const named = jobs.map((job) => chooseExecutor(root, job, asked, unitOf(p)).executor).find((name) => name !== undefined);
  const machine = named !== undefined && named !== LOCAL ? findMachine(studioMachines(root), named) : undefined;
  if (machine && isRented(machine)) return notKnown(rentedReason(machine.name));
  return nothing(named === undefined || named === LOCAL ? HERE : `it runs on ${named}, the operator's own machine, and calls no paid service`);
};

/** A paid call is an episode's, or a film's level's: a source is refused here in the words the tool refuses it. */
const payer = (root: string, p: WorkspaceParams, what: string): void => {
  if (p.source !== undefined) episodeOf(workspaceOf(root, p), what);
};

const needs = (p: Params, name: string, why: string): void => {
  if (p[name] === undefined) throw new Error(`${name} is needed: ${why}`);
};

/** Tools with a price, or with one for some of what they can be asked. */
export const PRICED_TOOLS: Readonly<Record<string, Pricer>> = {
  pva_generate_image: (p: WorkspaceParams & ImageChoice, root) => costOf([planImage(root, p, p).call]),
  pva_generate_images: ({ images, ...unit }: WorkspaceParams & { images?: ImageChoice[] }, root) => {
    if (!images?.length) throw new Error("images is needed: each picture has its own price");
    return costOf(images.map((image) => planImage(root, unit, image).call));
  },
  pva_generate_minimax_h3_video: (p: { model?: string; resolution?: string; durationSeconds: number }) => {
    needs(p as unknown as Params, "durationSeconds", "the clip is priced by the second");
    return costOf([h3Price(p).call]);
  },
  [AVATAR_SPEECH_TOOL]: async (p: { channel: string; series: string; episode: string; audioPath?: string; resolution?: H3MaxLipSyncResolution }, root) => {
    if (p.audioPath === undefined) return notKnown("it is priced by the second of the audio the person says: name audioPath");
    const audio = await guardEpisodePath(root, p.channel, p.series, p.episode, p.audioPath);
    if (!audio.allowed) throw new Error(audio.reason ?? `Audio path rejected: ${p.audioPath}`);
    if (!existsSync(audio.resolved!)) return notKnown(`it is priced by the second of the audio the person says, and there is no ${p.audioPath} yet`);
    const { durationSeconds } = await measure(audio.resolved!);
    if (durationSeconds === undefined) return notKnown(`it is priced by the second, and ${p.audioPath} has no duration ffprobe can read`);
    const problem = avatarAudioProblem(durationSeconds);
    if (problem) throw new Error(`${p.audioPath}: ${problem}`);
    return costOf([avatarPrice(p.resolution ?? H3_MAX_LIP_SYNC.defaultResolution, durationSeconds)]);
  },
  [MODEL_TOOL]: (p: { texture?: TripoTexture; detailedGeometry?: boolean; quad?: boolean }) => costOf([modelPrice(p)]),
  [RIG_TOOL]: (p: { engine?: RigEngine }) => costOf([rigPrice(p.engine)]),
  [MOTION_TOOL]: () => costOf([motionPrice()]),
  pva_synthesize_speech: (p: WorkspaceParams & { provider?: string; text?: string; model?: string; machine?: string }, root) => {
    const provider = p.provider ?? SPEECH_PROVIDERS[0];
    if (provider === ELEVENLABS_PROVIDER) {
      payer(root, p, "speech with ElevenLabs");
      needs(p as unknown as Params, "text", "it is priced by the character");
      return costOf([elevenLabsSpeechPrice(p.text!, p.model)]);
    }
    if (provider === QWEN_RENTED_PROVIDER) return unlessRented("speech")(p, root);
    return nothing(provider === COMFYUI_PROVIDER ? "it runs on the operator's own ComfyUI server" : "it runs on this machine, in the local voice worker");
  },
  pva_align_take: (p: { provider?: string }) => p.provider === ELEVENLABS_PROVIDER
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
  pva_analyze_audio pva_apply_style pva_assemble_cut pva_blender_create_scene pva_blender_probe pva_budget_status pva_build_timeline
  pva_capability_status pva_cast pva_channels pva_characters pva_check_cut pva_check_episode pva_check_provenance pva_check_staleness
  pva_claim_stage pva_clean_voice pva_comfyui_workflows pva_compare_versions pva_complete_stage pva_compose_multitrack_video pva_config
  pva_create_channel pva_create_character pva_create_episode pva_create_film pva_create_scene pva_create_series pva_create_shot
  pva_create_source pva_cut_effects pva_cut_frame pva_derive_media pva_diagnostics pva_edit_audio pva_edit_cut pva_episode_detail
  pva_episodes pva_estimate_cost pva_extend_episode pva_face_timeline pva_fetch_media pva_film pva_footage pva_gather_context pva_health
  pva_ingest_footage pva_init_spec pva_inspect_media pva_journal pva_layout_sheet pva_list_skills pva_load_skill pva_location_sets
  pva_mapillary pva_music pva_music_check pva_music_render pva_plan_rerun pva_poly_haven pva_probe_media pva_propose_reference
  pva_record_sheet_reading pva_register_take pva_release_model pva_render_cut pva_render_terminal pva_render_vector_animation
  pva_report_issue pva_request_approval pva_retarget_clip pva_reuse_local_media pva_rpc_health pva_save_style pva_search_local_media
  pva_search_media pva_series pva_set_style pva_snapshot pva_sources pva_stitch_video_clips pva_stock_clips pva_style pva_styles
  pva_synthesize_nonverbal_audio pva_synthesize_sound pva_update_character pva_update_unit pva_upgrade_spec pva_verify_take pva_version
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
 * The parameters as the tool would take them: its defaults filled in, and a
 * name it has not or a value it refuses said here. What is missing is let
 * through: a price can be asked before the prompt is written, and a pricer
 * says itself what it cannot do without.
 */
function checkedParams(tool: ToolDefinition, params: Params): Params {
  const schema = (tool.parameters ?? {}) as { properties?: Record<string, { default?: unknown }> };
  const properties = schema.properties ?? {};
  const unknown = Object.keys(params).filter((name) => !(name in properties));
  if (unknown.length > 0) throw new Error(`${tool.name} has no input ${unknown.join(", ")}`);
  const errors = [...Value.Errors(schema as never, params)].filter((e) => e.keyword !== "required");
  if (errors.length > 0) throw new Error(`${tool.name} would refuse this: ${errors.map((e) => `${e.instancePath.slice(1).replaceAll("/", ".") || "params"} ${e.message}`).join("; ")}`);
  const defaults = Object.entries(properties).filter(([, p]) => p.default !== undefined).map(([name, p]) => [name, p.default]);
  return { ...Object.fromEntries(defaults), ...params };
}

export interface EstimateDeps {
  definitions: ReadonlyMap<string, ToolDefinition>;
  integrations: readonly Integration[];
  libraryRoot: string;
}

/** What calling `name` with `params` would reserve. Throws on a tool that is not there, or parameters it would refuse. */
export async function estimateCost(name: string, params: Params, deps: EstimateDeps): Promise<CostEstimate> {
  const definition = deps.definitions.get(name);
  if (!definition) throw new Error(`there is no tool "${name}"`);
  const asked = checkedParams(definition, params);
  if (Object.hasOwn(PRICED_TOOLS, name)) return PRICED_TOOLS[name]!(asked, deps.libraryRoot);
  if (Object.hasOwn(UNKNOWN_COST_TOOLS, name)) return notKnown(UNKNOWN_COST_TOOLS[name]!);
  if (FREE_TOOLS.includes(name)) return nothing(HERE);
  const tool = deps.integrations.flatMap((i) => i.tools).find((t) => t.name === name);
  if (!tool?.price) return notKnown("the tool does not say what it costs");
  const price: PriceRequest | null = tool.price(asked);
  return price ? costOf([integrationPrice(price)]) : nothing(HERE);
}

/** The answer in one or a few lines. */
export function describeEstimate(name: string, found: CostEstimate): string {
  if (found.answer === "nothing") return `${name}: nothing. ${found.reason[0]!.toUpperCase()}${found.reason.slice(1)}.`;
  const calls = found.calls.length > 1
    ? found.calls.map((c, i) => `\n  ${i + 1}. ${c.model}: ${c.amount ? formatMoney(c.amount.micros, c.amount.currency) : "not known"}`).join("") : "";
  if (found.answer === "not-known") return `${name}: not known. ${found.reason[0]!.toUpperCase()}${found.reason.slice(1)}.${calls}`;
  const profiles = [...new Set(found.calls.map((c) => c.profile))].join(", ");
  return `${name}: ${formatMoney(found.amount.micros, found.amount.currency)}, an estimate from the price the studio keeps for ${profiles}. It is what the ledger would reserve; nothing was reserved or spent.${calls}`;
}

export function registerCostTools(pi: ExtensionAPI, definitions: ReadonlyMap<string, ToolDefinition>, integrations: readonly Integration[]): void {
  pi.registerTool({
    name: ESTIMATE_COST_TOOL,
    label: "Estimate Cost",
    description:
      "Ask what a call of another tool would cost, before making it: what the unit's spend ledger would reserve for it (amount, currency, basis), " +
      "nothing (it is local, or the operator's subscription covers it), or not known, with the reason. The price is the one the tool itself reserves with. " +
      "It reads only: nothing is reserved, spent or sent to a provider. It does not say whether the budget has room: pva_budget_status does.",
    parameters: Type.Object({
      tool: Type.String({ description: "The tool that would be called, e.g. pva_generate_image" }),
      params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
        description: "The parameters it would be called with, under that tool's own names. One it does not need for its price, such as the prompt of a picture, may be left out",
      })),
    }),
    async execute(_toolCallId, params) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const found = await estimateCost(params.tool, (params.params ?? {}) as Params, { definitions, integrations, libraryRoot });
      return { content: [{ type: "text" as const, text: describeEstimate(params.tool, found) }], details: { tool: params.tool, ...found } };
    },
  });
}

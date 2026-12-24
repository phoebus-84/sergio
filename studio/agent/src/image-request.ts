// ---------------------------------------------------------------------------
// What a picture is asked with (ADR-0086)
// ---------------------------------------------------------------------------
// The model that draws is chosen by the kind of work (model-choice.ts): what
// the call names, else what the unit or its pipeline says, else the default. A
// call may also choose a shape and a seed, for that picture only. This module
// turns them into one plan: the provider, the model and why it, what is sent
// besides the prompt, and the call as the ledger is told of it. pva_generate_image draws from the plan and pva_estimate_cost reads
// its price, so what is refused, sent and reserved is decided once.
//
// An input the provider cannot honour is refused with a sentence, never
// dropped. A fal model the studio has no profile of is sent what it always
// was; a shape or a seed asked of it is refused, because nothing here can say
// that it would be heard.
//
// Pictures through ComfyUI are pva_comfyui_run's: its workflows have inputs
// of their own.
// ---------------------------------------------------------------------------

import { listProfiles } from "@av/fal-media";
import { workspaceOf, type Workspace, type WorkspaceParams } from "./workspace-target.js";
import {
  CODEX_PROVIDER, DEFAULT_CODEX_MODEL, DEFAULT_FAL_MODEL, STILL_FROM_PROMPT, STILL_FROM_REFERENCES, pictureModel, pictureProvider, type ImageProvider,
} from "./image-provider.js";
import { drawsHere } from "./model-runs.js";
import { ModelRefused, modelFor, saidFor, unitOf, type CallModel, type Chosen, type ModelAsk, type ModelBinding } from "./model-choice.js";
import { falEstimate, type PaidPrice, type PricedCall } from "./spend.js";
import type { ToolRoles } from "./tool-roles.js";

/** Who can draw for pva_generate_image, by the name its `provider` takes and its record keeps. */
export const IMAGE_PROVIDERS = ["fal", CODEX_PROVIDER] as const;
export type ImageProviderName = (typeof IMAGE_PROVIDERS)[number];

/** The shapes a picture can be asked in, and fal's named size for each. */
const FAL_IMAGE_SIZES = {
  "16:9": "landscape_16_9",
  "9:16": "portrait_16_9",
  "1:1": "square_hd",
  "4:3": "landscape_4_3",
  "3:4": "portrait_4_3",
} as const;
export type ImageAspect = keyof typeof FAL_IMAGE_SIZES;
export const IMAGE_ASPECTS = Object.keys(FAL_IMAGE_SIZES) as ImageAspect[];
export const DEFAULT_IMAGE_ASPECT: ImageAspect = "16:9";

/** One picture as a tool is asked for it. */
export interface PictureAsk extends ImageChoice {
  sceneId?: string;
  outputWidth?: number;
  outputHeight?: number;
}

/** What a call may choose for one picture; all of it optional. */
export interface ImageChoice {
  provider?: string;
  model?: string;
  aspectRatio?: string;
  seed?: number;
  referenceImagePaths?: string[];
  referenceIds?: string[];
}

/** The most pictures one is drawn after, by path and by id together. */
export const MAX_REFERENCES = 5;

export type ImagePlan = {
  model: string;
  /** What was asked for, the model chosen for it, and by which rule (ADR-0096). */
  binding: ModelBinding;
  /** What is sent besides the prompt and the references, under the provider's own names. */
  request: Record<string, unknown>;
  /** Which of its choices this provider and model take: what a record may ask again with. */
  takes: { aspectRatio: boolean; seed: boolean };
} & (
  // `call` is the picture as the unit's ledger is told of it.
  | { provider: "fal"; /** Absent when the model is asked for none. */ aspectRatio?: ImageAspect; seed?: number; call: PaidPrice }
  | { provider: typeof CODEX_PROVIDER; call: PricedCall }
);

/** What the picture tools ask a model for (ADR-0092). */
export const IMAGE_ROLES: ToolRoles = {
  asks: {
    "from the prompt": { role: STILL_FROM_PROMPT },
    "with reference pictures": { role: STILL_FROM_REFERENCES, files: { referenceImagePaths: "reference" } },
  },
  picks: { how: "choice", by: "provider and model", runs: drawsHere },
};

/** owner/name, with more segments allowed; nothing that could change the address it is put in. */
const FAL_MODEL_ID = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9._-]*)+$/i;

/** The provider and model a call names; of the two, what it leaves out is the unit's provider, and that provider's default model. */
export function chooseImageProvider(configured: ImageProvider, choice: Pick<ImageChoice, "provider" | "model">): ImageProvider {
  const { provider } = choice;
  const model = choice.model?.trim();
  if (provider !== undefined && !(IMAGE_PROVIDERS as readonly string[]).includes(provider)) {
    throw new Error(`provider "${provider}" does not draw for this tool: it is ${IMAGE_PROVIDERS.join(" or ")}. A picture made with ComfyUI is made with pva_comfyui_run`);
  }
  if (choice.model !== undefined && !model) throw new Error("model is empty: name one, or leave it out");
  const kind = provider === undefined ? configured.kind : provider === "fal" ? "fal" : "codex";
  if (kind === "fal") {
    if (model !== undefined && !FAL_MODEL_ID.test(model)) throw new Error(`"${model}" is not a fal model id: it is written owner/name, as ${DEFAULT_FAL_MODEL}`);
    if (model?.startsWith(`${CODEX_PROVIDER}/`)) throw new Error(`"${model}" is not a fal model: for the ChatGPT plan pass provider "${CODEX_PROVIDER}"`);
    return { kind, model: model ?? (configured.kind === "fal" ? configured.model : DEFAULT_FAL_MODEL) };
  }
  if (model?.includes("/")) throw new Error(`"${model}" is not a model of ${CODEX_PROVIDER}: for a fal model pass provider "fal" too`);
  return { kind, model: model ?? (configured.kind === "codex" ? configured.model : DEFAULT_CODEX_MODEL) };
}

/** A model the studio knows to make something else, or to need a picture to change, is not sent a picture's request, nor reserved at its own price. */
function drawsPictures(model: string): void {
  const id = model.toLowerCase();
  const profile = listProfiles().find((p) => p.endpointId.toLowerCase() === id || p.profileId.toLowerCase() === id);
  if (profile && profile.operation !== "text-to-image") {
    throw new Error(`${model} does not draw a picture from a prompt: its kind is ${profile.operation}. Name a text-to-image model, as ${DEFAULT_FAL_MODEL}`);
  }
}

interface FalTakes {
  /** The parameter it is asked a shape by, and what it calls each of the shapes a picture is asked in. */
  shape?: { name: "image_size" | "aspect_ratio"; as: Readonly<Partial<Record<ImageAspect, string>>> };
  /** Whether it takes a seed; undefined: nobody knows. */
  seed?: boolean;
  /** What is sent with every picture besides, under its own names. */
  always: Readonly<Record<string, unknown>>;
}

/** The studio's own choice, and not a model's default: a larger picture, with no loss, and one of it. */
const LARGE = { resolution: "2K", output_format: "png", num_images: 1 } as const;

const RATIOS = Object.fromEntries(IMAGE_ASPECTS.map((ratio) => [ratio, ratio])) as Record<ImageAspect, string>;

/**
 * How a fal model is asked for a picture. By its profile, whatever it is
 * called: a shape, a seed, steps and a larger size are sent under the names,
 * and with the values, declared there. One the studio has no profile of is
 * sent what it always was.
 */
function falTakes(model: string): FalTakes {
  const profile = listProfiles().find((p) => p.endpointId === model && p.operation === "text-to-image");
  if (!profile) {
    if (isNanoBanana(model)) return { shape: { name: "aspect_ratio", as: RATIOS }, always: LARGE };
    // FLUX schnell is dev distilled: the same inputs, fewer steps.
    return model === "fal-ai/flux/schnell" ? { shape: { name: "image_size", as: FAL_IMAGE_SIZES }, seed: true, always: { num_inference_steps: 4 } } : { always: { num_inference_steps: model.includes("schnell") ? 4 : 28 } };
  }
  const field = (name: string) => profile.parameterSchema.find((one) => one.name === name);
  const name = (["image_size", "aspect_ratio"] as const).find((one) => field(one));
  const steps = field("num_inference_steps")?.defaultValue;
  const takes = (parameter: string, value: unknown) => { const one = field(parameter); return one !== undefined && (one.enumValues?.includes(value as string) ?? true); };
  const offered = ([, value]: [string, string]) => takes(name!, value);
  // Where a larger picture can be asked for, it is: of these, what the profile says it takes.
  const large = takes("resolution", LARGE.resolution) ? Object.fromEntries(Object.entries(LARGE).filter(([parameter, value]) => takes(parameter, value))) : {};
  return {
    ...(name ? { shape: { name, as: Object.fromEntries(Object.entries(name === "image_size" ? FAL_IMAGE_SIZES : RATIOS).filter(offered)) } } : {}),
    seed: field("seed") !== undefined, always: { ...large, ...(steps !== undefined ? { num_inference_steps: steps } : {}) },
  };
}

const isNanoBanana = (model: string) => model.includes("nano-banana");

function planFal(model: string, binding: ModelBinding, choice: ImageChoice): ImagePlan {
  const takes = falTakes(model);
  if (choice.aspectRatio !== undefined) {
    if (!(IMAGE_ASPECTS as string[]).includes(choice.aspectRatio)) throw new Error(`aspectRatio "${choice.aspectRatio}" is not offered: it is one of ${IMAGE_ASPECTS.join(", ")}`);
    if (!takes.shape && takes.seed !== undefined) throw new Error(`${model} takes no shape: leave aspectRatio out, or give outputWidth and outputHeight to have the picture scaled and cropped`);
    if (!takes.shape) throw new Error(`aspectRatio cannot be promised for ${model}: the studio has no profile of it, so it does not know how that model is asked for a shape. Leave it out, or use a FLUX dev, FLUX schnell or Nano Banana model`);
    if (takes.shape.as[choice.aspectRatio as ImageAspect] === undefined) throw new Error(`${model} draws no ${choice.aspectRatio}: it is one of ${Object.keys(takes.shape.as).join(", ")}`);
  }
  if (choice.seed !== undefined) {
    if (!Number.isInteger(choice.seed) || choice.seed < 0) throw new Error(`seed must be a whole number from 0, not ${choice.seed}`);
    if (takes.seed === false) throw new Error(`${model} takes no seed: leave it out`);
    if (!takes.seed) throw new Error(`seed cannot be promised for ${model}: the studio has no profile that says it takes one. Leave it out`);
  }
  const asked = (choice.aspectRatio as ImageAspect | undefined) ?? DEFAULT_IMAGE_ASPECT;
  // One that is not known is asked for a shape all the same, by FLUX's names, as it always was.
  const { name, as } = takes.shape ?? (takes.seed === undefined ? { name: "image_size" as const, as: FAL_IMAGE_SIZES } : { name: undefined, as: {} as FalTakes["always"] });
  const shape = (as as Record<string, unknown>)[asked];
  const request = { ...(name && shape !== undefined ? { [name]: shape } : {}), ...takes.always, ...(choice.seed !== undefined ? { seed: choice.seed } : {}) };
  return {
    provider: "fal", model, binding, request, ...(shape !== undefined ? { aspectRatio: asked } : {}), takes: { aspectRatio: takes.shape !== undefined, seed: takes.seed === true },
    ...(choice.seed !== undefined ? { seed: choice.seed } : {}),
    call: { capability: "image.generate", provider: "fal", model, estimate: falEstimate(model, request) },
  };
}

function planCodex(model: string, binding: ModelBinding, choice: ImageChoice): ImagePlan {
  if (choice.aspectRatio !== undefined) {
    throw new Error(`${CODEX_PROVIDER} takes no aspectRatio: it chooses the picture's shape itself. Say the shape in the prompt, or give outputWidth and outputHeight to have the picture scaled and cropped`);
  }
  if (choice.seed !== undefined) throw new Error(`${CODEX_PROVIDER} takes no seed: the same prompt draws another picture each time`);
  return { provider: CODEX_PROVIDER, model, binding, request: { output_format: "png" }, takes: { aspectRatio: false, seed: false }, call: { capability: "image.generate", provider: CODEX_PROVIDER, model, estimate: "included" } };
}

/**
 * The model a call names, if it names any. A provider alone names none: the
 * unit's choice still says which when it is one of that provider's, and is
 * then taken or refused as any (`undefined`). When it is another provider's,
 * or there is none, the call is for the default of the one it names.
 */
function namedByCall(libraryRoot: string, { role, unit }: ModelAsk, choice: ImageChoice): CallModel | undefined {
  if (choice.provider === undefined && choice.model === undefined) return undefined;
  const bare: ImageProvider = { kind: "fal", model: DEFAULT_FAL_MODEL };
  const chosen = choice.provider !== undefined && choice.model !== undefined ? undefined : saidFor(role, unit ? { libraryRoot, ...unit } : undefined).choices[0];
  const unread = chosen?.problem !== undefined;
  const kind = chosen?.model?.startsWith("codex:") ? "codex" as const : "fal" as const;
  // A file that cannot be read may say this provider's model. Only fal's names have an owner, so one that has is told without it.
  if (unread && !choice.model?.includes("/")) return undefined;
  const named = chooseImageProvider(kind === "codex" ? { kind, model: DEFAULT_CODEX_MODEL } : bare, choice);
  if (choice.model === undefined && chosen && chosen.rule !== "default" && chosen.model?.startsWith(`${named.kind}:`)) return undefined;
  if (named.kind === "fal") drawsPictures(named.model);
  return { ...pictureModel(named), from: choice.model !== undefined ? "model" : "provider" };
}

const noReferences = (after = "referenceImagePaths") => `${after} requires provider "${CODEX_PROVIDER}" (image.provider: openai-codex): a fal model here draws from the prompt alone`;

/** The plan of one picture for the unit the parameters name; throws, saying why, when it cannot be drawn as asked. */
function planImage(libraryRoot: string, params: WorkspaceParams, choice: ImageChoice): ImagePlan {
  if (typeof params.channel !== "string" || !params.channel) throw new Error("channel is needed: its pipeline.yaml says who draws");
  // Named by its path or by its id (ADR-0095), a picture is drawn after others: another kind of work.
  const after = choice.referenceImagePaths?.length ? "referenceImagePaths" : choice.referenceIds?.length ? "referenceIds" : undefined;
  const role = after ? STILL_FROM_REFERENCES : STILL_FROM_PROMPT;
  const unit = unitOf(params);
  const ask: ModelAsk = { role, unit, runs: drawsHere };
  const call = namedByCall(libraryRoot, ask, choice);
  let chosen: Chosen;
  try {
    chosen = modelFor(libraryRoot, { ...ask, ...(call ? { call } : {}) });
  } catch (e) {
    if (role !== STILL_FROM_REFERENCES || !(e instanceof ModelRefused)) throw e;
    throw new ModelRefused({ ...e.refusal, reason: `${noReferences(after)}. ${e.refusal.reason}` });
  }
  const { kind, model } = pictureProvider(chosen);
  // A model nobody declares is not known to take any: it is asked with a prompt alone.
  if (kind === "fal" && role === STILL_FROM_REFERENCES) throw new Error(noReferences(after));
  if (kind === "codex") return planCodex(model, chosen.binding, choice);
  drawsPictures(model);
  // A source has no budget: a paid provider is refused before anything is written.
  if (params.source !== undefined) {
    throw new Error(`image generation with fal is paid, and a source has no budget: pass provider "${CODEX_PROVIDER}" (or set image.provider: openai-codex in the channel's pipeline.yaml), fetch an archive picture (pva_fetch_media), or generate it in an episode`);
  }
  return planFal(model, chosen.binding, choice);
}

/**
 * One picture's call, checked: the unit it is for and its plan. Everything
 * that can be refused from the parameters is refused here, for the tools that
 * draw and for pva_estimate_cost alike. What needs a file read (a reference
 * that is not there) is found when it is drawn.
 */
export function checkPicture(libraryRoot: string, unit: WorkspaceParams, ask: PictureAsk): { workspace: Workspace; plan: ImagePlan } {
  if (ask.sceneId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(ask.sceneId)) {
    throw new Error("sceneId must contain only letters, numbers, underscores, and hyphens");
  }
  if ((ask.outputWidth === undefined) !== (ask.outputHeight === undefined)) {
    throw new Error("outputWidth and outputHeight must be supplied together");
  }
  const after = (ask.referenceImagePaths?.length ?? 0) + (ask.referenceIds?.length ?? 0);
  if (after > MAX_REFERENCES) throw new Error(`a picture is drawn after ${MAX_REFERENCES} others at most, and ${after} are given in referenceImagePaths and referenceIds`);
  const workspace = workspaceOf(libraryRoot, unit);
  return { workspace, plan: planImage(libraryRoot, unit, ask) };
}

/**
 * Two sceneIds that differ only by case name one file where the filesystem
 * ignores case (Windows, macOS): both would be drawn and paid for, and one
 * silently lost. They are refused like a repeat, and the batch with them.
 */
export function checkBatch(images: readonly PictureAsk[]): void {
  const seen = new Map<string, string>();
  for (const { sceneId } of images) {
    if (sceneId === undefined) continue;
    const first = seen.get(sceneId.toLowerCase());
    if (first === sceneId) throw new Error(`sceneId ${sceneId} appears twice; each image needs its own`);
    if (first !== undefined) throw new Error(`sceneIds ${first} and ${sceneId} name the same file on a case-insensitive filesystem; each image needs its own`);
    seen.set(sceneId.toLowerCase(), sceneId);
  }
}

// ---------------------------------------------------------------------------
// What a picture is asked with (ADR-0086)
// ---------------------------------------------------------------------------
// The series' pipeline.yaml says which provider draws (image-provider.ts). A
// call may choose another provider or model, a shape and a seed, for that
// picture only. This module turns the two into one plan: the provider, the
// model, what is sent besides the prompt, and the call as the ledger is told
// of it. pva_generate_image draws from the plan and pva_estimate_cost reads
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
import { CODEX_PROVIDER, DEFAULT_CODEX_MODEL, DEFAULT_FAL_MODEL, resolveImageProvider, type ImageProvider } from "./image-provider.js";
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
  /** What is sent besides the prompt and the references, under the provider's own names. */
  request: Record<string, unknown>;
  /** Which of its choices this provider and model take: what a record may ask again with. */
  takes: { aspectRatio: boolean; seed: boolean };
} & (
  // `call` is the picture as the unit's ledger is told of it.
  | { provider: "fal"; aspectRatio: ImageAspect; seed?: number; call: PaidPrice }
  | { provider: typeof CODEX_PROVIDER; call: PricedCall }
);

/** What the picture tools ask a model for (ADR-0092). */
export const IMAGE_ROLES: ToolRoles = {
  asks: {
    "from the prompt": { role: "still-from-prompt" },
    "with reference pictures": { role: "still-from-references", files: { referenceImagePaths: "reference" } },
  },
};

/** owner/name, with more segments allowed; nothing that could change the address it is put in. */
const FAL_MODEL_ID = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9._-]*)+$/i;

/** The provider and model of one call: what the call names, else what the series configured. */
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

/** What the studio knows of how a fal model is asked for a shape and a seed; undefined: it does not know. */
function falTakes(model: string): { shape?: "image_size" | "aspect_ratio"; seed?: boolean } {
  const profile = listProfiles().find((p) => p.endpointId === model && p.operation === "text-to-image");
  if (profile) {
    const names = profile.parameterSchema.map((field) => field.name);
    const shape = (["image_size", "aspect_ratio"] as const).find((name) => names.includes(name));
    return { ...(shape ? { shape } : {}), seed: names.includes("seed") };
  }
  // FLUX schnell is dev distilled: the same inputs, fewer steps.
  if (model === "fal-ai/flux/schnell") return { shape: "image_size", seed: true };
  if (isNanoBanana(model)) return { shape: "aspect_ratio" };
  return {};
}

const isNanoBanana = (model: string) => model.includes("nano-banana");

function planFal(model: string, choice: ImageChoice): ImagePlan {
  drawsPictures(model);
  const after = choice.referenceImagePaths?.length ? "referenceImagePaths" : choice.referenceIds?.length ? "referenceIds" : undefined;
  if (after) throw new Error(`${after} requires provider "${CODEX_PROVIDER}" (image.provider: openai-codex): a fal model here draws from the prompt alone`);
  const takes = falTakes(model);
  if (choice.aspectRatio !== undefined) {
    if (!(IMAGE_ASPECTS as string[]).includes(choice.aspectRatio)) throw new Error(`aspectRatio "${choice.aspectRatio}" is not offered: it is one of ${IMAGE_ASPECTS.join(", ")}`);
    if (!takes.shape) throw new Error(`aspectRatio cannot be promised for ${model}: the studio has no profile of it, so it does not know how that model is asked for a shape. Leave it out, or use a FLUX dev, FLUX schnell or Nano Banana model`);
  }
  if (choice.seed !== undefined) {
    if (!Number.isInteger(choice.seed) || choice.seed < 0) throw new Error(`seed must be a whole number from 0, not ${choice.seed}`);
    if (takes.seed === false) throw new Error(`${model} takes no seed: leave it out`);
    if (!takes.seed) throw new Error(`seed cannot be promised for ${model}: the studio has no profile that says it takes one. Leave it out`);
  }
  const aspectRatio = (choice.aspectRatio as ImageAspect | undefined) ?? DEFAULT_IMAGE_ASPECT;
  const request = {
    ...(isNanoBanana(model)
      ? { aspect_ratio: aspectRatio, resolution: "2K", output_format: "png", num_images: 1 }
      : { image_size: FAL_IMAGE_SIZES[aspectRatio], num_inference_steps: model.includes("schnell") ? 4 : 28 }),
    ...(choice.seed !== undefined ? { seed: choice.seed } : {}),
  };
  return {
    provider: "fal", model, request, aspectRatio, takes: { aspectRatio: takes.shape !== undefined, seed: takes.seed === true },
    ...(choice.seed !== undefined ? { seed: choice.seed } : {}),
    call: { capability: "image.generate", provider: "fal", model, estimate: falEstimate(model, request) },
  };
}

function planCodex(model: string, choice: ImageChoice): ImagePlan {
  if (choice.aspectRatio !== undefined) {
    throw new Error(`${CODEX_PROVIDER} takes no aspectRatio: it chooses the picture's shape itself. Say the shape in the prompt, or give outputWidth and outputHeight to have the picture scaled and cropped`);
  }
  if (choice.seed !== undefined) throw new Error(`${CODEX_PROVIDER} takes no seed: the same prompt draws another picture each time`);
  return { provider: CODEX_PROVIDER, model, request: { output_format: "png" }, takes: { aspectRatio: false, seed: false }, call: { capability: "image.generate", provider: CODEX_PROVIDER, model, estimate: "included" } };
}

/** The plan of one picture for the unit the parameters name; throws, saying why, when it cannot be drawn as asked. */
function planImage(libraryRoot: string, unit: WorkspaceParams, choice: ImageChoice): ImagePlan {
  if (typeof unit.channel !== "string" || !unit.channel) throw new Error("channel is needed: its pipeline.yaml says who draws");
  const { kind, model } = chooseImageProvider(resolveImageProvider(libraryRoot, unit.channel, unit.series), choice);
  if (kind === "codex") return planCodex(model, choice);
  // A source has no budget: a paid provider is refused before anything is written.
  if (unit.source !== undefined) {
    throw new Error(`image generation with fal is paid, and a source has no budget: pass provider "${CODEX_PROVIDER}" (or set image.provider: openai-codex in the channel's pipeline.yaml), fetch an archive picture (pva_fetch_media), or generate it in an episode`);
  }
  return planFal(model, choice);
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

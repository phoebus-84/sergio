// FLUX 3 Max text-to-video through fal.ai, with live account pricing and
// episode spend-ledger accounting.

import { fetchFrom } from "@av/public-fetch";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash, randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import {
  createFalClient,
  flux3MaxImageToVideo,
  flux3MaxTextToVideo,
  FalHttpError,
  FalValidationError,
} from "@av/fal-media";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { fetchOwed } from "./paid-work.js";
import { resolveConfig } from "./config.js";
import { paidCall, providerCost } from "./spend.js";
import { guardEpisodePath, readCheckedFile, writePlace } from "./trust-guards.js";
import { putInUnit } from "./unit-writes.js";
import { modelFor, notHere, unitOf } from "./model-choice.js";
import { falId } from "./model-runs.js";
import type { ToolRoles } from "./tool-roles.js";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";

export const FLUX3_MAX_TEXT_PROFILE_ID = flux3MaxTextToVideo.profileId;
export const FLUX3_MAX_IMAGE_PROFILE_ID = flux3MaxImageToVideo.profileId;
export const FLUX3_MAX_TEXT_ENDPOINT_ID = flux3MaxTextToVideo.endpointId;
export const FLUX3_MAX_IMAGE_ENDPOINT_ID = flux3MaxImageToVideo.endpointId;
export const FLUX3_MAX_TOOL = "pva_generate_flux3_max_video";
const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const HEARTBEAT_MS = 15_000;
const MAX_WAIT_MS = 900_000;
// fal's pricing API reports $0.02125 per billing second for this account, but
// 720p billing events charge two billing seconds for each output second. This
// matches the advertised effective 720p rate of $0.0425/output-second.
export const FLUX3_MAX_720P_BILLING_UNITS_PER_OUTPUT_SECOND = 2;

export interface Flux3MaxGenerateParams {
  channel: string;
  series: string;
  episode: string;
  name: string;
  prompt: string;
  durationSeconds: number;
  imagePath?: string;
  endImagePath?: string;
  aspectRatio?: "auto" | "21:9" | "2:1" | "16:9" | "4:3" | "1:1" | "3:4" | "9:16";
  reasoningLevel?: "low" | "high";
  generateAudio?: boolean;
  seed?: number;
}

interface LivePrice {
  unitPrice: number;
  unit: string;
  currency: string;
}

function imageDataUrl(filePath: string, bytes: Buffer): string {
  const ext = extname(filePath).toLowerCase();
  const mime = ext === ".png" ? "image/png"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
    : ext === ".webp" ? "image/webp"
    : null;
  if (!mime) throw new Error(`Unsupported image type: ${ext || "no extension"} (png, jpg or webp)`);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

/** What the tool asks a model for (ADR-0092). */
export const FLUX3_MAX_ROLES: ToolRoles = {
  asks: {
    "from the prompt": { role: "clip-from-prompt" },
    "from an opening picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } },
    "with a closing picture": { role: "clip-between-frames", files: { imagePath: "first-frame", endImagePath: "last-frame" } },
  },
  picks: { how: "own" },
};

/** Get the price actually assigned to this API key; account discounts apply. */
export async function flux3MaxLivePrice(apiKey: string, endpointId: string, signal?: AbortSignal): Promise<LivePrice> {
  const url = new URL("https://api.fal.ai/v1/models/pricing");
  url.searchParams.set("endpoint_id", endpointId);
  // The key is for this host: a redirect to another is refused.
  const response = await fetchFrom([url.host], url.href, { headers: { Authorization: `Key ${apiKey}` }, maxBytes: 1024 * 1024, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`Could not retrieve authenticated FLUX 3 Max pricing: HTTP ${response.status}`);
  const body = await response.json() as {
    prices?: Array<{ endpoint_id?: string; unit_price?: number; unit?: string; currency?: string }>;
  };
  const price = body.prices?.find((item) => item.endpoint_id === endpointId);
  if (!price || typeof price.unit_price !== "number" || price.unit_price < 0 || price.unit !== "seconds" || !price.currency) {
    throw new Error("fal.ai returned no usable per-second price for FLUX 3 Max");
  }
  return { unitPrice: price.unit_price, unit: price.unit, currency: price.currency };
}

/** The model of a FLUX 3 clip, for its record: the tool's own, by whether it starts from a picture. */
export const flux3Model = (libraryRoot: string, params: { imagePath?: string | undefined; endImagePath?: string | undefined; channel?: string; series?: string; episode?: string }) => modelFor(libraryRoot, {
  role: params.imagePath === undefined ? "clip-from-prompt" : params.endImagePath ? "clip-between-frames" : "clip-from-first-frame", unit: unitOf(params),
  own: { tool: FLUX3_MAX_TOOL, model: falId(params.imagePath === undefined ? flux3MaxTextToVideo : flux3MaxImageToVideo) },
});

export async function generateFlux3MaxVideo(
  params: Flux3MaxGenerateParams,
  signal?: AbortSignal,
  onUpdate?: (message: string, details?: Record<string, unknown>) => void,
): Promise<{ outputPath: string; provenancePath: string; costUsd: number; seed: number; size: number }> {
  if (!SAFE_NAME.test(params.name)) throw new Error("name must contain only letters, numbers, underscores and hyphens (max 64)");
  if (!Number.isInteger(params.durationSeconds) || params.durationSeconds < 5 || params.durationSeconds > 20) {
    throw new Error("durationSeconds must be a whole number from 5 through 20");
  }

  const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
  // The destination is guarded like the images are: text-to-video names no
  // image, and channel, series and episode alone must not leave the library.
  const destination = await guardEpisodePath(libraryRoot, params.channel, params.series, params.episode, "assets/video/flux-3-max");
  if (!destination.allowed) throw new Error(destination.reason ?? "Episode path rejected");
  const dir = episodePath(libraryRoot, params.channel, params.series, params.episode);
  const videoDir = join(dir, "assets", "video", "flux-3-max");
  const outputPath = join(videoDir, `${params.name}.mp4`);
  const provenancePath = join(videoDir, `${params.name}.provenance.json`);
  // A generated clip is an immutable attempt (ADR-0021): a taken name is
  // refused, never replaced.
  const taken = () => new Error(`assets/video/flux-3-max/${params.name}.mp4 already exists: pick another name`);
  if (existsSync(outputPath) || existsSync(provenancePath)) throw taken();
  // Its provenance is placed now too: a name linked out of the episode is refused before any request, not after the spend.
  await writePlace(libraryRoot, dir, provenancePath);

  const config = await resolveConfig();
  const imageMode = params.imagePath !== undefined;
  const profile = imageMode ? flux3MaxImageToVideo : flux3MaxTextToVideo;
  const chosen = flux3Model(libraryRoot, params);
  if (!config.falKeyRef) throw notHere(libraryRoot, chosen, "FAL_KEY env var not set", unitOf(params));
  if (params.endImagePath && !imageMode) throw new Error("endImagePath requires imagePath");

  const resolveImage = async (relativePath: string): Promise<string> => {
    const guard = await guardEpisodePath(libraryRoot, params.channel, params.series, params.episode, relativePath);
    if (!guard.allowed) throw new Error(guard.reason ?? `Image path rejected: ${relativePath}`);
    const full = guard.resolved!;
    if (!existsSync(full)) throw new Error(`Image not found: ${relativePath}`);
    return full;
  };
  const startPath = params.imagePath ? await resolveImage(params.imagePath) : undefined;
  const endPath = params.endImagePath ? await resolveImage(params.endImagePath) : undefined;
  // Sent to fal, hashed and recorded: read once, as checked (#280).
  const startBytes = startPath ? await readCheckedFile(dir, startPath) : undefined;
  const endBytes = endPath ? await readCheckedFile(dir, endPath) : undefined;

  const livePrice = await flux3MaxLivePrice(config.falKeyRef, profile.endpointId, signal);
  const billingUnits = params.durationSeconds * FLUX3_MAX_720P_BILLING_UNITS_PER_OUTPUT_SECOND;
  const estimatedCost = livePrice.unitPrice * billingUnits;
  const seed = params.seed ?? randomInt(0, 2 ** 31 - 1);
  const parameters = {
    ...(startPath ? { image_url: imageDataUrl(startPath, startBytes!) } : {}),
    ...(endPath ? { end_image_url: imageDataUrl(endPath, endBytes!) } : {}),
    prompt: params.prompt,
    duration: params.durationSeconds,
    resolution: "720p",
    reasoning_level: params.reasoningLevel ?? "high",
    aspect_ratio: params.aspectRatio ?? "16:9",
    generate_audio: params.generateAudio ?? true,
    seed,
  };
  const requestHash = createHash("sha256").update(JSON.stringify(parameters)).digest("hex").slice(0, 20);

  // The name is held before anything is spent: a second call with the same
  // name, at the same moment and in any process, is refused here. Nothing is
  // written at it until the clip is whole (ADR-0088).
  await writePlace(libraryRoot, dir, videoDir);
  const make = async () => {
    if (existsSync(outputPath) || existsSync(provenancePath)) throw taken();
    onUpdate?.(`Submitting ${params.name} to FLUX 3 Max (720p, ${params.durationSeconds}s, estimated $${estimatedCost.toFixed(4)})…`, {
      name: params.name,
      profileId: profile.profileId,
    });

    const client = createFalClient(config.falKeyRef);
    const startedMs = Date.now();
    const heartbeat = setInterval(() => {
      onUpdate?.(`FLUX 3 Max ${params.name}: waiting on fal… ${Math.round((Date.now() - startedMs) / 1000)}s`, {
        name: params.name,
        elapsedMs: Date.now() - startedMs,
      });
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    let result;
    let reserveId: string | undefined;
    try {
      result = await paidCall(
        { libraryRoot, channel: params.channel, series: params.series, episode: params.episode },
        {
          capability: "video.generate",
          provider: "fal",
          model: profile.profileId,
          purpose: `clip ${params.name}`,
          binding: chosen.binding,
          estimate: {
            estimate: { currency: livePrice.currency, micros: toMicros(estimatedCost) },
            priced: true,
            profile: profile.profileId,
          },
        },
        async (spend) => {
          reserveId = spend.reserveId;
          spend.sending();
          try {
            const generated = await client.submitAndWait({
              idempotencyKey: `${params.channel}-${params.series}-${params.episode}-${params.name}-${requestHash}`,
              binding: { endpointId: profile.endpointId, contractVersion: profile.contractVersion, baseUrl: "" },
              parameters,
              timeoutMs: MAX_WAIT_MS,
            }, signal, { maxWaitMs: MAX_WAIT_MS });
            return { value: generated, cost: providerCost(generated.cost), providerRequestId: generated.providerRequestId };
          } catch (error) {
            if (error instanceof FalValidationError || (error instanceof FalHttpError && error.status >= 400 && error.status < 500 && error.status !== 429)) {
              spend.refused();
            }
            throw error;
          }
        },
      );
    } finally {
      clearInterval(heartbeat);
    }

    const output = result.outputs.find((item) => item.contentType.startsWith("video/")) ?? result.outputs[0];
    if (!output) throw new Error("FLUX 3 Max completed without a video output");
    const data = await fetchOwed(output.url, signal).catch((error: unknown) => {
      throw new Error(`Failed to download FLUX 3 Max output, which is made and paid for: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    });

    const provenance = {
      version: 1,
      provider: "fal.ai",
      model: "FLUX 3 Max",
      endpointId: profile.endpointId,
      profileId: result.profileId,
      binding: chosen.binding,
      schemaFingerprint: result.schemaFingerprint,
      providerRequestId: result.providerRequestId,
      reserveId,
      idempotencyKey: result.idempotencyKey,
      prompt: params.prompt,
      mode: imageMode ? "image-to-video" : "text-to-video",
      ...(params.imagePath ? { imagePath: params.imagePath, imageSha256: createHash("sha256").update(startBytes!).digest("hex") } : {}),
      ...(params.endImagePath ? { endImagePath: params.endImagePath, endImageSha256: createHash("sha256").update(endBytes!).digest("hex") } : {}),
      durationSeconds: params.durationSeconds,
      resolution: "720p",
      aspectRatio: parameters.aspect_ratio,
      reasoningLevel: parameters.reasoning_level,
      generateAudio: parameters.generate_audio,
      seed,
      authenticatedUnitPrice: livePrice,
      billingUnits,
      billingUnitsPerOutputSecond: FLUX3_MAX_720P_BILLING_UNITS_PER_OUTPUT_SECOND,
      estimatedCost: { amount: estimatedCost, currency: livePrice.currency },
      cost: result.cost,
      outputUrl: output.url,
      outputSha256: createHash("sha256").update(data).digest("hex"),
      completedAt: result.completedAt.toISOString(),
    };
    await putInUnit(libraryRoot, dir, [{ path: outputPath, content: data, expected: null }, { path: provenancePath, content: JSON.stringify(provenance, null, 2), expected: null }]);
    return { outputPath, provenancePath, costUsd: result.cost?.amount ?? estimatedCost, seed, size: data.length };
  };
  // The name alone, no lock on the file or its folder: a person moves or
  // deletes there while the clip is made, and it is put in place all the same.
  return withNameHeld(libraryRoot, outputPath, make, taken);
}

export function registerFlux3MaxTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: FLUX3_MAX_TOOL,
    label: "Generate FLUX 3 Max Video",
    description: "Generate a 5–20 second 720p text-to-video or image-to-video clip with FLUX 3 Max through fal.ai. Pass imagePath for image-to-video. Retrieves this API key's live per-second price, reserves it on the episode spend ledger, and saves the MP4 plus provenance under assets/video/flux-3-max/. Check pva_budget_status first.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      name: Type.String({ description: "Safe clip filename without extension" }),
      prompt: Type.String({ description: "Scene, action, camera, realism and desired native audio" }),
      durationSeconds: Type.Integer({ minimum: 5, maximum: 20 }),
      imagePath: Type.Optional(Type.String({ description: "Episode-relative opening PNG, JPEG or WebP; enables image-to-video" })),
      endImagePath: Type.Optional(Type.String({ description: "Optional episode-relative closing image" })),
      aspectRatio: Type.Optional(StringEnum(["auto", "21:9", "2:1", "16:9", "4:3", "1:1", "3:4", "9:16"] as const, { default: "16:9" })),
      reasoningLevel: Type.Optional(StringEnum(["low", "high"] as const, { default: "high" })),
      generateAudio: Type.Optional(Type.Boolean({ default: true })),
      seed: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const result = await generateFlux3MaxVideo(params, signal, (message, details) => onUpdate?.({
        content: [{ type: "text" as const, text: message }],
        details,
      }));
      return {
        content: [{ type: "text" as const, text: `✅ assets/video/flux-3-max/${params.name}.mp4 — ${(result.size / 1024 / 1024).toFixed(1)}MB, seed ${result.seed}, $${result.costUsd}` }],
        details: result,
      };
    },
  });
}

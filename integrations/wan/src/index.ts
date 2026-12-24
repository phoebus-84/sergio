// ---------------------------------------------------------------------------
// pva_generate_wan_video: Wan 2.2 image-to-video through fal.ai (ADR-0074)
// ---------------------------------------------------------------------------
// Animates one still (a crop, a keyframe) with Wan 2.2 A14B turbo on fal. It
// is the cheap clip: $0.05–0.10 a video against MiniMax H3's ~$0.65, and it
// takes an end frame, so the same image at both ends gives a closed loop (the
// ambient channels' live islands).
//
// Moved from studio/agent/src/wan-tools.ts. It works in a unit with a budget
// (`unit: "budgeted"`) and is handed what it needs of the studio: the frames
// are read inside the unit (`services.paths.read`: on their real place, a
// link that leads out of the unit refused) and sent as data URIs, the
// call goes through fal's queue via @av/fal-media with the key it declared
// (`services.keys`), it is reserved at the price of the resolution asked for
// and settled at what fal reports on the unit's ledger (`services.money`),
// and the clip lands under the unit with a provenance sidecar.
// ---------------------------------------------------------------------------

import { createHash, randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { Type, type Static } from "typebox";
import { createFalClient, FalHttpError, FalValidationError, requirePrice, wan22TurboImageToVideo } from "@av/fal-media";
import { defineIntegration, type PriceRequest, type UnitToolCall } from "@av/integration";

export const WAN_PROFILE_ID = wan22TurboImageToVideo.profileId;
export const WAN_RESOLUTIONS = ["480p", "580p", "720p"] as const;
export type WanResolution = (typeof WAN_RESOLUTIONS)[number];

/**
 * What one turbo clip costs at a resolution, in USD. The prices live with the
 * profile in @av/fal-media, read from fal's API page
 * (https://fal.ai/models/fal-ai/wan/v2.2-a14b/image-to-video/turbo/api).
 */
export function wanClipPriceUsd(resolution: WanResolution): number {
  return requirePrice(wan22TurboImageToVideo, { resolution });
}

/**
 * A string that is one of `values`, as `{ type: "string", enum }`: the schema
 * the harness's StringEnum writes (some providers take no anyOf of consts),
 * written here with TypeBox alone, keys in the same order.
 */
function stringEnum<const T extends readonly string[]>(values: T, options: { description?: string; default?: T[number] } = {}) {
  return Type.Unsafe<T[number]>({
    type: "string",
    enum: values,
    ...(options.description ? { description: options.description } : {}),
    ...(options.default ? { default: options.default } : {}),
  });
}

const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const HEARTBEAT_MS = 15_000;
const MAX_WAIT_MS = 900_000;

function imageMime(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  const mime = ext === ".png" ? "image/png"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
    : ext === ".webp" ? "image/webp"
    : null;
  if (!mime) throw new Error(`Unsupported image type: ${ext || "no extension"} (png, jpg or webp)`);
  return mime;
}

/** An image the tool sends, read once: the bytes sent, hashed and recorded are the same. */
interface Frame {
  path: string;
  bytes: Buffer;
}

const imageDataUrl = (frame: Frame): string => `data:${imageMime(frame.path)};base64,${frame.bytes.toString("base64")}`;

export interface WanRequest {
  prompt: string;
  imageDataUrl: string;
  endImageDataUrl?: string;
  resolution: WanResolution;
  aspectRatio: "auto" | "16:9" | "9:16" | "1:1";
  seed: number;
  enablePromptExpansion: boolean;
  acceleration?: "none" | "regular";
  videoQuality?: "low" | "medium" | "high" | "maximum";
}

/** The request body fal's turbo endpoint takes, from the tool's parameters. */
export function wanRequestBody(r: WanRequest): Record<string, unknown> {
  return {
    image_url: r.imageDataUrl,
    prompt: r.prompt,
    ...(r.endImageDataUrl ? { end_image_url: r.endImageDataUrl } : {}),
    resolution: r.resolution,
    aspect_ratio: r.aspectRatio,
    seed: r.seed,
    enable_prompt_expansion: r.enablePromptExpansion,
    enable_safety_checker: true,
    ...(r.acceleration ? { acceleration: r.acceleration } : {}),
    ...(r.videoQuality ? { video_quality: r.videoQuality } : {}),
  };
}

/** Its own parameters; the studio adds those that name the unit (channel, series, episode) before them. */
const parameters = Type.Object({
  name: Type.String({ description: "Safe clip name (letters, digits, _ and -), the MP4's filename" }),
  prompt: Type.String({ description: "What moves and how; say what stays still and that the camera is locked" }),
  imagePath: Type.String({ description: "Episode-relative opening image (png, jpg or webp)" }),
  endImagePath: Type.Optional(Type.String({ description: "Episode-relative closing image; omit with loop: true" })),
  loop: Type.Optional(Type.Boolean({ default: false, description: "End on the opening image: a closed loop" })),
  resolution: Type.Optional(stringEnum(WAN_RESOLUTIONS, { default: "720p", description: "Sets the price" })),
  aspectRatio: Type.Optional(stringEnum(["auto", "16:9", "9:16", "1:1"] as const, { default: "auto" })),
  seed: Type.Optional(Type.Integer({ minimum: 0, description: "Omitted: one is picked and recorded" })),
  enablePromptExpansion: Type.Optional(Type.Boolean({ default: false })),
  acceleration: Type.Optional(stringEnum(["none", "regular"] as const)),
  videoQuality: Type.Optional(stringEnum(["low", "medium", "high", "maximum"] as const)),
  overwrite: Type.Optional(Type.Boolean({ default: false, description: "Replace an existing clip of this name" })),
});

export type WanParams = Static<typeof parameters>;

/** The call and its price: a clip's, set by the resolution. What a person is told, and what is reserved. Throws on what the tool refuses. */
export function wanPrice(params: Partial<WanParams>): PriceRequest {
  if (params.name !== undefined && !SAFE_NAME.test(params.name)) {
    throw new Error("name must contain only letters, numbers, underscores and hyphens (max 64)");
  }
  if (params.loop && params.endImagePath && params.endImagePath !== params.imagePath) {
    throw new Error("loop: true ends on imagePath; do not also name a different endImagePath");
  }
  return { capability: "video.generate", provider: "fal", model: WAN_PROFILE_ID, estimate: { amount: wanClipPriceUsd(params.resolution ?? "720p"), currency: "USD" } };
}

export default defineIntegration({
  id: "wan",
  version: "0.1.0",
  keys: ["FAL_KEY"],
  tools: [
    {
      name: "pva_generate_wan_video",
      label: "Generate Wan 2.2 Video",
      description:
        "Animate one episode image with Wan 2.2 A14B turbo through fal.ai (paid: $0.10 at 720p, $0.075 at 580p, " +
        "$0.05 at 480p, on the episode's spend ledger). loop: true sends the same image as the end frame, for a " +
        "closed loop (live islands, ambient loops); or name a different endImagePath. Clips are ~5 s. " +
        "Saves assets/video/wan/<name>.mp4 and <name>.provenance.json in the episode. Check pva_budget_status first.",
      unit: "budgeted",
      parameters,
      price: wanPrice,
      modelRoles: {
        asks: {
          "from the opening picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } },
          "with a closing picture": { role: "clip-between-frames", files: { imagePath: "first-frame", endImagePath: "last-frame" } },
          "as a loop": { role: "clip-between-frames", files: { imagePath: "first-frame" }, held: "the opening picture again, as the closing one" },
        },
      },
      async execute(params: WanParams, call: UnitToolCall) {
        const { signal, onUpdate, services } = call;
        const price = wanPrice(params);

        // Read through the unit's guard, once: what is sent is the file checked (#280).
        const readImage = async (relativePath: string): Promise<Frame> => {
          const full = await services.paths.inside(relativePath);
          if (!existsSync(full)) throw new Error(`Image not found: ${relativePath}`);
          imageMime(full);
          return { path: full, bytes: await services.paths.read(relativePath) };
        };
        const start = await readImage(params.imagePath);
        const endRelative = params.loop ? params.imagePath : params.endImagePath;
        const end = endRelative ? (endRelative === params.imagePath ? start : await readImage(endRelative)) : undefined;

        // Every file it writes is guarded as a file path: here, before anything is spent, and again right before it is written (#280).
        const outputRelative = join("assets", "video", "wan", `${params.name}.mp4`);
        const provenanceRelative = join("assets", "video", "wan", `${params.name}.provenance.json`);
        const outputPath = await services.paths.inside(outputRelative);
        const provenancePath = await services.paths.inside(provenanceRelative);
        // Before anything is spent: a name already taken is a mistake more often than a retake.
        if (existsSync(outputPath) && !params.overwrite) {
          throw new Error(`assets/video/wan/${params.name}.mp4 already exists: pick another name, or pass overwrite: true`);
        }

        const falKey = await services.keys.get("FAL_KEY");
        const profile = wan22TurboImageToVideo;
        const binding = services.models.own(params.loop ? "as a loop" : endRelative ? "with a closing picture" : "from the opening picture", `fal:${WAN_PROFILE_ID}`);

        const resolution: WanResolution = params.resolution ?? "720p";
        const aspectRatio = params.aspectRatio ?? "auto";
        // fal does not report the seed through the client's result, so pick it
        // here: the provenance then always says how to make the same clip again.
        const seed = params.seed ?? randomInt(0, 2 ** 31 - 1);
        const startData = imageDataUrl(start);
        const endData = end ? (end === start ? startData : imageDataUrl(end)) : undefined;
        const body = wanRequestBody({
          prompt: params.prompt,
          imageDataUrl: startData,
          ...(endData ? { endImageDataUrl: endData } : {}),
          resolution,
          aspectRatio,
          seed,
          enablePromptExpansion: params.enablePromptExpansion ?? false,
          ...(params.acceleration ? { acceleration: params.acceleration } : {}),
          ...(params.videoQuality ? { videoQuality: params.videoQuality } : {}),
        });
        const requestHash = createHash("sha256")
          .update(JSON.stringify({ ...body, image_url: undefined, end_image_url: undefined }))
          .update(start.bytes)
          .update(end ? end.bytes : Buffer.alloc(0))
          .digest("hex")
          .slice(0, 20);

        const priceUsd = price.estimate.amount;
        onUpdate?.({
          content: [{ type: "text" as const, text: `Submitting ${params.name} to Wan 2.2 turbo (${resolution}, $${priceUsd})…` }],
          details: { name: params.name, profileId: profile.profileId },
        });

        const client = createFalClient(falKey);
        const startedMs = Date.now();
        const heartbeat = setInterval(() => {
          onUpdate?.({
            content: [{ type: "text" as const, text: `Wan ${params.name}: waiting on fal… ${Math.round((Date.now() - startedMs) / 1000)}s` }],
            details: { name: params.name, elapsedMs: Date.now() - startedMs },
          });
        }, HEARTBEAT_MS);
        heartbeat.unref?.();

        let result;
        let reserveId: string | undefined;
        try {
          // On the unit's ledger, reserved at this resolution's price and settled at what fal reports.
          result = await services.money.paid(
            {
              ...price,
              purpose: `clip ${params.name}`,
              binding,
            },
            async (spend) => {
              reserveId = spend.reserveId;
              spend.sending();
              try {
                const generated = await client.submitAndWait({
                  // The unit's label is channel/series/episode: the key is what it was before the move.
                  idempotencyKey: `${call.unit.label.replaceAll("/", "-")}-${params.name}-${requestHash}`,
                  binding: { endpointId: profile.endpointId, contractVersion: profile.contractVersion, baseUrl: "" },
                  parameters: body,
                  timeoutMs: MAX_WAIT_MS,
                }, signal, { maxWaitMs: MAX_WAIT_MS });
                return { value: generated, cost: generated.cost, providerRequestId: generated.providerRequestId };
              } catch (e) {
                // Refused before submit, or by fal with a 4xx: nothing generated.
                // Anything else may have been billed and stays reserved.
                if (e instanceof FalValidationError || (e instanceof FalHttpError && e.status >= 400 && e.status < 500 && e.status !== 429)) {
                  spend.refused();
                }
                throw e;
              }
            },
          );
        } finally {
          clearInterval(heartbeat);
        }

        const output = result.outputs.find((o) => o.contentType.startsWith("video/")) ?? result.outputs[0];
        if (!output) throw new Error("Wan 2.2 completed without a video output");
        const data = await services.money.fetch(output.url, signal).catch((e: unknown) => {
          throw new Error(`Failed to download the Wan 2.2 clip (fal request ${result.providerRequestId}): ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        });

        const sha = (frame: Frame) => createHash("sha256").update(frame.bytes).digest("hex");
        const provenance = {
          version: 1,
          provider: "fal.ai",
          model: "Wan 2.2 A14B image-to-video turbo",
          endpointId: profile.endpointId,
          profileId: result.profileId,
          binding,
          schemaFingerprint: result.schemaFingerprint,
          providerRequestId: result.providerRequestId,
          reserveId,
          idempotencyKey: result.idempotencyKey,
          prompt: params.prompt,
          imagePath: params.imagePath,
          imageSha256: sha(start),
          ...(endRelative ? { endImagePath: endRelative, endImageSha256: sha(end!) } : {}),
          loop: Boolean(params.loop) || (endRelative !== undefined && endRelative === params.imagePath),
          resolution,
          aspectRatio,
          seed,
          enablePromptExpansion: params.enablePromptExpansion ?? false,
          ...(params.acceleration ? { acceleration: params.acceleration } : {}),
          ...(params.videoQuality ? { videoQuality: params.videoQuality } : {}),
          estimatedCost: { amount: priceUsd, currency: "USD" },
          cost: result.cost,
          outputUrl: output.url,
          outputSha256: createHash("sha256").update(data).digest("hex"),
          completedAt: result.completedAt.toISOString(),
        };
        await services.files.put([{ path: outputRelative, content: data }, { path: provenanceRelative, content: JSON.stringify(provenance, null, 2) }]);

        return {
          content: [{
            type: "text" as const,
            text: `✅ assets/video/wan/${params.name}.mp4 — ${(data.length / 1024 / 1024).toFixed(1)}MB, seed ${seed}, ` +
              `${result.cost ? `$${result.cost.amount}` : `~$${priceUsd}`} (${result.profileId})`,
          }],
          details: {
            outputPath,
            provenancePath,
            size: data.length,
            profileId: result.profileId,
            providerRequestId: result.providerRequestId,
            seed,
            cost: result.cost,
            estimatedCostUsd: priceUsd,
          },
        };
      },
    },
  ],
});

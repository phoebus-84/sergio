// ---------------------------------------------------------------------------
// A talking presenter: one photo and one voice recording to a video
// ---------------------------------------------------------------------------
// `pva_generate_avatar_speech` gives MiniMax H3 Max lip-sync (through fal) a
// picture of a person and an audio file, and gets back that person saying it.
// The video is as long as the audio, and is priced per second of it.
//
// Shaped like `pva_generate_wan_video`: paths are guarded, the call goes
// through fal's queue via @av/fal-media, it is reserved and settled on the
// episode's spend ledger (avg-91o), and the clip lands under the episode with
// a provenance sidecar. What differs:
//
// - the picture may live in a channel source (library/<channel>/sources/<name>),
//   where a presenter's look photos are kept for every episode to share;
// - the audio is a file, so both inputs are uploaded to fal's storage rather
//   than inlined;
// - the audio is measured here first: its length sets the price, and a length
//   the endpoint does not take is refused before anything is sent.
//
// Every number — prices, resolutions, the length limits, the long-video
// surcharge, the picture's shape — is read from the profile in @av/fal-media.
//
// It makes a person say words they did not say. So, as a cloned voice does
// (voiceConsentPath), it needs a consent record the operator wrote, bound to
// this photograph by its hash, before anything is uploaded; and the clip's
// provenance says which record allowed it.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import { fileInput, refusedAsList, regularFile } from "@av/media-input";
import { ffprobeOf } from "@av/media-input/programs";
import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  createFalClient,
  FalHttpError,
  FalValidationError,
  H3_MAX_LIP_SYNC,
  minimaxH3MaxLipSync,
  type H3MaxLipSyncResolution,
} from "@av/fal-media";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { ownSound, type OwnSound } from "@studio/episode";
import { fetchOwed } from "./paid-work.js";
import { resolveConfig } from "./config.js";
import { guardEpisodePath, readCheckedFile, writePlace } from "./trust-guards.js";
import { guardWorkspacePath, workspaceOf } from "./workspace-target.js";
import { falCall, paidCall, providerCost, type PaidPrice } from "./spend.js";
import { jsonText, putInUnit } from "./unit-writes.js";
import { modelFor, notHere, unitOf, type Chosen } from "./model-choice.js";
import { falId, runsOnly } from "./model-runs.js";
import type { ToolRoles } from "./tool-roles.js";

export const AVATAR_SPEECH_TOOL = "pva_generate_avatar_speech";
export const AVATAR_PROFILE = minimaxH3MaxLipSync;
/** What the tool asks a model for (ADR-0092). */
export const AVATAR_ROLES: ToolRoles = {
  asks: { "from a picture and a recording": { role: "picture-that-speaks", files: { imagePath: "source", audioPath: "speech" } } },
  besides: { likenessConsentPath: "the record of the person's consent" },
  picks: { how: "choice", runs: runsOnly(falId(AVATAR_PROFILE)) },
};
/** The model for a unit's talking picture: what is chosen there, refused when it is not the one this tool can ask. */
export const avatarModel = (libraryRoot: string, unit: { channel: string; series?: string; episode?: string }): Chosen =>
  modelFor(libraryRoot, { role: "picture-that-speaks", unit: unitOf(unit), runs: runsOnly(falId(AVATAR_PROFILE)) });
export const AVATAR_RESOLUTIONS = Object.keys(H3_MAX_LIP_SYNC.pricesPerSecondUsd) as [H3MaxLipSyncResolution, ...H3MaxLipSyncResolution[]];

const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const HEARTBEAT_MS = 15_000;
const MAX_WAIT_MS = 900_000;
const IMAGE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([".wav", ".mp3", ".m4a"]);

const usd = (amount: number) => `$${Number(amount.toFixed(4))}`;

/** "480P $0.05, 768P $0.08, …" — the profile's prices, for descriptions and messages. */
export function avatarPriceList(): string {
  return AVATAR_RESOLUTIONS.map((r) => `${r} ${usd(H3_MAX_LIP_SYNC.pricesPerSecondUsd[r])}`).join(", ");
}

/** What the tool says about its price and limits, from the profile. */
export function avatarTerms(): string {
  const { longVideo, audioSeconds } = H3_MAX_LIP_SYNC;
  return `per second of audio: ${avatarPriceList()}; ×${longVideo.priceMultiplier} when the audio is longer than ${longVideo.overSeconds} s; ` +
    `audio ${audioSeconds.min}–${audioSeconds.max} s`;
}

/** The call and its price: this resolution's, for this much audio. */
export function avatarPrice(resolution: H3MaxLipSyncResolution, audioSeconds: number): PaidPrice {
  return falCall("video.generate", AVATAR_PROFILE, { resolution }, { seconds: audioSeconds });
}

const NO_CONSENT = "pva_generate_avatar_speech needs likenessConsentPath: a consent record the operator wrote for this photograph. Without one, stop and ask the operator";

/** Refuses what can be refused from the parameters alone: read by the tool and by pva_estimate_cost. */
export function checkAvatar(p: { shotId?: string; likenessConsentPath?: string; resolution?: H3MaxLipSyncResolution }): void {
  if (p.shotId !== undefined && !SAFE_NAME.test(p.shotId)) throw new Error("shotId must contain only letters, numbers, underscores and hyphens (max 64)");
  if (p.likenessConsentPath !== undefined && !p.likenessConsentPath.trim()) throw new Error(NO_CONSENT);
  if (p.resolution !== undefined && !AVATAR_RESOLUTIONS.includes(p.resolution)) throw new Error(`lip-sync does not offer ${String(p.resolution)}: ${AVATAR_RESOLUTIONS.join(", ")}`);
}

export interface AvatarRequest {
  imageUrl: string;
  audioUrl: string;
  resolution: H3MaxLipSyncResolution;
  seed: number;
  enableTranscription?: boolean;
}

/** The request body fal's lip-sync endpoint takes, from the tool's parameters. */
export function avatarRequestBody(r: AvatarRequest): Record<string, unknown> {
  return {
    image_url: r.imageUrl,
    audio_url: r.audioUrl,
    resolution: r.resolution,
    seed: r.seed,
    ...(r.enableTranscription === undefined ? {} : { enable_transcription: r.enableTranscription }),
    enable_safety_checker: true,
  };
}

/** Why an audio length cannot be sent, or null when it can. Limits are the profile's. */
export function avatarAudioProblem(seconds: number): string | null {
  const { min, max } = H3_MAX_LIP_SYNC.audioSeconds;
  const length = `${seconds.toFixed(2)} s`;
  if (seconds < min) return `the audio is ${length} long; lip-sync needs at least ${min} s: join it with the next line, or add room tone, then try again`;
  if (seconds > max) return `the audio is ${length} long; one call takes at most ${max} s: cut it at a pause into parts of ${min}–${max} s and make one clip per part`;
  return null;
}

/** Why a picture's shape cannot be sent, or null when it can. */
export function avatarImageProblem(width: number, height: number): string | null {
  const { min, max } = H3_MAX_LIP_SYNC.imageAspectRatio;
  const ratio = width / height;
  if (ratio >= min && ratio <= max) return null;
  return `the image is ${width}×${height} (width/height ${ratio.toFixed(2)}); lip-sync takes ${min}–${max}: crop it first`;
}

export const LIKENESS_SOURCES = ["self", "licensed", "synthetic"] as const;

export interface LikenessConsent {
  path: string;
  sha256: string;
  source: (typeof LIKENESS_SOURCES)[number];
  recordedAt: string;
  imageSha256: string;
}

/**
 * The consent record for the face in a photograph, held to its shape and to
 * this photograph. Throws when it does not allow this clip. The operator
 * writes it; nothing here creates or confirms one.
 *
 *   { "confirmed": true, "source": "self" | "licensed" | "synthetic",
 *     "statement": "who agreed to be shown speaking, and to what use",
 *     "license_or_terms": "…", "recorded_at": "<ISO date>", "image_sha256": "<the photo's>" }
 */
export function likenessConsent(recordBytes: Buffer, recordPath: string, imageSha256: string): LikenessConsent {
  if (recordBytes.length > 16_384) throw new Error("likeness consent record exceeds 16 KiB");
  let value: unknown;
  try {
    value = JSON.parse(recordBytes.toString("utf-8"));
  } catch {
    throw new Error("likeness consent must be a JSON object");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("likeness consent must be a JSON object");
  const c = value as Record<string, unknown>;
  if (c.confirmed !== true || typeof c.source !== "string" || !(LIKENESS_SOURCES as readonly string[]).includes(c.source) ||
      typeof c.statement !== "string" || c.statement.length < 10 || c.statement.length > 1000 ||
      typeof c.license_or_terms !== "string" || c.license_or_terms.length < 2 || c.license_or_terms.length > 500 ||
      typeof c.recorded_at !== "string" || !Number.isFinite(Date.parse(c.recorded_at))) {
    throw new Error(`likeness consent needs confirmed:true, source (${LIKENESS_SOURCES.join(", ")}), statement (10–1000 chars), license_or_terms (2–500 chars), and recorded_at`);
  }
  if (c.image_sha256 !== imageSha256) throw new Error("likeness consent does not match this photograph: its image_sha256 is another's");
  return {
    path: recordPath.replace(/\\/g, "/"), sha256: createHash("sha256").update(recordBytes).digest("hex"),
    source: c.source as LikenessConsent["source"], recordedAt: c.recorded_at, imageSha256,
  };
}

interface Measured { durationSeconds?: number; width?: number; height?: number }

/** The sound a clip is made to say, as the engine's own copy: fal bills its seconds, so it is what is measured, priced and sent (ADR-0115). */
export const avatarSound = (file: string, signal?: AbortSignal): Promise<OwnSound> =>
  ownSound(regularFile(file), { mostSeconds: H3_MAX_LIP_SYNC.audioSeconds.max, ...(signal ? { signal } : {}) });

/** A file's length and frame size by ffprobe. */
export function measure(file: string, signal?: AbortSignal): Promise<Measured> {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobeOf(),
      ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", ...fileInput(regularFile(file))],
      { windowsHide: true, timeout: 30_000, ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        if (error && signal?.aborted) return reject(signal.reason);
        if (error) return reject(new Error(`ffprobe could not read ${basename(file)}: ${refusedAsList(stderr) ?? (stderr.trim().split("\n").pop() || (error.killed ? "it did not answer in 30 s" : `it ended with ${error.code}`))}`));
        try {
          const data = JSON.parse(stdout) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
          const picture = data.streams?.find((s) => s.width && s.height);
          const duration = Number(data.format?.duration);
          resolve({
            ...(picture ? { width: picture.width!, height: picture.height! } : {}),
            ...(Number.isFinite(duration) && duration > 0 ? { durationSeconds: duration } : {}),
          });
        } catch {
          reject(new Error(`ffprobe gave no measurements for ${basename(file)}`));
        }
      },
    );
  });
}

export function registerAvatarTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
  const profile = AVATAR_PROFILE;
  const defaultResolution = H3_MAX_LIP_SYNC.defaultResolution;

  pi.registerTool({
    name: AVATAR_SPEECH_TOOL,
    label: "Generate Avatar Speech",
    description:
      "Make a person in a photo say an audio file: MiniMax H3 Max lip-sync through fal.ai (photo + audio → talking video, " +
      `as long as the audio). Paid, ${avatarTerms()}; reserved on the episode's spend ledger at price × the audio's length. ` +
      "The photo is an episode file, or with imageSource a file of a channel source (library/<channel>/sources/<name>), " +
      "where a presenter's look photos are shared by every episode. " +
      "It makes a person say words they did not say: it needs likenessConsentPath, a consent record the operator wrote for this photograph " +
      "(bound to it by image_sha256). Never create or confirm that record on the operator's behalf; without one, stop and ask. " +
      "Saves assets/video/<shotId>.mp4 and <shotId>.provenance.json in the episode. Check pva_budget_status first.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      shotId: Type.String({ description: "Safe clip name (letters, digits, _ and -), the MP4's filename" }),
      imagePath: Type.String({ description: "The photo of the person (png, jpg or webp): episode-relative, or relative to the source when imageSource is given" }),
      imageSource: Type.Optional(Type.String({ description: "A channel source's name: imagePath is then read from library/<channel>/sources/<name>/" })),
      likenessConsentPath: Type.String({
        description: "The consent record for the face in the photo, where the photo is read from (the episode, or the source when imageSource is given): JSON the operator " +
          `wrote with confirmed:true, source (${LIKENESS_SOURCES.join(" | ")}), statement, license_or_terms, recorded_at and image_sha256 of this photo. Never write or confirm it yourself`,
      }),
      audioPath: Type.String({ description: `Episode-relative audio the person says (wav, mp3 or m4a), ${H3_MAX_LIP_SYNC.audioSeconds.min}–${H3_MAX_LIP_SYNC.audioSeconds.max} s` }),
      resolution: Type.Optional(StringEnum(AVATAR_RESOLUTIONS, { default: defaultResolution, description: `Sets the price per second: ${avatarPriceList()}` })),
      seed: Type.Optional(Type.Integer({ minimum: 0, description: "Omitted: one is picked and recorded" })),
      enableTranscription: Type.Optional(Type.Boolean({ description: "Let the model transcribe the audio to guide the mouth (the endpoint's default: on)" })),
      overwrite: Type.Optional(Type.Boolean({ default: false, description: "Replace an existing clip of this shotId" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      checkAvatar(params);
      const chosen = avatarModel(LIBRARY_ROOT, params);
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);

      // The photo: in the episode, or in a channel source.
      let imageFull: string;
      /** The unit the photograph is checked in: what it is read against before it is sent. */
      let imageUnit: string;
      if (params.imageSource !== undefined) {
        const source = workspaceOf(LIBRARY_ROOT, { channel: params.channel, source: params.imageSource });
        const guard = await guardWorkspacePath(LIBRARY_ROOT, source, params.imagePath);
        if (!guard.allowed) throw new Error(guard.reason ?? `Image path rejected: ${params.imagePath}`);
        imageFull = guard.resolved!;
        imageUnit = source.dir;
      } else {
        const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.imagePath);
        if (!guard.allowed) throw new Error(guard.reason ?? `Image path rejected: ${params.imagePath}`);
        imageFull = guard.resolved!;
        imageUnit = dir;
      }
      // The consent record is read from where the photograph is: beside the looks it allows.
      if (typeof params.likenessConsentPath !== "string") {
        throw new Error(NO_CONSENT);
      }
      let consentFull: string;
      if (params.imageSource !== undefined) {
        const source = workspaceOf(LIBRARY_ROOT, { channel: params.channel, source: params.imageSource });
        const guard = await guardWorkspacePath(LIBRARY_ROOT, source, params.likenessConsentPath);
        if (!guard.allowed) throw new Error(guard.reason ?? `Consent path rejected: ${params.likenessConsentPath}`);
        consentFull = guard.resolved!;
      } else {
        const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.likenessConsentPath);
        if (!guard.allowed) throw new Error(guard.reason ?? `Consent path rejected: ${params.likenessConsentPath}`);
        consentFull = guard.resolved!;
      }
      if (!existsSync(consentFull) || !statSync(consentFull).isFile()) {
        throw new Error(`there is no consent record ${params.likenessConsentPath}: the operator writes one for this photograph before it is made to speak`);
      }
      const imageLabel = params.imageSource !== undefined ? `sources/${params.imageSource}/${params.imagePath}` : params.imagePath;
      if (!existsSync(imageFull) || !statSync(imageFull).isFile()) throw new Error(`Image not found: ${imageLabel}`);
      const imageType = IMAGE_TYPES[extname(imageFull).toLowerCase()];
      if (!imageType) throw new Error(`Unsupported image type: ${extname(imageFull) || "no extension"} (png, jpg or webp)`);

      const audioGuard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.audioPath);
      if (!audioGuard.allowed) throw new Error(audioGuard.reason ?? `Audio path rejected: ${params.audioPath}`);
      const audioFull = audioGuard.resolved!;
      if (!existsSync(audioFull) || !statSync(audioFull).isFile()) throw new Error(`Audio not found: ${params.audioPath}`);
      if (!AUDIO_EXTENSIONS.has(extname(audioFull).toLowerCase())) throw new Error(`Unsupported audio type: ${extname(audioFull) || "no extension"} (wav, mp3 or m4a)`);

      // Placed before anything is spent, and again at each write: a folder or a name linked out of the episode is refused for free.
      const videoDir = await writePlace(LIBRARY_ROOT, dir, join(dir, "assets", "video"));
      const outputPath = await writePlace(LIBRARY_ROOT, dir, join(videoDir, `${params.shotId}.mp4`));
      const provenancePath = await writePlace(LIBRARY_ROOT, dir, join(videoDir, `${params.shotId}.provenance.json`));
      // Before anything is spent: a name already taken is a mistake more often than a retake.
      if (existsSync(outputPath) && !params.overwrite) {
        throw new Error(`assets/video/${params.shotId}.mp4 already exists: pick another shotId, or pass overwrite: true`);
      }

      const resolution: H3MaxLipSyncResolution = params.resolution ?? defaultResolution;

      // Measured here, before any request: the audio's length is the video's, and the price's.
      const sound = await avatarSound(audioFull, signal);
      const audioSeconds = sound.seconds;
      const audioProblem = avatarAudioProblem(audioSeconds);
      if (audioProblem) throw new Error(`${params.audioPath}: ${audioProblem}`);
      const picture = await measure(imageFull, signal);
      if (!picture.width || !picture.height) throw new Error(`${imageLabel} is not a picture ffprobe can read`);
      const imageProblem = avatarImageProblem(picture.width, picture.height);
      if (imageProblem) throw new Error(`${imageLabel}: ${imageProblem}`);

      const config = await resolveConfig();
      if (!config.falKeyRef) throw notHere(LIBRARY_ROOT, chosen, "FAL_KEY env var not set", unitOf(params));

      // Sent to the provider: read as checked (#280).
      const imageBytes = await readCheckedFile(imageUnit, imageFull);
      const audioBytes = await readCheckedFile(dir, audioFull);
      const imageSha256 = createHash("sha256").update(imageBytes).digest("hex");
      const audioSha256 = createHash("sha256").update(audioBytes).digest("hex");
      // Before anything is uploaded: whose face this is, and what allows making it speak.
      const consent = likenessConsent(readFileSync(consentFull), params.likenessConsentPath, imageSha256);
      // fal does not report the seed through the client's result, so pick it
      // here: the provenance then always says how to make the same clip again.
      const seed = params.seed ?? randomInt(0, 2 ** 31 - 1);
      const settings = {
        resolution,
        seed,
        ...(params.enableTranscription === undefined ? {} : { enableTranscription: params.enableTranscription }),
      };
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ ...settings, imageSha256, audioSha256 }))
        .digest("hex")
        .slice(0, 20);

      const price = avatarPrice(resolution, audioSeconds);
      const priceUsd = price.estimate.estimate.micros / 1_000_000;
      const what = `${params.shotId} (${resolution}, ${audioSeconds.toFixed(1)} s, ~${usd(priceUsd)})`;
      onUpdate?.({
        content: [{ type: "text" as const, text: `Submitting ${what} to MiniMax H3 Max lip-sync…` }],
        details: { shotId: params.shotId, profileId: profile.profileId },
      });

      const client = createFalClient(config.falKeyRef);
      const startedMs = Date.now();
      const heartbeat = setInterval(() => {
        onUpdate?.({
          content: [{ type: "text" as const, text: `Avatar ${params.shotId}: waiting on fal… ${Math.round((Date.now() - startedMs) / 1000)}s` }],
          details: { shotId: params.shotId, elapsedMs: Date.now() - startedMs },
        });
      }, HEARTBEAT_MS);
      heartbeat.unref?.();

      let result;
      try {
        // Through the episode's spend ledger (avg-91o), reserved at this
        // resolution's price for this audio's length, settled at what fal reports.
        result = await paidCall(
          { libraryRoot: LIBRARY_ROOT, channel: params.channel, series: params.series, episode: params.episode },
          {
            ...price,
            purpose: `avatar ${params.shotId}`,
            binding: chosen.binding,
          },
          async (spend) => {
            try {
              // Uploads are free and come first: if one fails, nothing was generated.
              const imageUrl = await client.uploadFile({ bytes: imageBytes, fileName: `image${extname(imageFull).toLowerCase()}`, contentType: imageType }, signal);
              const audioUrl = await client.uploadFile({ bytes: sound.wav, fileName: "audio.wav", contentType: "audio/wav" }, signal);
              spend.sending();
              const generated = await client.submitAndWait({
                idempotencyKey: `${params.channel}-${params.series}-${params.episode}-${params.shotId}-${requestHash}`,
                binding: { endpointId: profile.endpointId, contractVersion: profile.contractVersion, baseUrl: "" },
                parameters: avatarRequestBody({ imageUrl, audioUrl, ...settings }),
                timeoutMs: MAX_WAIT_MS,
              }, signal, { maxWaitMs: MAX_WAIT_MS });
              return { value: generated, cost: providerCost(generated.cost), providerRequestId: generated.providerRequestId };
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
      if (!output) throw new Error("MiniMax H3 Max lip-sync completed without a video output");
      const data = await fetchOwed(output.url, signal).catch((e: unknown) => {
        throw new Error(`Failed to download the avatar clip (fal request ${result.providerRequestId}): ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      });

      const provenance = {
        version: 1,
        provider: "fal.ai",
        model: "MiniMax H3 Max lip-sync image-to-video",
        endpointId: profile.endpointId,
        profileId: result.profileId,
        binding: chosen.binding,
        schemaFingerprint: result.schemaFingerprint,
        providerRequestId: result.providerRequestId,
        idempotencyKey: result.idempotencyKey,
        shotId: params.shotId,
        imagePath: params.imagePath,
        ...(params.imageSource !== undefined ? { imageSource: params.imageSource } : {}),
        imageSha256,
        likenessConsent: consent,
        imageSize: { width: picture.width, height: picture.height },
        audioPath: params.audioPath,
        audioSha256,
        audioDurationSeconds: audioSeconds,
        resolution,
        seed,
        ...(params.enableTranscription === undefined ? {} : { enableTranscription: params.enableTranscription }),
        estimatedCost: { amount: priceUsd, currency: "USD" },
        cost: result.cost,
        outputUrl: output.url,
        outputSha256: createHash("sha256").update(data).digest("hex"),
        completedAt: result.completedAt.toISOString(),
      };
      await putInUnit(LIBRARY_ROOT, dir, [{ path: outputPath, content: data }, { path: provenancePath, content: jsonText(provenance) }]);

      return {
        content: [{
          type: "text" as const,
          text: `✅ assets/video/${params.shotId}.mp4 — ${(data.length / 1024 / 1024).toFixed(1)}MB, ${audioSeconds.toFixed(1)} s at ${resolution}, seed ${seed}, ` +
            `${result.cost ? `$${result.cost.amount}` : `~${usd(priceUsd)}`} (${result.profileId})` + sound.notes.map((note) => `\n⚠️ ${note}`).join(""),
        }],
        details: {
          outputPath,
          provenancePath,
          size: data.length,
          profileId: result.profileId,
          providerRequestId: result.providerRequestId,
          seed,
          resolution,
          audioDurationSeconds: audioSeconds,
          ...(sound.notes.length > 0 ? { sound: sound.notes } : {}),
          cost: result.cost,
          estimatedCostUsd: priceUsd,
        },
      };
    },
  });
}

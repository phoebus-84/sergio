// ---------------------------------------------------------------------------
// Capability tools: fal, TTS, graphics, composition
// ---------------------------------------------------------------------------
// Provider-neutral capability tools that let Pi orchestrate media production.
// Each tool calls the underlying service directly — Pi is a trusted local process.
// ---------------------------------------------------------------------------

import { shownIn } from "@av/start-environment";
import { fetchFrom } from "@av/public-fetch";
import { withFileMutationQueue, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFile, spawn, spawnSync } from "node:child_process";
import { engineTarget, hostsConfigOf, probeEngine, remoteRenderer, sharedRenderer, type RemoteRenderResult, type SharedRenderResult } from "@av/render-worker";
import { findMachine, LOCAL as LOCAL_MACHINE, place, type Machine, type Machines } from "@av/machines";
import { basename, dirname, extname, join, relative as relativePath } from "node:path";
import { answeringFor, fetchOwed, filesIn, madeFor, owe, type OwedFile } from "./paid-work.js";
import { resolveConfig, studioEnvironment, DEFAULT_TTS_WORKER_URL } from "./config.js";
import { fileInput, listOfFiles, refusedAsList, regularFile } from "@av/media-input";
import { PROGRAM_VARIABLES, ffmpegOf, ffprobeOf } from "@av/media-input/programs";
import { guardEpisodePath, guardPath, readCheckedFile, writePlace } from "./trust-guards.js";
import { inTurn } from "./in-turn.js";
import { noBrowserDetails } from "./coded-refusal.js";
import { runBy, runContext, runStep } from "./run-context.js";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import type { ResultNotMade } from "@studio/contracts/bindings/ts/journal-event.ts";
import type { TakeRefusal } from "@studio/contracts/bindings/ts/narration-takes.ts";
import { assetsAsked, severalOf } from "../mcp/made-assets.mjs";
import { notMadeOf, sayNotMade } from "./generations.js";
import { putNarration } from "./narration-put.js";
import { jsonText, keepInUnit, putInUnit, putKept, stagedFiles, withStaging, type KeptOutput, type Output } from "./unit-writes.js";
import { runsApart } from "./apart.js";
import { referenceGuide } from "./reference-guidance.js";
import { referenceLook } from "@studio/contracts/src/research.mjs";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { WORKSPACE_PARAMS, episodeOf, guardWorkspacePath, workspaceOf, type WorkspaceParams } from "./workspace-target.js";
import {
  loadVectorAnimationSpec,
  renderVectorAnimation,
  vectorFramesDir,
} from "./vector-animation.js";
import {
  NONVERBAL_EMOTIONS,
  synthesizeNonverbalBuzz,
} from "./nonverbal-audio.js";
import { MAX_SECONDS, MUSIC_KEYS, SOUND_DESCRIPTIONS, SOUND_KINDS, synthesizeSound } from "./procedural-sound.js";
import {
  composeMultitrackVideo,
  loadSoundCueSheet,
} from "./multitrack-compose.js";
import { CodexImageClient } from "@av/codex-image";
import {
  createFalClient, madeNothing,
  minimaxH3ImageToVideo,
  minimaxH3MaxTurboImageToVideo,
  type EndpointProfile,
} from "@av/fal-media";
import { falCall, includedCall, includedProfile, paidCall, providerCost, type PaidPrice, type PricedCall, type SpendCall } from "./spend.js";
import { COMFYUI_PROVIDER, comfyUiSpeechStatus, comfyUiSpeechTerms, comfyUiVoices, synthesizeWithComfyUi } from "./comfyui-speech.js";
import { ELEVENLABS_PROVIDER, elevenLabsSpeechTerms, synthesizeWithElevenLabs } from "./elevenlabs-speech.js";
import { QWEN_RENTED_PROVIDER, QWEN_SIZES, runQwenBatchRented, type QwenLine } from "./qwen-rented.js";
import { chooseExecutor } from "./executors.js";
import { studioMachines } from "./machines.js";
import { requireBuildable, sentBackAnswer } from "./spec-hold.js";
import { approvalAnswer, APPROVED_USD_PARAM, estimateLine } from "./rented.js";
import { rentedService } from "./rented-service.js";
import { comfyUiWorkflowsStatus } from "./comfyui-workflows.js";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { CODEX_PROVIDER } from "./image-provider.js";
import { modelFor, notHere, undeclaredLine, unitOf, type ModelBinding } from "./model-choice.js";
import { falId } from "./model-runs.js";
import { WORKER_PROVIDER, alignerFor, alignsHere, elevenLabsSpeaks, heldBy, speakerFor, speaksHere, spokenBy, voiceNeeded, type LoadedCheckpoint, type VoiceAsk } from "./speech-model.js";
import { checkBatch, checkPicture, IMAGE_ASPECTS, IMAGE_PROVIDERS, MAX_REFERENCES, type ImageChoice, type ImagePlan } from "./image-request.js";
import { needsFfmpeg } from "./media-programs.js";
import { pictureSize } from "./location-tools.js";
import { IMAGE_PROVENANCE_SUFFIX, type ImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { ELEVENLABS_KEY_NAME } from "@studio/contracts/src/provider-keys.mjs";
import { renderProgressBar } from "./render-progress.js";
import type { ToolRoles } from "./tool-roles.js";
import {
  assembleNarrationSegments,
  buildNarrationManifest,
  findFinalWav,
  silenceFromLegacyManifest,
  validateNarrationManifest,
  writeNarrationManifest,
  type NarrationSegmentInput,
  decideEditTimeline,
  EDIT_TIMELINE_PATH,
  alignTake,
  verifyTake,
  workerTranscriber,
  AlignError,
  registerTake,
  RegisterTakeError,
  elevenLabsAlignmentUsd,
  ALIGN_PROVIDERS,
  type AlignProvider,
  compareVersions,
  initEpisodeSpec,
  upgradeEpisodeSpec,
  makeLayoutSheet,
  recordSheetReading,
  sheetApprovalPolicy,
  proposeReference,
  musicReadiness,
  renderEpisode,
  writeEditTimeline,
  type Validation,
} from "@studio/episode";
import { askHeldTextSync, needHeldSync } from "@studio/contracts/src/held-files.mjs";

// ── Inline fal client (avoids dynamic import complexity in Pi) ──────────────

/** Most images pva_generate_images draws in one call. */
export const MAX_IMAGE_BATCH = 8;
/** How many results of one picture a call draws at most, to choose among (ADR-0106). */
const SEVERAL_IMAGES = severalOf("pva_generate_image")!;

/** What FFprobe says of a file of the unit: the file alone, no shell, for as long as the caller waits. */
function probeAsset(file: string, asked: string, signal?: AbortSignal): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(ffprobeOf(), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", ...fileInput(regularFile(file))],
      { encoding: "utf-8", windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        if (signal?.aborted) return reject(signal.reason);
        if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return reject(new Error("ffprobe was not found: install FFmpeg"));
        if (error) return reject(new Error(`${asked} cannot be read: ${refusedAsList(stderr) ?? (stderr.trim().split("\n").pop()?.replace(file, asked) || error.message)}`));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`ffprobe said nothing readable of ${asked}`)); }
      });
  });
}

/** An episode as a person reads it. */
const unitName = (unit: { channel: string; series: string; episode: string }) => `${unit.channel}/${unit.series}/${unit.episode}`;

/** Run a process without blocking the event loop; resolves with its exit status and output. */
function runProcess(command: string, args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf-8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf-8"); });
    child.on("error", (err) => resolve({ status: null, stdout, stderr: stderr + err.message }));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/**
 * Generate through an OpenAI ChatGPT/Codex plan.
 *
 * The token lives in Pi's model registry — it is the login the user already
 * did, and it is the one thing @av/codex-image cannot fetch for itself, which
 * is precisely why this glue is here and not in the package.
 */
interface CodexReferenceImage {
  data: Buffer;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
}

async function generateImageViaCodex(
  prompt: string,
  model: string,
  registry: { getApiKeyForProvider(provider: string): Promise<string | undefined> },
  cannot: (why: string) => Error,
  referenceImages: CodexReferenceImage[] = [],
  signal?: AbortSignal,
): Promise<{ data: Buffer; model: string; provider: string; revisedPrompt?: string; requestId?: string; extension: string }> {
  const token = await registry.getApiKeyForProvider(CODEX_PROVIDER);
  if (!token) {
    throw cannot(
      `no ${CODEX_PROVIDER} credential. Run /login in Pi and pick ChatGPT Plus/Pro ` +
        `(outside Pi, \`codex login\` or AVG_CODEX_TOKEN also work), ` +
        `or set this series' image.provider back to a fal model.`,
    );
  }

  const client = new CodexImageClient({ transport: { kind: "subscription", token } });
  const image = await client.generate({
    prompt,
    model,
    outputFormat: "png",
    ...(referenceImages.length > 0 ? { inputImages: referenceImages } : {}),
  }, signal);

  return {
    data: image.data,
    model: image.model,
    provider: image.provider,
    ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}),
    ...(image.requestId ? { requestId: image.requestId } : {}),
    extension: "png",
  };
}

function imageMimeType(filePath: string): CodexReferenceImage["mimeType"] {
  switch (extname(filePath).toLowerCase()) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".png":
      return "image/png";
    default:
      throw new Error(`Unsupported reference image type: ${extname(filePath) || "no extension"}`);
  }
}

function asDataUrl(filePath: string, bytes: Buffer): string {
  const mimeType = imageMimeType(filePath);
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

/** The most fal's answer to a picture may be: addresses and a few numbers, or a picture written in it. */
const MOST_FAL_ANSWER_BYTES = 64 * 1024 * 1024;

/**
 * One picture from fal, as planned (image-request.ts). `signal` stops the
 * waiting, not fal: a call given up after it was sent keeps its price on the
 * ledger, or a budget could be drawn past by cancelling. Only one given up
 * before it was sent releases its reservation.
 */
async function generateImage(
  prompt: string,
  plan: Extract<ImagePlan, { provider: "fal" }>,
  spend: SpendCall,
  signal: AbortSignal | undefined,
  answered: (files: OwedFile[]) => void,
  cannot: (why: string) => Error,
): Promise<{ data: Buffer; seed?: number }> {
  const apiKey = (await resolveConfig()).falKeyRef;
  if (!apiKey) throw cannot("FAL_KEY env var not set");
  if (signal?.aborted) throw new Error("cancelled before anything was sent to fal: nothing was made or spent");

  // From here a failure may have been billed (avg-91o): the ledger settles
  // it at the estimate unless the provider answers with a refusal below.
  spend.sending();
  let result: { images: Array<{ url: string; content_type?: string }>; seed?: number };
  let refused = false;
  const cancelled = (cause: unknown) => new Error("cancelled: stopped waiting for fal and kept no picture. The request had been sent, so fal may have made the picture and billed it: its estimated price stays on the ledger", { cause });
  try {
    // The key and the prompt are for this host: a redirect to another is refused.
    const res = await fetchFrom(["fal.run"], `https://fal.run/${plan.model}`, {
      method: "POST",
      maxBytes: MOST_FAL_ANSWER_BYTES,
      headers: {
        "Authorization": `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt, ...plan.request }),
      ...(signal ? { signal } : {}),
    });

    if (!res.ok) {
      // A 4xx is fal declining the request — nothing generated, nothing billed.
      // A 5xx or 429 says nothing about whether work was done, so it settles.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        refused = true;
        spend.refused();
      }
      const err = await res.json().catch(() => ({})) as any;
      throw new Error(`fal.ai error: ${res.status} ${err?.detail ?? res.statusText}`);
    }
    result = await res.json() as typeof result;
  } catch (e) {
    throw signal?.aborted && !refused ? cancelled(e) : e;
  }
  if (!result.images?.[0]) throw new Error("fal.ai returned no images");
  // Made from here: what breaks off the fetching of it leaves its address.
  answered(filesIn({ url: result.images[0].url }, "picture"));

  try {
    const data = await fetchOwed(result.images[0].url, signal).catch((e: unknown) => {
      throw new Error(`Failed to download image: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    });
    const seed = result.seed ?? plan.seed;
    return { data, ...(seed !== undefined ? { seed } : {}) };
  } catch (e) {
    throw signal?.aborted ? cancelled(e) : e;
  }
}

/** A price as a picture's record keeps it: what the ledger settles, as neither provider reports one for a picture. */
function pictureCost(call: PricedCall): ImageProvenance["cost"] {
  if (call.estimate === "included") return { basis: "subscription", amount: 0, currency: "USD", profile: includedProfile(call.model) };
  const { estimate, priced, profile } = call.estimate;
  return priced ? { basis: "estimate", amount: estimate.micros / 1_000_000, currency: estimate.currency, profile } : { basis: "unpriced", profile };
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

// ── TTS synthesis ──────────────────────────────────────────────────────────

/** Who can speak for pva_synthesize_speech; the first is the default, and never replaced silently. */
export const SPEECH_PROVIDERS = [WORKER_PROVIDER, COMFYUI_PROVIDER, ELEVENLABS_PROVIDER, QWEN_RENTED_PROVIDER] as const;
/** The Qwen3-TTS CustomVoice speakers the worker's model knows, and its aliases (avg-vzb). */
export const QWEN_SPEAKERS = ["aiden", "dylan", "eric", "ono_anna", "ryan", "serena", "sohee", "uncle_fu", "vivian"] as const;
export const QWEN_SPEAKER_ALIASES = ["default", "narrator", "girl", "grandmother", "wolf", "woodcutter"] as const;
/** The languages the worker's /synthesize accepts. */
export const QWEN_LANGUAGES = [
  "auto", "chinese", "english", "german", "italian", "portuguese", "spanish", "japanese", "korean", "french", "russian",
  "beijing_dialect", "sichuan_dialect",
] as const;

/** What the worker answered for one synthesis: kept beside the WAV as its receipt. */
interface WorkerSynthesis {
  job_id: string;
  wav_path: string;
  duration_sec: number;
  text_hash?: string;
  provider_mode?: string;
  actual_speaker?: string | null;
  model_path?: string | null;
  model_identity_sha256?: string | null;
  model_source?: LoadedCheckpoint | null;
  created_at?: string;
  completed_at?: string | null;
  runtime?: Record<string, unknown> | null;
}

/** How the model samples, when the caller names it; the worker's defaults otherwise. */
interface Sampling { temperature?: number; repetitionPenalty?: number }

/** Refused here, before a synthesis is paid for in time: the worker's own bounds. */
function samplingOf(params: Sampling): Sampling {
  const { temperature, repetitionPenalty } = params;
  if (temperature !== undefined && !(temperature > 0 && temperature <= 2)) throw new Error(`temperature ${temperature} is outside (0, 2]`);
  if (repetitionPenalty !== undefined && !(repetitionPenalty >= 1 && repetitionPenalty <= 3)) throw new Error(`repetitionPenalty ${repetitionPenalty} is outside [1, 3]`);
  return { ...(temperature !== undefined ? { temperature } : {}), ...(repetitionPenalty !== undefined ? { repetitionPenalty } : {}) };
}

/** The worker's names for them. */
const samplingBody = (s: Sampling) => ({
  ...(s.temperature !== undefined ? { temperature: s.temperature } : {}),
  ...(s.repetitionPenalty !== undefined ? { repetition_penalty: s.repetitionPenalty } : {}),
});

/** Waits on the voice worker until it answers or the call is cancelled, and then says so. */
async function untilCancelled<T>(signal: AbortSignal | undefined, wait: () => Promise<T>): Promise<T> {
  try {
    return await wait();
  } catch (e) {
    if (!signal?.aborted) throw e;
    throw new Error("cancelled: stopped waiting for the voice worker and wrote nothing. It is local and free, so nothing was reserved; the worker may still finish the line it was on", { cause: e });
  }
}

async function synthesizeSpeech(
  text: string, voice: string, speed: number, instruct?: string, language?: string, sampling: Sampling = {}, seed?: number, signal?: AbortSignal,
): Promise<{ audioPath: string; durationSec: number; result: WorkerSynthesis }> {
  const ttsUrl = process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL;

  const reqBody: Record<string, unknown> = { text, voice, speed, ...samplingBody(sampling), ...(seed !== undefined ? { seed } : {}) };
  if (instruct) reqBody.instruct = instruct;
  if (language) reqBody.language = language;

  const res = await untilCancelled(signal, () => fetch(`${ttsUrl}/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reqBody),
    ...(signal ? { signal } : {}),
  }));

  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as any;
    throw new Error(`TTS error: ${res.status} ${typeof err?.detail === "string" ? err.detail : JSON.stringify(err?.detail ?? res.statusText)}`);
  }

  const body = await untilCancelled(signal, () => res.json()) as { ok: boolean; result?: WorkerSynthesis & { error?: string | null } };
  if (!body.ok || !body.result?.wav_path) {
    throw new Error(`TTS synthesis failed: ${body.result?.error ?? JSON.stringify(body)}`);
  }
  return { audioPath: body.result.wav_path, durationSec: body.result.duration_sec, result: body.result };
}

/** What an enrolled clone voice said: the worker's clone synthesis (POST /voices/{id}/synthesize). */
interface CloneSynthesis {
  synthesis_id: string;
  voice_id: string;
  voice_revision_sha256: string;
  provider_mode: string;
  model_size: string;
  model_profile: string;
  model_revision?: string | null;
  model_identity_sha256?: string | null;
  model_source?: LoadedCheckpoint | null;
  reference_audio_sha256: string;
  reference_text_sha256: string;
  seed?: number | null;
  wav_path: string;
  wav_sha256: string;
  duration_seconds: number;
  created_at?: string;
  warning?: string | null;
  runtime?: Record<string, unknown> | null;
}

/** Which model spoke, when its record cannot say: why, for the answer. */
const undeclared = ({ declared, note }: ModelBinding): string => (declared || !note ? "" : ` ⚠️ ${note}`);

const CLONE_LANGUAGES: Record<string, string> = { auto: "auto", italian: "italian", english: "english", german: "german", french: "french", spanish: "spanish", portuguese: "portuguese", russian: "russian", japanese: "japanese", korean: "korean", chinese: "chinese" };

/** A clone voice speaks through the Base model, with the reference the operator enrolled with consent; never a fallback to a preset. */
async function synthesizeWithClone(voiceId: string, text: string, language: string | undefined, seed: number | undefined, sampling: Sampling = {}, signal?: AbortSignal): Promise<CloneSynthesis> {
  const ttsUrl = process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL;
  const body = { text, language: CLONE_LANGUAGES[language ?? "auto"] ?? "auto", model_size: "1.7B", ...(seed !== undefined ? { seed } : {}), ...samplingBody(sampling) };
  const res = await untilCancelled(signal, () => fetch(`${ttsUrl}/voices/${encodeURIComponent(voiceId)}/synthesize`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
  }));
  const out = await untilCancelled(signal, () => res.json().catch((e: unknown) => { if (signal?.aborted) throw e; return {}; })) as CloneSynthesis & { error?: string; detail?: unknown };
  if (!res.ok || !out.wav_path) {
    throw new Error(`clone voice ${voiceId}: ${res.status} ${out.error ?? (typeof out.detail === "string" ? out.detail : JSON.stringify(out.detail ?? res.statusText))}`);
  }
  return out;
}

/** What pva_synthesize_speech is asked, as far as it can be refused from the parameters alone: read by the tool and by pva_estimate_cost. */
export interface SpeechAsk extends Sampling { sceneId?: string; text?: string; voice?: string; speed?: number; instruct?: string; lines?: unknown[]; modelSize?: string; machine?: string; voiceId?: string; [input: string]: unknown }

const CLONE_VOICE = /^clone:([0-9a-f-]{36})$/i;

/** Refuses a provider there is not, and what only a rented machine or a workstation takes. */
export function checkSpeechPlace(p: SpeechAsk, provider: string): void {
  if (!(SPEECH_PROVIDERS as readonly string[]).includes(provider)) throw new Error(`unsupported speech provider: ${provider}`);
  if (p.lines !== undefined && provider !== QWEN_RENTED_PROVIDER) throw new Error(`lines is for provider "${QWEN_RENTED_PROVIDER}" on a rented machine`);
  if (p.modelSize !== undefined && provider !== QWEN_RENTED_PROVIDER) throw new Error(`modelSize is for provider "${QWEN_RENTED_PROVIDER}" on a rented machine`);
  if (p.machine !== undefined && provider !== QWEN_RENTED_PROVIDER && provider !== COMFYUI_PROVIDER) {
    throw new Error(`machine is for provider "${QWEN_RENTED_PROVIDER}" (a rented machine) or "${COMFYUI_PROVIDER}" (a fixed workstation's ComfyUI); this call speaks with ${provider}`);
  }
}

/**
 * The machine a line is spoken on, when the call or a setting names one: a
 * rented one for Qwen, a fixed workstation for ComfyUI, undefined for here.
 * Refuses one that is not there, and one of the other kind.
 */
export function speechMachine(libraryRoot: string, unit: { channel: string; series?: string }, asked: string | undefined, provider: string): Machine | undefined {
  const choice = provider === QWEN_RENTED_PROVIDER
    ? chooseExecutor(libraryRoot, "speech", asked, { channel: unit.channel, ...(unit.series !== undefined ? { series: unit.series } : {}) })
    : { executor: asked, from: "call" as const };
  const named = choice.executor && choice.executor !== LOCAL_MACHINE ? findMachine(studioMachines(libraryRoot), choice.executor) : undefined;
  if (choice.executor && choice.executor !== LOCAL_MACHINE && !named) {
    throw new Error(`there is no machine "${choice.executor}"${choice.from === "call" ? "" : ` (the ${choice.from}'s executors.speech)`} in the library's machines file`);
  }
  if (provider === COMFYUI_PROVIDER && named?.provision) {
    throw new Error(`${named.name} is rented: speak on it with provider "${QWEN_RENTED_PROVIDER}" (every line in one batched machine run)`);
  }
  if (provider === QWEN_RENTED_PROVIDER && named && !named.provision) {
    throw new Error(`${named.name} is a fixed workstation: provider "${QWEN_RENTED_PROVIDER}" speaks on a rented machine; for its ComfyUI use provider "${COMFYUI_PROVIDER}" with machine "${named.name}"`);
  }
  return named;
}

/** Refuses what Qwen on a rented machine does not take. */
export function checkRentedSpeech(p: SpeechAsk): void {
  const notHere = (["voiceId", "model", "languageCode", "voiceSettings", "cleanReference", "referenceStart", "referenceDuration", "voiceDesign", "saveVoiceAs", "temperature", "repetitionPenalty"] as const).filter((k) => p[k] !== undefined);
  if (notHere.length > 0) throw new Error(`${notHere.join(", ")} ${notHere.length > 1 ? "are" : "is"} not taken by Qwen on a rented machine (voice or a reference, language, instruct and seed are)`);
  if (p.speed !== undefined && p.speed !== 1) throw new Error("speed must be 1.0: Qwen does not change speed");
  if (p.lines && (p.sceneId !== undefined || p.text !== undefined || p.voice !== undefined || p.referenceAudioPath !== undefined)) {
    throw new Error("with lines, each line carries its own sceneId, text and voice: drop the top-level ones");
  }
}

/** Refuses what the provider of one line spoken here, on ComfyUI or by ElevenLabs does not take. */
export function checkSpeech(p: SpeechAsk, provider: string): void {
  if (p.lines) throw new Error("lines needs a rented machine (machine, or the unit's executors.speech); on this machine speak one line per call");
  if (p.sceneId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p.sceneId)) {
    throw new Error("sceneId must contain only letters, numbers, underscores, and hyphens");
  }
  const comfyUiOnly = (["referenceAudioPath", "voiceConsentPath", "referenceText", "cleanReference", "referenceStart", "referenceDuration", "saveVoiceAs", "voiceDesign"] as const).filter((k) => p[k] !== undefined);
  if (provider !== COMFYUI_PROVIDER && comfyUiOnly.length > 0) {
    throw new Error(`${comfyUiOnly.join(", ")} ${comfyUiOnly.length > 1 ? "are" : "is"} for provider "${COMFYUI_PROVIDER}", and this call speaks with ${provider}: add provider: "${COMFYUI_PROVIDER}" to use the ComfyUI server, or drop ${comfyUiOnly.length > 1 ? "them" : "it"}`);
  }
  const elevenLabsOnly = (["voiceId", "model", "languageCode", "voiceSettings"] as const).filter((k) => p[k] !== undefined);
  if (provider !== ELEVENLABS_PROVIDER && elevenLabsOnly.length > 0) {
    throw new Error(`${elevenLabsOnly.join(", ")} ${elevenLabsOnly.length > 1 ? "are" : "is"} for provider "${ELEVENLABS_PROVIDER}", and this call speaks with ${provider}: add provider: "${ELEVENLABS_PROVIDER}" to use ElevenLabs (paid), or drop ${elevenLabsOnly.length > 1 ? "them" : "it"}`);
  }
  if (provider === ELEVENLABS_PROVIDER) {
    const qwenOnly = (["voice", "temperature", "repetitionPenalty", "language", "speed", "instruct"] as const).filter((k) => p[k] !== undefined);
    if (qwenOnly.length > 0) throw new Error(`${qwenOnly.join(", ")} ${qwenOnly.length > 1 ? "are" : "is"} for the local worker; ElevenLabs takes voiceId, model, languageCode, seed and voiceSettings (direction goes in the text as [tags])`);
    if (!p.voiceId) throw new Error(`provider "${ELEVENLABS_PROVIDER}" needs voiceId: the ElevenLabs voice that speaks`);
    return;
  }
  if (provider === COMFYUI_PROVIDER && p.speed !== undefined && p.speed !== 1) throw new Error("speed must be 1.0: Qwen does not change speed");
  samplingOf(p);
  if (provider === COMFYUI_PROVIDER) return;
  const voice = p.voice ?? "default";
  if (voice.startsWith("clone:")) {
    if (!CLONE_VOICE.test(voice)) throw new Error(`"${voice}" is not clone:<voice id>; list the enrolled voices with pva_voices`);
    if (p.instruct) throw new Error("a clone voice takes no instruct: its manner is the reference's");
  }
}

// ── Narration ──────────────────────────────────────────────────────────────

const NARRATION_MANIFEST = "artifacts/narration/narration-manifest.json";

export function canonicalNarrationPath(episodeDir: string): string | null {
  const manifestPath = join(episodeDir, "artifacts", "narration", "narration-manifest.json");
  const text = askHeldTextSync("record", manifestPath, NARRATION_MANIFEST);
  if (text === null) return null;
  const manifest = JSON.parse(text) as any;
  const finalWav = manifest.finalWav ?? manifest.final_wav;
  if (typeof finalWav?.path !== "string" || finalWav.path.length === 0) {
    throw new Error("Canonical narration manifest has no final WAV path");
  }
  const resolved = finalWav.path.startsWith("/") ? finalWav.path : join(episodeDir, finalWav.path);
  if (!existsSync(resolved)) throw new Error(`Canonical narration final WAV is missing: ${resolved}`);

  // Composition needs only the final WAV, so a manifest that names one is
  // usable here even when the rest of it is not canonical. Everything else
  // reading this episode needs `entries`, and skips a manifest without them
  // without saying so — which is how a manifest describing eleven complete
  // segments read, everywhere but here, as no narration at all.
  const problems = validateNarrationManifest(manifest);
  if (problems.length > 0) {
    console.warn(
      `narration-manifest.json is not canonical and will be ignored by the studio: ${problems.join("; ")}. `
      + "Run pva_write_narration_manifest to rewrite it.",
    );
  }
  return resolved;
}

// ── Tools ───────────────────────────────────────────────────────────────────

const H3_TOOL = "pva_generate_minimax_h3_video";
/** What the H3 clip tool asks a model for (ADR-0092). */
export const H3_ROLES: ToolRoles = {
  asks: {
    "from the opening picture": { role: "clip-from-first-frame", files: { firstFramePath: "first-frame" } },
    "with a closing picture": { role: "clip-between-frames", files: { firstFramePath: "first-frame", lastFramePath: "last-frame" } },
  },
  picks: { how: "own" },
};

/** What the speech tool asks a model for, whoever speaks. */
export const SPEECH_ROLES: ToolRoles = {
  asks: {
    "in a voice of the model's, or one saved": { role: "speech-from-text" },
    "like a recording": { role: "speech-like-a-sample", files: { referenceAudioPath: "voice-sample" } },
    "like a recording whose words are known": { role: "speech-like-a-transcribed-sample", files: { referenceAudioPath: "voice-sample" } },
    "in a voice enrolled": { role: "speech-like-a-transcribed-sample", held: "the recording and its words, given to the worker when the voice was enrolled" },
    "in a voice described": { role: "speech-in-a-described-voice" },
  },
  besides: { voiceConsentPath: "the record of the owner's consent", voiceSettings: "settings, sent as they are" },
  picks: { how: "choice", by: "provider", runs: speaksHere, needs: voiceNeeded },
};

/** What aligning a take asks a model for, a provider's or the worker's own, which is no model of the list. */
export const ALIGN_ROLES: ToolRoles = { asks: { "of a take and its text": { role: "words-timed", held: "the take's own sound" } }, picks: { how: "choice", by: "provider", runs: alignsHere } };

const isTurbo = ({ model }: { model?: string | undefined }) => model === "h3-max-turbo";
/** The model of an H3 clip, for its record: the tool's own, of the two there are. */
export const h3Model = (libraryRoot: string, params: { model?: string | undefined; lastFramePath?: string | undefined; channel?: string; series?: string; episode?: string }) => modelFor(libraryRoot, {
  role: params.lastFramePath ? "clip-between-frames" : "clip-from-first-frame", unit: unitOf(params),
  own: { tool: H3_TOOL, model: falId(isTurbo(params) ? minimaxH3MaxTurboImageToVideo : minimaxH3ImageToVideo) },
});

/** A MiniMax H3 clip's call and price: the profile's, for the resolution and the seconds asked. Throws on what the tool refuses. */
export function h3Price(params: { shotId?: string; model?: string; resolution?: string; durationSeconds: number }): { call: PaidPrice; profile: EndpointProfile; resolution: string; priceUsd: number } {
  if (params.shotId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(params.shotId)) {
    throw new Error("shotId must contain only letters, numbers, underscores, and hyphens");
  }
  const turbo = isTurbo(params);
  const profile = turbo ? minimaxH3MaxTurboImageToVideo : minimaxH3ImageToVideo;
  const resolution = params.resolution ?? (turbo ? "768P" : "2K");
  if (!profile.parameterSchema.find((f) => f.name === "resolution")?.enumValues?.includes(resolution)) {
    throw new Error(`${turbo ? "h3-max-turbo" : "h3"} does not offer ${resolution}`);
  }
  const call = falCall("video.generate", profile, { resolution, duration: params.durationSeconds });
  return { call, profile, resolution, priceUsd: call.estimate.estimate.micros / 1_000_000 };
}

/** A path of the unit as a record names it: from the unit's folder, with /. */
const unitPath = (dir: string, full: string): string => relativePath(dir, full).replaceAll("\\", "/");

export function registerCapabilityTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  // Layout 2 puts a series inside `series/` and an episode inside `episodes/`.
  // Joining the four names by hand was the pre-migration layout, so every tool
  // here wrote its images, narration and renders beside the episode rather than
  // into it — coherent only while workspace authoring made the same mistake.
  function episodeDir(channel: string, series: string, episode: string): string {
    return episodePath(LIBRARY_ROOT, channel, series, episode);
  }
  /** What a timing says of its aligner, once it has said its model. */
  const alignedWith = (binding: ModelBinding) => (model: string): ModelBinding => (binding.provider === "local" ? heldBy(LIBRARY_ROOT, binding, { used: model }) : binding);
  /** The episode or channel source a tool works in (avg-dcf.2). */
  const where = (params: WorkspaceParams) => workspaceOf(LIBRARY_ROOT, params);

  // --- Tool: pva_render_vector_animation ---------------------------------

  pi.registerTool({
    name: "pva_render_vector_animation",
    label: "Render Vector Animation",
    description: "Validate or render a deterministic rigged 2D SVG animation spec to H.264 MP4. Saves under episode assets/animation/.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      specPath: Type.Optional(Type.String({ default: "artifacts/vector-animation.json", description: "Animation spec path relative to the episode" })),
      outputName: Type.Optional(Type.String({ default: "visuals.mp4", description: "Output filename under assets/animation" })),
      renderScale: Type.Optional(Type.Number({ default: 1, minimum: 0.1, maximum: 1, description: "Preview scale; use 1 for delivery" })),
      keepFrames: Type.Optional(Type.Boolean({ default: false })),
      dryRun: Type.Optional(Type.Boolean({ default: false, description: "Validate the spec without rasterizing frames" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const relativeSpec = params.specPath ?? "artifacts/vector-animation.json";
      const outputName = params.outputName ?? "visuals.mp4";
      if (!outputName.match(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.mp4$/)) throw new Error("outputName must be a safe .mp4 filename");
      const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, relativeSpec);
      if (!guard.allowed) throw new Error(guard.reason ?? "Animation spec path rejected");
      const outputGuard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, join("assets", "animation", outputName));
      if (!outputGuard.allowed) throw new Error(outputGuard.reason ?? "Animation output path rejected");

      const dir = episodeDir(params.channel, params.series, params.episode);
      const spec = await loadVectorAnimationSpec(guard.resolved!);
      if (params.dryRun) {
        const summary = {
          valid: true,
          name: spec.name,
          dimensions: `${spec.width}x${spec.height}`,
          fps: spec.fps,
          frames: spec.durationInFrames,
          durationSeconds: spec.durationInFrames / spec.fps,
          nodes: spec.nodes.length,
          tracks: spec.tracks.length,
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }],
          details: { validation: summary },
        };
      }

      let lastPercent = -1;
      const animationDir = dirname(outputGuard.resolved!);
      const result = await withStaging(dir, async (staging) => {
        const made = await renderVectorAnimation({
          spec,
          outputPath: join(staging, `animation${extname(outputName)}`),
          renderScale: params.renderScale ?? 1,
          keepFrames: params.keepFrames ?? false,
          signal,
          onProgress(completed, total) {
            const percent = Math.floor((completed / total) * 10) * 10;
            if (percent !== lastPercent) {
              lastPercent = percent;
              onUpdate?.({
                content: [{ type: "text" as const, text: `Rasterizing vector frames: ${percent}%` }],
                details: { completed, total, percent },
              });
            }
          },
        });
        // The frames, when they are kept, in place of those of the last render.
        const frames = vectorFramesDir(outputGuard.resolved!);
        const kept = params.keepFrames ? await stagedFiles(vectorFramesDir(made.outputPath), frames) : [];
        const names = new Set(kept.map((file) => basename(file.path)));
        const before = existsSync(frames) ? readdirSync(frames).filter((name) => !names.has(name)).map((name) => join(frames, name)) : [];
        await putInUnit(LIBRARY_ROOT, dir, [{ path: join(animationDir, outputName), temporary: made.outputPath }, ...kept], { remove: before });
        return { ...made, outputPath: outputGuard.resolved! };
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
        details: { render: result },
      };
    },
  });

  // --- Tool: pva_synthesize_nonverbal_audio -------------------------------

  pi.registerTool({
    name: "pva_synthesize_nonverbal_audio",
    label: "Synthesize Nonverbal Audio",
    description: "Generate a deterministic speech-free character buzz cue as mono PCM WAV.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      cueId: Type.String({ description: "Safe cue ID used as the WAV filename" }),
      emotion: StringEnum(NONVERBAL_EMOTIONS, { description: "Expressive buzz emotion" }),
      durationSeconds: Type.Number({ minimum: 0.1, maximum: 8 }),
      gain: Type.Optional(Type.Number({ default: 0.72, exclusiveMinimum: 0, maximum: 1 })),
    }),
    async execute(_toolCallId, params) {
      if (!params.cueId.match(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)) throw new Error("cueId must contain only letters, numbers, underscores, and hyphens");
      const relativeOutput = join("assets", "audio", `${params.cueId}.wav`);
      const guard = await guardWorkspacePath(LIBRARY_ROOT, where(params), relativeOutput);
      if (!guard.allowed) throw new Error(guard.reason ?? "Audio output path rejected");
      const dir = where(params).dir;
      const result = await synthesizeNonverbalBuzz({
        emotion: params.emotion,
        durationSeconds: params.durationSeconds,
        gain: params.gain,
        seed: `${where(params).label}/${params.cueId}`,
        outputPath: guard.resolved!,
        write: async (wav) => { await putInUnit(LIBRARY_ROOT, dir, [{ path: guard.resolved!, content: wav }]); },
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
        details: { audio: result },
      };
    },
  });

  // --- Tool: pva_synthesize_sound (avg-jur) ---------------------------------

  pi.registerTool(runsApart({ why: "it computes every sample in one go: 14 s for three minutes of `shimmer`" }, {
    name: "pva_synthesize_sound",
    label: "Synthesize Sound",
    description:
      "Make a sound effect, ambience, applause or music bed locally at $0, deterministic from its id, as a 48 kHz mono WAV " +
      "in the episode's assets/sounds/<soundId>.wav, with a receipt beside it (<soundId>.sound.json). Kinds: " +
      SOUND_KINDS.map((k) => `${k} (${SOUND_DESCRIPTIONS[k]})`).join(", ") +
      ". They are synthesized stand-ins, not recordings: name one in the spec by its soundId.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      soundId: Type.String({ description: "The asset id the spec names; the WAV's file name" }),
      kind: StringEnum([...SOUND_KINDS], { description: "What the sound is" }),
      durationSeconds: Type.Number({ minimum: 0.2, maximum: MAX_SECONDS }),
      gain: Type.Optional(Type.Number({ default: 0.5, exclusiveMinimum: 0, maximum: 1, description: "Peak level" })),
      key: Type.Optional(StringEnum([...MUSIC_KEYS], { description: "music-bed: its key (default D)" })),
      mode: Type.Optional(StringEnum(["major", "minor"], { description: "music-bed: major or minor (default minor)" })),
    }),
    async execute(_toolCallId, params) {
      try {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(params.soundId)) {
          throw new Error("soundId must contain only letters, numbers, underscores, and hyphens");
        }
        const relative = `assets/sounds/${params.soundId}.wav`;
        const guard = await guardWorkspacePath(LIBRARY_ROOT, where(params), relative);
        if (!guard.allowed) throw new Error(guard.reason ?? "Sound output path rejected");
        const seed = `${where(params).label}/${params.soundId}`;
        const gain = params.gain ?? 0.5;
        const wav = synthesizeSound({
          kind: params.kind, durationSeconds: params.durationSeconds, seed, gain,
          ...(params.key ? { key: params.key } : {}), ...(params.mode ? { mode: params.mode as "major" | "minor" } : {}),
        });
        const dir = dirname(guard.resolved!);
        const receipt = {
          generator: "studio-procedural-sound@1",
          kind: params.kind,
          durationSeconds: params.durationSeconds,
          gain,
          ...(params.kind === "music-bed" ? { key: params.key ?? "D", mode: params.mode ?? "minor" } : {}),
          seed,
          wav: relative,
          wavSha256: createHash("sha256").update(wav).digest("hex"),
          createdAt: new Date().toISOString(),
        };
        await putInUnit(LIBRARY_ROOT, where(params).dir, [
          { path: guard.resolved!, content: wav }, { path: join(dir, `${params.soundId}.sound.json`), content: jsonText(receipt) },
        ]);
        // Two files for one asset id stop the compile (ambiguous-asset): say which to remove.
        const twins = readdirSync(dir).filter((name) =>
          name !== `${params.soundId}.wav` && name.toLowerCase().startsWith(`${params.soundId.toLowerCase()}.`) &&
          /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(name));
        const warning = twins.length > 0 ? ` ⚠️ also in assets/sounds: ${twins.join(", ")}; remove ${twins.length === 1 ? "it" : "them"}, or the compiler will find the id ambiguous` : "";
        return {
          content: [{ type: "text" as const, text: `✅ ${params.soundId}: ${params.kind}, ${params.durationSeconds}s → ${relative} (receipt ${params.soundId}.sound.json)${warning}` }],
          details: { path: relative, receipt } as Record<string, unknown>,
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {} as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  }));

  // --- Tool: pva_generate_image / pva_generate_images (fal.ai or an OpenAI plan)

  const IMAGE_PARAMS = {
    sceneId: Type.String({ description: "Scene ID (e.g. s1, s2)" }),
    prompt: Type.String({ description: "What the picture shows, sent to the model as written" }),
    provider: Type.Optional(StringEnum([...IMAGE_PROVIDERS], {
      description: "Who draws this picture: \"fal\", any image model in the cloud through fal.ai, paid per picture; or \"openai-codex\", through the operator's ChatGPT plan, nothing per picture. " +
        "Omitted: whom the unit's pipeline.yaml says (models, by kind of work, or image.provider), else fal",
    })),
    model: Type.Optional(Type.String({
      description: "The model that draws. With fal, a fal model id such as fal-ai/flux/dev; with openai-codex, the ChatGPT model that directs the drawing. " +
        "Omitted: the one pipeline.yaml names for that provider, else the provider's default",
    })),
    aspectRatio: Type.Optional(StringEnum(IMAGE_ASPECTS, {
      description: "The picture's shape, width to height. With fal only, 16:9 when omitted, and only for a model the studio knows how to ask (FLUX dev and schnell, Nano Banana). openai-codex chooses the shape itself: say it in the prompt",
    })),
    seed: Type.Optional(Type.Integer({ minimum: 0, description: "The same seed, model, settings and prompt draw the same picture again; another seed is another take. With fal only, for a model that takes one (FLUX dev and schnell). Omitted: the provider picks it" })),
    outputWidth: Type.Optional(Type.Integer({ minimum: 64, maximum: 4096, description: "Scale and crop the finished picture to this width in pixels, with outputHeight. The picture as drawn is kept in assets/images/source/" })),
    outputHeight: Type.Optional(Type.Integer({ minimum: 64, maximum: 4096, description: "Scale and crop the finished picture to this height in pixels, with outputWidth" })),
    referenceImagePaths: Type.Optional(Type.Array(Type.String(), {
      maxItems: MAX_REFERENCES,
      description: "Existing images, by their path in the episode or source, that the picture is drawn from: a character, a place, the previous shot, or the picture to change. With openai-codex only",
    })),
    referenceIds: Type.Optional(Type.Array(Type.String(), {
      maxItems: MAX_REFERENCES,
      description: "Reference pictures that guide its style or subject, by their id (pva_reference_pictures): the unit's own, or its series' and channel's, in a film its scene's and the film's. The nearest of an id. With referenceImagePaths, 5 at most. With openai-codex only",
    })),
  };

  interface ImageRequest extends WorkspaceParams, ImageChoice {
    sceneId: string;
    prompt: string;
    outputWidth?: number;
    outputHeight?: number;
  }

  /** Which of several results of one call a picture is: kept, and not put in place (ADR-0106). */
  interface Nth { n: number; of: number; kept: (files: KeptOutput[]) => Promise<void>; paidOn: (reserveId: string) => void }

  /**
   * One picture, start to finish. Nothing here holds a lock across the
   * provider call: the spend ledger is locked only to reserve and to settle
   * (withSpend), and each picture writes its own files, so any number of these
   * can run at once.
   */
  async function generateOneImage(
    tool: string,
    params: ImageRequest,
    signal: AbortSignal | undefined,
    ctx: { modelRegistry: { getApiKeyForProvider(provider: string): Promise<string | undefined> } },
    nth?: Nth,
  ): Promise<{ text: string; details: Record<string, unknown> }> {
    // Who draws, with what and at what price: refused here when it cannot be drawn as asked, before anything is written or spent.
    const { workspace, plan } = checkPicture(LIBRARY_ROOT, params, params);
    // It is scaled once it is drawn and paid for.
    if (params.outputWidth !== undefined && params.outputHeight !== undefined) await needsFfmpeg("a picture is scaled to its output size");
    const dir = workspace.dir;
    const imgDir = join(dir, "assets", "images");
    await writePlace(LIBRARY_ROOT, dir, imgDir);
    // The record beside the picture has one name, whatever comes back: placed now, so a link out of the workspace is refused for free.
    const recordPath = await writePlace(LIBRARY_ROOT, dir, join(imgDir, `${params.sceneId}${IMAGE_PROVENANCE_SUFFIX}`));
    // fal's picture is a JPEG, so its name is known now: one linked out of the workspace is refused before the spend.
    if (plan.provider === "fal") {
      await writePlace(LIBRARY_ROOT, dir, join(imgDir, `${params.sceneId}.jpg`));
      if (params.outputWidth !== undefined) await writePlace(LIBRARY_ROOT, dir, join(imgDir, "source", `${params.sceneId}.jpg`));
    }
    const referenceImages: CodexReferenceImage[] = [];
    const references: ImageProvenance["references"] = [];
    // A picture kept as a reference only may guide this one, and its record says which it was (ADR-0095).
    const guides = referenceLook(LIBRARY_ROOT, params.channel);
    for (const relativePath of params.referenceImagePaths ?? []) {
      const guard = await guardWorkspacePath(LIBRARY_ROOT, where(params), relativePath,
      );
      if (!guard.allowed) throw new Error(guard.reason ?? "Reference image path rejected");
      const fullPath = guard.resolved!;
      if (!existsSync(fullPath)) throw new Error(`Reference image not found: ${relativePath}`);
      const mimeType = imageMimeType(fullPath);
      // Sent to the image model: read as checked (#280).
      const data = await readCheckedFile(dir, fullPath);
      referenceImages.push({ data, mimeType });
      const reference = guides.reference(fullPath);
      references.push({ path: unitPath(dir, fullPath), sha256: sha256(data), ...(reference ? { reference } : {}) });
    }

    for (const id of params.referenceIds ?? []) {
      const guide = await referenceGuide(LIBRARY_ROOT, workspace, id);
      referenceImages.push({ data: guide.bytes, mimeType: imageMimeType(guide.file) });
      references.push({ path: guide.path, sha256: sha256(guide.bytes), reference: guide.reference });
    }

    // The two providers return different encodings, so the extension comes
    // from the result rather than being assumed — the previous code wrote
    // every image as .jpg whatever the bytes actually were.
    const purpose = nth ? `image ${params.sceneId} (${nth.n} of ${nth.of})` : `image ${params.sceneId}`;
    const { provider, model, binding } = plan;
    const cannot = (why: string) => notHere(LIBRARY_ROOT, { binding, profile: null }, why, unitOf(params));
    // The spend it is paid on: its record names it (ADR-0102).
    let reserveId: string | undefined;
    const paidOn = (spend: string | undefined) => { reserveId = spend; if (spend) nth?.paidOn(spend); };
    const result: { data: Buffer; extension: string; provider: string; model: string; seed?: number; revisedPrompt?: string; requestId?: string } =
      plan.provider === "fal"
        // Through the episode's spend ledger (avg-91o): reserved
        // before the request, settled after, refused over budget.
        ? {
            ...await paidCall(
              { libraryRoot: LIBRARY_ROOT, ...episodeOf(workspace, "image generation with fal") },
              { ...plan.call, purpose, binding },
              async (spend) => ({ value: await generateImage(params.prompt, plan, (paidOn(spend.reserveId), spend), signal, (files) => owe({ dir: workspace.dir, what: purpose, files }), cannot) }),
            ),
            model, provider, extension: "jpg",
          }
        : await (async () => {
            const draw = () => generateImageViaCodex(params.prompt, model, ctx.modelRegistry, cannot, referenceImages, signal);
            // The operator's plan covers it: on the episode's ledger at no
            // cost, held to no budget (spend.ts). A source has no ledger.
            if (workspace.kind !== "episode") return madeFor(workspace.dir, purpose, draw);
            return includedCall(
              { libraryRoot: LIBRARY_ROOT, ...episodeOf(workspace, "image generation") },
              { capability: plan.call.capability, provider, model, purpose, binding },
              (spend) => { paidOn(spend); return draw(); },
            );
          })();

    const fileName = `${params.sceneId}.${result.extension}`;
    const outPath = await writePlace(LIBRARY_ROOT, dir, join(imgDir, fileName));
    // The picture and its record are one step, whether they are placed together or not.
    const by = runBy();
    let source: ImageProvenance["source"];
    let written: Buffer = result.data;
    const files: Output[] = [];
    if (params.outputWidth !== undefined && params.outputHeight !== undefined) {
      const sourcePath = join(imgDir, "source", fileName);
      written = await withStaging(dir, async (staging) => {
        const drawn = join(staging, `drawn.${result.extension}`);
        const scaled = join(staging, `scaled.${result.extension}`);
        writeFileSync(drawn, result.data);
        // Asynchronous: images drawn at once must not wait on each other's ffmpeg.
        const normalized = await runProcess(ffmpegOf(), [
          "-y",
          "-i", drawn,
          "-vf", `scale=${params.outputWidth}:${params.outputHeight}:force_original_aspect_ratio=increase,crop=${params.outputWidth}:${params.outputHeight}`,
          "-frames:v", "1",
          scaled,
        ]);
        if (normalized.status !== 0 || !existsSync(scaled)) {
          // Drawn and paid for: the picture as it came is kept, where it always is, and said.
          await putInUnit(LIBRARY_ROOT, dir, [{ path: sourcePath, content: result.data }], { by });
          throw new Error(
            `Image normalization failed; the picture as ${provider} drew it is made, on the ledger and kept at ${unitPath(dir, sourcePath)}: ` +
            `scale it from there rather than draw it again. ${(normalized.stderr || normalized.stdout).trim().slice(-1000)}`,
          );
        }
        return needHeldSync("media", scaled, "the picture at its size");
      });
      files.push({ path: sourcePath, content: result.data });
      source = { path: unitPath(dir, sourcePath), sha256: sha256(result.data) };
    }
    files.push({ path: outPath, content: written });

    // What made it, beside it (ADR-0086): enough to read, correct and ask again.
    const size = pictureSize(written);
    const record: ImageProvenance = {
      apiVersion: "studio.video/v1alpha1",
      kind: "ImageProvenance",
      tool,
      provider,
      model: result.model,
      binding,
      prompt: params.prompt,
      ...(result.revisedPrompt ? { revisedPrompt: result.revisedPrompt } : {}),
      ...(plan.provider === "fal" && plan.aspectRatio ? { aspectRatio: plan.aspectRatio } : {}),
      ...(result.seed !== undefined ? { seed: result.seed } : {}),
      references,
      request: plan.request,
      // What happened is above, whole; here is only what this tool takes back for this provider and model.
      again: {
        provider, model, prompt: params.prompt,
        ...(plan.provider === "fal" && plan.takes.aspectRatio && plan.aspectRatio ? { aspectRatio: plan.aspectRatio } : {}),
        ...(plan.takes.seed && result.seed !== undefined ? { seed: result.seed } : {}),
        ...(params.referenceImagePaths?.length ? { referenceImagePaths: references.filter((r) => !r.reference?.byId).map((r) => r.path) } : {}),
        ...(params.referenceIds?.length ? { referenceIds: params.referenceIds } : {}),
        ...(params.outputWidth !== undefined && params.outputHeight !== undefined ? { outputWidth: params.outputWidth, outputHeight: params.outputHeight } : {}),
      },
      ...(result.requestId ? { providerRequestId: result.requestId } : {}),
      ...(reserveId ? { reserveId } : {}),
      cost: pictureCost(plan.call),
      output: { path: `assets/images/${fileName}`, sha256: sha256(written) },
      ...(size && size.width > 0 && size.height > 0 ? { size } : {}),
      ...(source ? { source } : {}),
      completedAt: new Date().toISOString(),
    };
    // Together, so that of two runs drawing the same scene at once the record left is of the picture left. A record
    // that cannot be written does not keep the picture out: then the picture goes in alone, and what became of the record is said.
    let recordProblem: string | null = null;
    if (nth) {
      await nth.kept(await keepInUnit(LIBRARY_ROOT, dir, [...files, { path: recordPath, content: jsonText(record) }].map(({ path, content }) => ({ path, content: content! })), by));
    } else try {
      await putInUnit(LIBRARY_ROOT, dir, [...files, { path: recordPath, content: jsonText(record) }], { by, rescue: false });
    } catch {
      await putInUnit(LIBRARY_ROOT, dir, files, { by });
      recordProblem = await writePictureRecord(dir, recordPath, record, by);
    }

    // The provider decides the extension, so a scene drawn again by another leaves two pictures of one name: the compiler
    // stops on them (ambiguous-asset), so they are named here.
    const twins = readdirSync(imgDir).filter((name) => name !== fileName && /\.(png|jpe?g|webp)$/i.test(name) && name.slice(0, -extname(name).length) === params.sceneId);
    const outputSize = written.length;
    const { seed } = result;
    const summary = [
      `✅ ${fileName} — ${(outputSize / 1024).toFixed(0)}KB`,
      `(${result.provider}/${result.model}${seed !== undefined ? `, seed: ${seed}` : ""})`,
      ...undeclaredLine(binding),
      ...(recordProblem ? [`⚠️ ${recordProblem} The picture itself was made and is on the ledger: do not generate it again for this`] : []),
      ...(twins.length > 0 ? [`⚠️ also in assets/images: ${twins.join(", ")}, of the same scene. Remove the one not wanted, or the compiler will find the scene's picture ambiguous`] : []),
    ].join(" ");

    return {
      text: summary,
      details: {
        ...(nth ? { result: nth.n } : {}),
        path: outPath,
        provenancePath: recordProblem ? null : recordPath,
        ...(recordProblem ? { recordProblem } : {}),
        size: outputSize,
        provider: result.provider,
        ...(params.outputWidth !== undefined && params.outputHeight !== undefined
          ? { dimensions: `${params.outputWidth}x${params.outputHeight}` }
          : {}),
        model: result.model,
        binding,
        ...(seed !== undefined ? { seed } : {}),
        ...(result.revisedPrompt ? { revisedPrompt: result.revisedPrompt } : {}),
      },
    };
  }

  /**
   * The record, whole or not at all, of the same step as its picture. It
   * comes after a picture that is made and paid for, so a failure is said and
   * not thrown; and the record an earlier picture left is removed, because it
   * would describe a picture that is no longer there. Returns what went wrong,
   * or null.
   */
  async function writePictureRecord(dir: string, recordPath: string, record: ImageProvenance, by: ChangeBy): Promise<string | null> {
    try {
      await putInUnit(LIBRARY_ROOT, dir, [{ path: recordPath, content: jsonText(record) }], { by, rescue: false });
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const name = basename(recordPath);
      try {
        await putInUnit(LIBRARY_ROOT, dir, [], { by, remove: [recordPath] });
        return `it has no record: ${name} could not be written (${why}).`;
      } catch (left) {
        return `it has no record: ${name} could not be written (${why}), and what is at that name could not be removed (${left instanceof Error ? left.message : String(left)}): it does not describe this picture.`;
      }
    }
  }

  /**
   * Several pictures of one scene, each drawn, paid for and recorded as one
   * asked alone is, and kept as it comes. The first that is made is put in
   * place, since a stage, a cut and a compiler read the file; the others are
   * its kept versions, to choose among. One that fails leaves the others.
   */
  async function generateSeveral(params: ImageRequest & { count: number }, signal: AbortSignal | undefined, onUpdate: ((update: { content: { type: "text"; text: string }[]; details: Record<string, unknown> }) => void) | undefined, ctx: Parameters<typeof generateOneImage>[3]) {
    const { count, ...asked } = params;
    const { workspace } = checkPicture(LIBRARY_ROOT, asked, asked);
    if (workspace.kind !== "episode") throw new Error("count is of an episode's or a film's unit, whose history keeps the results not chosen: a source has none. Ask for one, each by its own sceneId");
    const by = runBy();
    const notMade: ResultNotMade[] = [];
    const lines: { n: number; text: string }[] = [];
    const made: Record<string, unknown>[] = [];
    let first: Promise<string | null> | undefined;
    let done = 0;
    let number = 0;
    await Promise.all(Array.from({ length: count }, async (_, i) => {
      let reserveId: string | undefined;
      let result = 0;
      const nth: Nth = {
        n: i + 1, of: count, paidOn: (spend) => { reserveId = spend; },
        kept: async (files) => {
          result = number += 1; // as the listing numbers them: in the order they were kept
          first ??= putKept(workspace.dir, files, by).then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)));
          await first;
        },
      };
      try {
        const { text, details } = await answeringFor(() => generateOneImage("pva_generate_image", { ...asked, ...(asked.seed !== undefined ? { seed: asked.seed + i } : {}) }, signal, ctx, nth));
        lines.push({ n: result, text: `${result}. ${text}${result === 1 ? "" : " (kept, not in place)"}` });
        made.push({ ...details, result });
      } catch (error) {
        const { outcome, error: why } = notMadeOf(LIBRARY_ROOT, error, signal);
        notMade.push({ outcome, error: why, ...(reserveId ? { reserveId } : {}) });
        for (const { asset } of assetsAsked("pva_generate_image", { ...asked })) if (asset !== null) runContext()?.asset?.({ asset, notMade: [...notMade] as [ResultNotMade, ...ResultNotMade[]] });
        lines.push({ n: count + notMade.length, text: imageFailure(error) });
      } finally {
        done += 1;
        onUpdate?.({ content: [{ type: "text" as const, text: `${done}/${count} results of ${asked.sceneId} done` }], details: {} });
      }
    }));
    const text = lines.sort((a, b) => a.n - b.n).map((line) => line.text);
    if (made.length === 0) throw new Error([`0/${count} results of ${asked.sceneId} made`, ...text].join("\n"));
    const why = await first;
    const inPlace = why ? `⚠️ none is in place (${why}): choose one` : "the first is in place";
    return {
      content: [{ type: "text" as const, text: [`${made.length}/${count} results of ${asked.sceneId}; ${inPlace}. Put another in place with pva_choose_generation${runStep() ? `, run ${runStep()}` : ""}`, ...text].join("\n") }],
      details: { sceneId: asked.sceneId, ...(runStep() ? { run: runStep() } : {}), results: made.sort((a, b) => Number(a.result) - Number(b.result)), notMade: notMade.length },
    };
  }

  const imageFailure = (err: unknown) => `❌ Failed: ${err instanceof Error ? err.message : String(err)}`;

  pi.registerTool({
    name: "pva_generate_image",
    label: "Generate Image",
    description:
      "Generate an image with the model chosen for the unit, by its pipeline.yaml or the studio's default — a fal.ai model, or an " +
      "OpenAI ChatGPT/Codex plan — or with the provider, model, shape " +
      "and seed this call names. Saves directly to episode assets/images/, with <sceneId>.provenance.json beside it: the prompt as sent, " +
      "the model, the settings, the references and the cost. To correct a picture, read that record, change the prompt and call again " +
      "with the same sceneId. Ask what it would cost first with pva_estimate_cost. For several images, call pva_generate_images once: it draws them all at the same time.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      ...IMAGE_PARAMS,
      count: Type.Optional(Type.Integer({
        minimum: 1, maximum: SEVERAL_IMAGES.most,
        description: `How many results to draw from this one prompt, to choose among (1 when omitted, ${SEVERAL_IMAGES.most} at most). Each is a picture of its own, paid as one: the first made is put in place and the others are kept, for pva_choose_generation. With a seed, each takes the next one`,
      })),
    }),
    async execute(_toolCallId, { count = 1, ...params }, signal, onUpdate, ctx) {
      if (count > 1) return generateSeveral({ ...params, count }, signal, onUpdate as never, ctx);
      // A failure is thrown, never returned with isError: Pi takes a returned
      // result for a success (docs/contributing.md); the MCP host folds the
      // throw into an error result.
      const { text, details } = await generateOneImage("pva_generate_image", params, signal, ctx);
      return { content: [{ type: "text" as const, text }], details };
    },
  });

  // Several pictures in ONE call, drawn concurrently. A harness may run the
  // tool calls of one turn one after another (Claude Code does, for every MCP
  // tool not marked read-only), so a batch of pva_generate_image calls can take
  // N times as long as one. This tool makes the concurrency ours, in both
  // harnesses.
  pi.registerTool({
    name: "pva_generate_images",
    label: "Generate Images",
    description:
      `Generate up to ${MAX_IMAGE_BATCH} images of one episode (or channel source) at the same time, each exactly as ` +
      "pva_generate_image would: same choices, same files and records in assets/images/, same spend ledger. Four images take " +
      "about as long as one. Each image succeeds or fails on its own; the result lists every one.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      images: Type.Array(Type.Object(IMAGE_PARAMS), {
        minItems: 1,
        maxItems: MAX_IMAGE_BATCH,
        description: "The images to draw; sceneIds must differ",
      }),
    }),
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const { images, ...workspace } = params;
      checkBatch(images);
      let done = 0;
      const settled = await Promise.allSettled(images.map(async (image) => {
        try {
          // Each fails on its own, and answers for what was made for it.
          return await answeringFor(() => generateOneImage("pva_generate_images", { ...workspace, ...image }, signal, ctx));
        } catch (error) {
          for (const { asset } of assetsAsked("pva_generate_images", { images: [image] })) if (asset !== null) sayNotMade(LIBRARY_ROOT, asset, error, signal);
          throw error;
        } finally {
          done += 1;
          onUpdate?.({
            content: [{ type: "text" as const, text: `${done}/${images.length} images done (${image.sceneId})` }],
            details: {},
          });
        }
      }));
      const lines = settled.map((outcome, index) =>
        outcome.status === "fulfilled" ? outcome.value.text : `${images[index]!.sceneId}: ${imageFailure(outcome.reason)}`);
      const failed = settled.filter((outcome) => outcome.status === "rejected").length;
      // Nothing was drawn: that is a failed call, thrown so that Pi sees it.
      // A partial batch returns, listing what failed.
      if (failed === images.length) {
        throw new Error([`0/${images.length} images generated`, ...lines].join("\n"));
      }
      return {
        content: [{
          type: "text" as const,
          text: [`${images.length - failed}/${images.length} images generated`, ...lines].join("\n"),
        }],
        details: {
          images: settled.map((outcome, index) => outcome.status === "fulfilled"
            ? { sceneId: images[index]!.sceneId, ok: true, ...outcome.value.details }
            : { sceneId: images[index]!.sceneId, ok: false, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) }),
        },
      };
    },
  });

  // --- Tool: pva_generate_minimax_h3_video (via fal.ai) -------------------

  pi.registerTool({
    name: H3_TOOL,
    label: "Generate MiniMax H3 Video",
    description:
      "Animate one opening keyframe, optionally toward an exact closing keyframe, with MiniMax H3 through fal.ai. " +
      "The same image as first and last frame closes an exact loop. model 'h3' (480P/768P/2K/4K: $0.05/0.06/0.13/0.16 per second) " +
      "or 'h3-max-turbo' (480P/768P/1080P: $0.025/0.04/0.08 per second, cheaper and faster). " +
      "Reserved on the episode's spend ledger at the per-second price x duration. " +
      "Saves one clip and provenance sidecar under episode assets/video/.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      shotId: Type.String({ description: "Safe shot ID used as the MP4 filename" }),
      prompt: Type.String({ description: "MiniMax H3 production prompt" }),
      firstFramePath: Type.String({ description: "Episode-relative opening keyframe path" }),
      lastFramePath: Type.Optional(Type.String({ description: "Episode-relative closing keyframe path" })),
      durationSeconds: Type.Integer({ minimum: 4, maximum: 15, default: 5 }),
      model: Type.Optional(StringEnum(["h3", "h3-max-turbo"] as const, { default: "h3", description: "h3 (up to 4K) or h3-max-turbo (up to 1080P, about half the price)" })),
      resolution: Type.Optional(StringEnum(["480P", "768P", "1080P", "2K", "4K"] as const, { description: "h3: 480P/768P/2K/4K (default 2K); h3-max-turbo: 480P/768P/1080P (default 768P)" })),
      seed: Type.Optional(Type.Integer()),
      enablePromptExpansion: Type.Optional(Type.Boolean({ default: false })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      try {
        const { call, profile, resolution, priceUsd } = h3Price(params);
        const chosen = h3Model(LIBRARY_ROOT, params);
        const dir = episodeDir(params.channel, params.series, params.episode);
        const framePaths: string[] = [params.firstFramePath];
        if (params.lastFramePath) framePaths.push(params.lastFramePath);
        const resolvedFrames: string[] = [];
        for (const relativePath of framePaths) {
          const guard = await guardEpisodePath(
            LIBRARY_ROOT,
            params.channel,
            params.series,
            params.episode,
            relativePath,
          );
          if (!guard.allowed) throw new Error(guard.reason ?? "Keyframe path rejected");
          const fullPath = guard.resolved!;
          if (!existsSync(fullPath)) throw new Error(`Keyframe not found: ${relativePath}`);
          imageMimeType(fullPath);
          resolvedFrames.push(fullPath);
        }

        const config = await resolveConfig();
        if (!config.falKeyRef) throw new Error("FAL_KEY env var not set");

        // Placed before anything is spent, and again at each write: a folder or a name linked out of the episode is refused for free.
        const videoDir = await writePlace(LIBRARY_ROOT, dir, join(dir, "assets", "video"));
        const outputPath = await writePlace(LIBRARY_ROOT, dir, join(videoDir, `${params.shotId}.mp4`));
        const provenancePath = await writePlace(LIBRARY_ROOT, dir, join(videoDir, `${params.shotId}.provenance.json`));

        // Sent to fal and hashed: read once, as checked (#280).
        const frameBytes = await Promise.all(resolvedFrames.map((frame) => readCheckedFile(dir, frame)));
        const parameters: Record<string, unknown> = {
          prompt: params.prompt,
          duration: params.durationSeconds,
          resolution,
          image_url: asDataUrl(resolvedFrames[0]!, frameBytes[0]!),
          prompt_expansion_mode: params.enablePromptExpansion ? "balanced" : "disabled",
          enable_safety_checker: true,
          ...(resolvedFrames[1] ? { end_image_url: asDataUrl(resolvedFrames[1], frameBytes[1]!) } : {}),
          ...(params.seed === undefined ? {} : { seed: params.seed }),
        };
        const requestHash = createHash("sha256")
          .update(params.prompt)
          .update(frameBytes[0]!)
          .update(frameBytes[1] ?? Buffer.alloc(0))
          .digest("hex")
          .slice(0, 20);

        onUpdate?.({
          content: [{ type: "text" as const, text: `Submitting ${params.shotId} to MiniMax H3…` }],
          details: { shotId: params.shotId, profileId: profile.profileId },
        });

        const client = createFalClient(config.falKeyRef);
        // Through the episode's spend ledger (avg-91o). A clip is the most
        // expensive call the studio makes; it is reserved at the profile's
        // price before submission and settled at what fal reports.
        let reserveId: string | undefined;
        const result = await paidCall(
          { libraryRoot: LIBRARY_ROOT, channel: params.channel, series: params.series, episode: params.episode },
          {
            ...call, purpose: `clip ${params.shotId}`, binding: chosen.binding,
          },
          async (spend) => {
            reserveId = spend.reserveId;
            spend.sending();
            try {
              const generated = await client.submitAndWait({
                idempotencyKey: `${params.channel}-${params.series}-${params.episode}-${params.shotId}-${requestHash}`,
                binding: {
                  endpointId: profile.endpointId,
                  contractVersion: profile.contractVersion,
                  baseUrl: "",
                },
                parameters,
                timeoutMs: 900_000,
              }, signal, { maxWaitMs: 900_000 });
              return { value: generated, cost: providerCost(generated.cost), providerRequestId: generated.providerRequestId };
            } catch (e) {
              // Refused by validation before submit, or by fal with a 4xx:
              // nothing generated. Anything else may have been billed.
              if (madeNothing(e)) {
                spend.refused();
              }
              throw e;
            }
          },
        );

        const output = result.outputs.find((candidate) => candidate.contentType.startsWith("video/")) ?? result.outputs[0];
        if (!output) throw new Error("MiniMax H3 completed without a video output");
        const data = await fetchOwed(output.url, signal).catch((e: unknown) => {
          throw new Error(`Failed to download MiniMax H3 output: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        });

        await putInUnit(LIBRARY_ROOT, dir, [{ path: outputPath, content: data }, { path: provenancePath, content: JSON.stringify({
          version: 1,
          provider: "fal.ai",
          profileId: result.profileId,
          binding: chosen.binding,
          schemaFingerprint: result.schemaFingerprint,
          providerRequestId: result.providerRequestId,
          reserveId,
          idempotencyKey: result.idempotencyKey,
          prompt: params.prompt,
          firstFramePath: params.firstFramePath,
          ...(params.lastFramePath ? { lastFramePath: params.lastFramePath } : {}),
          durationSeconds: params.durationSeconds,
          resolution,
          estimatedCostUsd: priceUsd,
          seed: params.seed ?? null,
          cost: result.cost,
          outputSha256: createHash("sha256").update(data).digest("hex"),
          completedAt: result.completedAt.toISOString(),
        }, null, 2) }]);

        return {
          content: [{
            type: "text" as const,
            text: `✅ ${params.shotId}.mp4 — ${(data.length / 1024 / 1024).toFixed(1)}MB (${result.profileId}, ${resolution}, ~$${priceUsd})`,
          }],
          details: {
            outputPath,
            provenancePath,
            size: data.length,
            profileId: result.profileId,
            providerRequestId: result.providerRequestId,
            cost: result.cost,
          },
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_stitch_video_clips --------------------------------------

  pi.registerTool(runsApart({ why: "FFmpeg encodes the whole master, and is waited for", env: PROGRAM_VARIABLES }, {
    name: "pva_stitch_video_clips",
    label: "Stitch Video Clips",
    description:
      "Concatenate generated episode clips in the supplied order, remove provider audio, and normalize to a 1080x1920 30 fps H.264 visual master.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      clipPaths: Type.Array(Type.String(), { minItems: 1, description: "Ordered episode-relative MP4 paths" }),
      outputName: Type.Optional(Type.String({ default: "visuals.mp4", description: "Output filename under assets/animation" })),
    }),
    async execute(_toolCallId, params) {
      try {
        const outputName = params.outputName ?? "visuals.mp4";
        if (!outputName.match(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.mp4$/)) {
          throw new Error("outputName must be a safe .mp4 filename");
        }
        const dir = episodeDir(params.channel, params.series, params.episode);
        const resolvedClips: string[] = [];
        for (const relativePath of params.clipPaths) {
          const guard = await guardEpisodePath(
            LIBRARY_ROOT,
            params.channel,
            params.series,
            params.episode,
            relativePath,
          );
          if (!guard.allowed) throw new Error(guard.reason ?? "Clip path rejected");
          const fullPath = guard.resolved!;
          if (!existsSync(fullPath)) throw new Error(`Clip not found: ${relativePath}`);
          resolvedClips.push(fullPath);
        }

        const concatPath = join(dir, "artifacts", "minimax-concat.txt");
        const quoteForConcat = (value: string) => value.replace(/'/g, "'\\''");
        const concatText = resolvedClips.map((clip) => `file '${quoteForConcat(clip)}'`).join("\n") + "\n";
        // Both places are held to the episode before FFmpeg is run.
        await writePlace(LIBRARY_ROOT, dir, concatPath);
        const outputPath = await writePlace(LIBRARY_ROOT, dir, join(dir, "assets", "animation", outputName));
        await withStaging(dir, async (staging) => {
          const listFile = join(staging, "concat.txt");
          const made = join(staging, "joined.mp4");
          // The list is written here, and its files are the caller's: each is opened alone.
          const list = listOfFiles(resolvedClips);
          writeFileSync(listFile, list.text);
          const ffmpeg = spawnSync(ffmpegOf(), [
            "-y",
            ...list.input(listFile),
            "-an",
            "-vf", "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,format=yuv420p",
            "-c:v", "libx264",
            "-preset", "medium",
            "-crf", "18",
            "-movflags", "+faststart",
            made,
          ], { encoding: "utf-8" });
          if (ffmpeg.status !== 0 || !existsSync(made)) {
            throw new Error(`FFmpeg clip assembly failed: ${(ffmpeg.stderr || ffmpeg.stdout).trim().slice(-1000)}`);
          }
          await putInUnit(LIBRARY_ROOT, dir, [{ path: concatPath, content: concatText }, { path: outputPath, temporary: made }]);
        });

        return {
          content: [{
            type: "text" as const,
            text: `✅ ${resolvedClips.length} clips → assets/animation/${outputName} (${(statSync(outputPath).size / 1024 / 1024).toFixed(1)}MB)`,
          }],
          details: { outputPath, clipCount: resolvedClips.length, fileSize: statSync(outputPath).size },
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {} as { outputPath: string; clipCount: number; fileSize: number },
          isError: true as unknown as boolean,
        };
      }
    },
  }));

  // --- Tool: pva_synthesize_speech (via TTS) ------------------------------

  pi.registerTool({
    name: "pva_synthesize_speech",
    label: "Synthesize Speech",
    description: "Synthesize speech audio, by whom the unit chose for this kind of speech, else the local Qwen3-TTS worker (MLX or Torch). " +
      `Only with provider "${COMFYUI_PROVIDER}", use the operator's ComfyUI server instead (${comfyUiSpeechTerms()}); clone only a voice whose owner consented. ` +
      `Only with provider "${ELEVENLABS_PROVIDER}" and a voiceId, ElevenLabs (paid, through the episode's spend ledger: ${elevenLabsSpeechTerms()}). ` +
      "The provider is never switched automatically. Saves artifacts/narration/<sceneId>.wav and <sceneId>.synthesis.json. " +
      "Register the WAV with pva_register_take, then pva_align_take: with an aligner for either Qwen provider, which return no word timings; " +
      "with provider \"synthesis\" for ElevenLabs, whose record keeps each word's timing, with no second paid call. " +
      `Provider "${QWEN_RENTED_PROVIDER}" with a rented machine (machine, or the unit's executors.speech; only when the operator asks) speaks many lines on ONE machine: ` +
      "lines [{ sceneId, text, voice | referenceAudioPath + referenceText + voiceConsentPath, language?, instruct?, seed? }], every line checked first, the estimate " +
      "reserved in the unit's budget, Qwen3-TTS batched on the GPU, each take written as artifacts/narration/<sceneId>.wav + .synthesis.json, the machine deleted after. " +
      "Existing narration is never overwritten: a sceneId that already has a wav or receipt refuses the batch before anything is spent (replace: true only when the operator asked), and nothing is moved into place until every line is fetched. " +
      "A clone SENDS ITS REFERENCE RECORDING to a third-party rented machine (RunPod/AWS) for the run: the voice's consent record (voiceConsentPath) is checked against the recording's hash but has no field for third-party processing, so before a clone confirm with the operator that the voice's owner agreed to it being processed on rented hardware; the receipt records the consent used. " +
      `Without a rented machine, "${QWEN_RENTED_PROVIDER}" is the local worker. "${COMFYUI_PROVIDER}" with machine speaks on that fixed workstation's ComfyUI.`,
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      sceneId: Type.Optional(Type.String({ description: "Scene ID (e.g. n1, n2); not with lines" })),
      text: Type.Optional(Type.String({ description: "Text to synthesize as speech; not with lines" })),
      provider: Type.Optional(StringEnum(SPEECH_PROVIDERS, { description: "Leave it out unless the person names one: who speaks is then what the unit chose for this kind of speech (pva_list_models with role and unit says who), else the worker. qwen-local: the worker. comfyui-qwen: the operator's ComfyUI server (or machine's), needs voice or referenceAudioPath. elevenlabs: paid, needs voiceId and ELEVENLABS_API_KEY. qwen: Qwen3-TTS batched on a rented GPU (machine or executors.speech), else the local worker" })),
      machine: Type.Optional(Type.String({ description: "qwen: a rented machine of the machines file (heavy-gpu or comfyui role), started for this batch and deleted after, only when the operator asks, with approvedUsd. comfyui-qwen: a fixed workstation with the comfyui role" })),
      approvedUsd: APPROVED_USD_PARAM,
      lines: Type.Optional(Type.Array(Type.Object({
        sceneId: Type.String(),
        text: Type.String(),
        voice: Type.Optional(Type.String({ description: `A Qwen speaker: ${QWEN_SPEAKERS.join(", ")}` })),
        referenceAudioPath: Type.Optional(Type.String({ description: "Workspace-relative recording to clone, instead of voice" })),
        referenceText: Type.Optional(Type.String({ description: "Exactly what the reference says" })),
        voiceConsentPath: Type.Optional(Type.String({ description: "The operator's consent record bound to the reference's sha256; never created on their behalf" })),
        language: Type.Optional(StringEnum([...QWEN_LANGUAGES])),
        instruct: Type.Optional(Type.String()),
        seed: Type.Optional(Type.Integer({ minimum: 0 })),
      }), { minItems: 1, description: "qwen on a rented machine: many lines in one machine run (lines of a mode and seed are spoken in one batched call)" })),
      replace: Type.Optional(Type.Boolean({ description: "qwen on a rented machine: replace narration already in artifacts/narration for these sceneIds (default false: refused). Only when the operator asked." })),
      modelSize: Type.Optional(StringEnum([...QWEN_SIZES], { description: "qwen on a rented machine: the checkpoint size (default 1.7B)" })),
      voiceId: Type.Optional(Type.String({ description: "elevenlabs only: the ElevenLabs voice id that speaks" })),
      model: Type.Optional(Type.String({ description: "elevenlabs only: the model id, when not the default" })),
      languageCode: Type.Optional(Type.String({ description: "elevenlabs only: ISO 639-1 language of the text, e.g. it, en" })),
      voiceSettings: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Number(), Type.Boolean()]), { description: "elevenlabs only: voice_settings to change, e.g. {\"stability\": 0.3, \"style\": 0.4}" })),
      voice: Type.Optional(Type.String({
        default: "default",
        description: `Qwen CustomVoice speaker: ${QWEN_SPEAKERS.join(", ")}; or an alias: ${QWEN_SPEAKER_ALIASES.join(", ")}; ` +
          "or an enrolled clone voice as clone:<voice id> (see pva_voices; the channel's voices/registry names its characters' voices). " +
          "comfyui-qwen: a speaker, or saved:<name> for a voice saved on the ComfyUI server (no aliases, no clone:<id>)",
      })),
      referenceAudioPath: Type.Optional(Type.String({ description: "comfyui-qwen only: workspace-relative recording whose voice is cloned (instead of voice); 5-15 s of one person speaking" })),
      voiceConsentPath: Type.Optional(Type.String({ description: "comfyui-qwen clone/saved voices only: workspace-relative JSON consent record created by the operator, bound to reference_audio_sha256 or saved_voice. Never create or confirm consent on the operator's behalf." })),
      referenceText: Type.Optional(Type.String({ description: "comfyui-qwen only: exactly what the reference says, word for word (of the part kept, when it is cut); without it only the timbre is cloned" })),
      cleanReference: Type.Optional(Type.Boolean({ description: "comfyui-qwen only: before cloning, cut the reference and separate its voice from music and noise on the server; the cleaned voice is saved beside the WAV as <sceneId>.cleaned-reference.flac" })),
      referenceStart: Type.Optional(Type.Number({ description: "cleanReference only: where the part to learn from starts, in seconds (default 0)" })),
      referenceDuration: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "cleanReference only: how long that part is, in seconds (default 15)" })),
      voiceDesign: Type.Optional(Type.String({ description: "comfyui-qwen only, instead of voice or referenceAudioPath: a voice made from this description (Qwen3-TTS VoiceDesign) — who speaks, their age, timbre, accent and manner. Listen, then keep the one chosen with saveVoiceAs, or clone its WAV for every later line" })),
      saveVoiceAs: Type.Optional(Type.String({ description: "cleanReference or voiceDesign only: also save the learned or designed voice on the ComfyUI server under this name, to speak with later as voice saved:<name>; a designed voice saved needs voiceConsentPath with saved_voice \"saved:<name>\"" })),
      seed: Type.Optional(Type.Integer({ minimum: 0, description: "Qwen speech and elevenlabs: a seed, to make the same take again" })),
      temperature: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 2, description: "Sampling temperature (worker default 0.7): higher is more varied, lower more even" })),
      repetitionPenalty: Type.Optional(Type.Number({ minimum: 1, maximum: 3, description: "Repetition penalty (worker default: 1.5 for a clone, 1.05 for a preset). A recited poem read better at 1.1 with a clone, one stanza per call with its verses on their own lines" })),
      language: Type.Optional(StringEnum([...QWEN_LANGUAGES], {
        description: "Language of the text. 'auto' lets the model guess; name it for anything not English (e.g. 'italian')",
      })),
      speed: Type.Optional(Type.Number({ default: 1.0, description: "Must be 1.0: Qwen does not change speed" })),
      instruct: Type.Optional(Type.String({ description: "Emotion/character instruction. Use for multi-character scenes: 'Speak with a sly, cunning voice like a wolf', 'Speak warmly like a grandmother', 'Speak with a young innocent girl voice'" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      try {
        const unit = unitOf(params);
        let speaker = speakerFor(LIBRARY_ROOT, unit, params);
        let { provider } = speaker;
        checkSpeechPlace(params, provider);
        if (provider === QWEN_RENTED_PROVIDER || (provider === COMFYUI_PROVIDER && params.machine !== undefined)) {
          const ws = where(params);
          const named = speechMachine(LIBRARY_ROOT, ws, params.machine, provider);
          if (provider === QWEN_RENTED_PROVIDER && named?.provision) {
            checkRentedSpeech(params);
            if (!params.lines && (params.sceneId === undefined || params.text === undefined)) throw new Error("sceneId and text (or lines, for many)");
            const lines: QwenLine[] = (params.lines ?? [{
              sceneId: params.sceneId!, text: params.text!,
              ...(params.voice !== undefined ? { voice: params.voice } : {}),
              ...(params.referenceAudioPath !== undefined ? { referenceAudioPath: params.referenceAudioPath } : {}),
              ...(params.referenceText !== undefined ? { referenceText: params.referenceText } : {}),
              ...(params.voiceConsentPath !== undefined ? { voiceConsentPath: params.voiceConsentPath } : {}),
              ...(params.language !== undefined ? { language: params.language } : {}),
              ...(params.instruct !== undefined ? { instruct: params.instruct } : {}),
              ...(params.seed !== undefined ? { seed: params.seed } : {}),
            }]) as QwenLine[];
            for (const l of lines) {
              for (const path of [l.referenceAudioPath, l.voiceConsentPath]) {
                if (path === undefined) continue;
                const guard = await guardWorkspacePath(LIBRARY_ROOT, ws, path);
                if (!guard.allowed) throw new Error(`${l.sceneId}: ${guard.reason ?? `${path} rejected`}`);
              }
            }
            const made = await runQwenBatchRented({
              libraryRoot: LIBRARY_ROOT, dir: ws.dir, machine: named.name, lines, speakers: QWEN_SPEAKERS, languages: QWEN_LANGUAGES,
              // the rented door an integration is handed, bound to this unit (an episode's ledger, else the library's) and this call's signal
              rented: rentedService(LIBRARY_ROOT, () => ws, signal ? { signal } : {}),
              ...(params.modelSize ? { size: params.modelSize } : {}),
              binding: (line, repository) => spokenBy(LIBRARY_ROOT, unit, line as unknown as VoiceAsk, speaker, repository),
              ...(params.replace ? { replace: true } : {}),
              ...(params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
              onLog: (line) => onUpdate?.({ content: [{ type: "text" as const, text: line }], details: {} }),
            });
            const r = made.rented;
            const text = [
              `✅ ${made.takes.length} take(s), ${made.takes.reduce((n, t) => n + t.durationSeconds, 0).toFixed(1)} s of speech, Qwen3-TTS on the rented ${r.machine} (${r.provider} ${r.type}${made.gpu ? `, ${made.gpu}` : ""}, $${r.pricePerHour}/h): ` +
                `up ${Math.round(r.seconds)} s, cost $${r.cost.toFixed(4)} in the ${r.ledger} ledger; deleted. Estimate was ${estimateLine(made.estimate, "s of speech")}`,
              ...made.takes.map((t) => `  - ${t.sceneId}: ${t.durationSeconds.toFixed(1)} s → artifacts/narration/${t.sceneId}.wav + .synthesis.json`),
              `no word timings: pva_register_take each, then pva_align_take with an aligner${made.followed}`,
            ].join("\n");
            return { content: [{ type: "text" as const, text }], details: { takes: made.takes, rented: made.rented, estimate: made.estimate } };
          }
          if (provider === QWEN_RENTED_PROVIDER) {
            // With no machine rented it is the worker, and follows the unit as the worker's own name does.
            speaker = speakerFor(LIBRARY_ROOT, unit, { ...params, provider: WORKER_PROVIDER });
            provider = speaker.provider;
          }
        }
        checkSpeech(params, provider);
        if (params.sceneId === undefined || params.text === undefined) throw new Error("sceneId and text are required");
        // Where it goes first: a wrong episode or source fails before the synthesis, not after.
        const dir = where(params).dir;
        const binding = spokenBy(LIBRARY_ROOT, unit, params, speaker);
        if (provider === COMFYUI_PROVIDER) {
          const sampling = samplingOf(params);
          let reference: { absolutePath: string; relativePath: string } | undefined;
          if (params.referenceAudioPath !== undefined) {
            const guard = await guardWorkspacePath(LIBRARY_ROOT, where(params), params.referenceAudioPath);
            if (!guard.allowed) throw new Error(guard.reason ?? "referenceAudioPath rejected");
            const absolutePath = guard.resolved!;
            if (!existsSync(absolutePath)) throw new Error(`there is no ${params.referenceAudioPath} in ${where(params).label}`);
            reference = { absolutePath, relativePath: params.referenceAudioPath };
          }
          let consent: { absolutePath: string; relativePath: string } | undefined;
          if (params.voiceConsentPath !== undefined) {
            const guard = await guardWorkspacePath(LIBRARY_ROOT, where(params), params.voiceConsentPath);
            if (!guard.allowed) throw new Error(guard.reason ?? "voiceConsentPath rejected");
            consent = { absolutePath: guard.resolved!, relativePath: params.voiceConsentPath };
          }
          const made = await synthesizeWithComfyUi({
            dir,
            binding,
            libraryRoot: LIBRARY_ROOT,
            sceneId: params.sceneId,
            text: params.text,
            ...(params.machine !== undefined ? { machine: params.machine } : {}),
            ...(params.voice !== undefined ? { voice: params.voice } : {}),
            ...(params.voiceDesign !== undefined ? { voiceDesign: params.voiceDesign } : {}),
            ...(reference ? { reference } : {}),
            ...(consent ? { consent } : {}),
            ...(params.referenceText !== undefined ? { referenceText: params.referenceText } : {}),
            ...(params.cleanReference !== undefined ? { cleanReference: params.cleanReference } : {}),
            ...(params.referenceStart !== undefined ? { referenceStart: params.referenceStart } : {}),
            ...(params.referenceDuration !== undefined ? { referenceDuration: params.referenceDuration } : {}),
            ...(params.saveVoiceAs !== undefined ? { saveVoiceAs: params.saveVoiceAs } : {}),
            ...(params.language ? { language: params.language } : {}),
            ...(params.seed !== undefined ? { seed: params.seed } : {}),
            ...sampling,
            ...(params.instruct ? { instruct: params.instruct } : {}),
            ...(signal ? { signal } : {}),
          });
          const voiceSaid = reference ? `the voice of ${params.referenceAudioPath}${params.cleanReference ? " (cleaned)" : ""}`
            : params.voiceDesign !== undefined ? `a designed voice${params.saveVoiceAs ? `, saved on the server as saved:${params.saveVoiceAs}` : ""}` : `voice ${params.voice}`;
          return {
            content: [{ type: "text" as const, text: `✅ ${params.sceneId} — ${made.durationSeconds.toFixed(1)}s, ${COMFYUI_PROVIDER} ${voiceSaid}, seed ${String(made.receipt.seed)}, made in ${made.elapsedSeconds.toFixed(1)}s, $0 → ${made.audioPath}; receipt ${made.receiptPath}` +
              `${made.cleanedReferencePath ? `; the cleaned reference to listen to: ${made.cleanedReferencePath}` : ""}; no word timings: pva_register_take, then pva_align_take with an aligner${made.takes}` }],
            details: { audioPath: made.audioPath, durationSec: made.durationSeconds, receiptPath: made.receiptPath, receipt: made.receipt, ...(made.cleanedReferencePath ? { cleanedReferencePath: made.cleanedReferencePath } : {}) },
          };
        }
        if (provider === ELEVENLABS_PROVIDER) {
          const apiKey = (await studioEnvironment())[ELEVENLABS_KEY_NAME];
          if (!apiKey) throw notHere(LIBRARY_ROOT, { binding, profile: null }, "ELEVENLABS_API_KEY is not set", unit);
          const made = await synthesizeWithElevenLabs({
            dir,
            binding,
            target: { libraryRoot: LIBRARY_ROOT, ...episodeOf(where(params), "speech with ElevenLabs") },
            sceneId: params.sceneId,
            text: params.text,
            voiceId: params.voiceId!,
            apiKey,
            model: elevenLabsSpeaks(params, speaker),
            ...(params.languageCode ? { languageCode: params.languageCode } : {}),
            ...(params.seed !== undefined ? { seed: params.seed } : {}),
            ...(params.voiceSettings ? { voiceSettings: params.voiceSettings as Record<string, number | boolean> } : {}),
            ...(signal ? { signal } : {}),
          });
          const timed = made.wordCount > 0
            ? `${made.wordCount} words timed: pva_register_take, then pva_align_take with provider "synthesis"`
            : "⚠️ ElevenLabs returned no word timings: align the take with another provider";
          return {
            content: [{ type: "text" as const, text: `✅ ${params.sceneId} — ${made.durationSeconds.toFixed(1)}s, ${ELEVENLABS_PROVIDER} voice ${params.voiceId} (${String(made.receipt.model)}), ~$${made.estimatedCostUsd} → ${made.audioPath}; receipt ${made.receiptPath}${made.takes}; ${timed}` }],
            details: { audioPath: made.audioPath, durationSec: made.durationSeconds, receiptPath: made.receiptPath, receipt: made.receipt },
          };
        }
        const voice = params.voice ?? "default";
        const narrationDir = join(dir, "artifacts", "narration");
        const destPath = join(narrationDir, `${params.sceneId}.wav`);
        const receiptPath = join(narrationDir, `${params.sceneId}.synthesis.json`);
        const sampling = samplingOf(params);
        const clone = CLONE_VOICE.exec(voice);
        if (clone) {
          const c = await synthesizeWithClone(clone[1]!, params.text, params.language, params.seed, sampling, signal);
          const wav = needHeldSync("media", c.wav_path, "the clone's WAV");
          const wavSha256 = createHash("sha256").update(wav).digest("hex");
          if (wavSha256 !== c.wav_sha256) throw new Error("the clone's WAV changed between the worker and the workspace");
          const receipt = {
            provider: WORKER_PROVIDER,
            method: "voice-clone",
            binding: heldBy(LIBRARY_ROOT, binding, { source: c.model_source, fake: c.provider_mode === "fake" }),
            synthesisId: c.synthesis_id,
            voice: { id: c.voice_id, revisionSha256: c.voice_revision_sha256, referenceAudioSha256: c.reference_audio_sha256, referenceTextSha256: c.reference_text_sha256 },
            model: { profile: c.model_profile, size: c.model_size, revision: c.model_revision ?? null, identitySha256: c.model_identity_sha256 ?? null },
            providerMode: c.provider_mode,
            ...(c.runtime ? { runtime: c.runtime } : {}),
            requestedVoice: voice,
            language: params.language ?? "auto",
            ...(c.seed !== undefined && c.seed !== null ? { seed: c.seed } : {}),
            ...(Object.keys(sampling).length > 0 ? { sampling } : {}),
            text: params.text,
            wav: `artifacts/narration/${params.sceneId}.wav`,
            wavSha256,
            durationSeconds: c.duration_seconds,
            createdAt: c.created_at ?? new Date().toISOString(),
            ...(c.warning ? { warning: c.warning } : {}),
          };
          const takes = await putNarration(LIBRARY_ROOT, dir, [{ audioPath: destPath, files: [{ path: destPath, content: wav }, { path: receiptPath, content: jsonText(receipt) }], record: receipt }]);
          return {
            content: [{ type: "text" as const, text: `✅ ${params.sceneId} — ${c.duration_seconds.toFixed(1)}s, clone voice ${c.voice_id} (${receipt.language}) → ${destPath}; receipt ${receiptPath}${takes}${c.warning ? ` ⚠️ ${c.warning}` : ""}${undeclared(receipt.binding)}` }],
            details: { audioPath: destPath, durationSec: c.duration_seconds, receiptPath, receipt },
          };
        }
        const result = await synthesizeSpeech(params.text, voice, params.speed ?? 1.0, params.instruct, params.language, sampling, params.seed, signal);

        // The worker's own file, read once: what goes to the workspace's artifacts/narration/ is what the receipt hashes.
        const wav = needHeldSync("media", result.audioPath, "the worker's WAV");
        // The receipt: which job, model and speaker made this WAV, beside it (avg-vzb).
        const r = result.result;
        const receipt = {
          provider: WORKER_PROVIDER,
          binding: heldBy(LIBRARY_ROOT, binding, { source: r.model_source, folder: r.model_path, fake: r.provider_mode === "fake" }),
          jobId: r.job_id,
          model: r.model_path ? r.model_path.split("/").pop() : null,
          modelIdentitySha256: r.model_identity_sha256 ?? null,
          providerMode: r.provider_mode ?? null,
          ...(r.runtime ? { runtime: r.runtime } : {}),
          requestedVoice: voice,
          speaker: r.actual_speaker ?? null,
          language: params.language ?? "auto",
          ...(params.instruct ? { instruct: params.instruct } : {}),
          ...(Object.keys(sampling).length > 0 ? { sampling } : {}),
          text: params.text,
          textHash: r.text_hash ?? null,
          wav: `artifacts/narration/${params.sceneId}.wav`,
          wavSha256: createHash("sha256").update(wav).digest("hex"),
          durationSeconds: result.durationSec,
          createdAt: r.completed_at ?? r.created_at ?? new Date().toISOString(),
        };
        const takes = await putNarration(LIBRARY_ROOT, dir, [{ audioPath: destPath, files: [{ path: destPath, content: wav }, { path: receiptPath, content: jsonText(receipt) }], record: receipt }]);

        return {
          content: [{
            type: "text" as const,
            text: `✅ ${params.sceneId} — ${result.durationSec.toFixed(1)}s, ${receipt.speaker ?? voice} (${receipt.language}) → ${destPath}; receipt ${receiptPath}${takes}${undeclared(receipt.binding)}`,
          }],
          details: { audioPath: destPath, durationSec: result.durationSec, receiptPath, receipt },
        };
      } catch (err) {
        // a rented machine without the operator's cap: the estimate and the cap to ask for, nothing started
        const waiting = approvalAnswer(err);
        if (waiting) return waiting;
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_voices -------------------------------------------------------

  pi.registerTool({
    name: "pva_voices",
    label: "List Voices",
    description: "List the voice worker's voice profiles: presets, designed voices and enrolled clone voices (with their id, to use as voice: clone:<id> in pva_synthesize_speech). Enrolling a clone needs the operator's consent and is done by the operator, not here. " +
      `When a ComfyUI server is configured, also its speakers and saved voices (voice: saved:<name> with provider "${COMFYUI_PROVIDER}").`,
    parameters: Type.Object({}),
    async execute() {
      try {
        // The ComfyUI server's voices, when one is configured: listed beside the worker's, never instead of an error of its own.
        const comfy = await comfyUiVoices(LIBRARY_ROOT).then(
          (v) => v && { ...v, text: `ComfyUI server (provider "${COMFYUI_PROVIDER}"):\n- speakers: ${v.speakers.join(", ") || "none"}\n- saved voices: ${v.savedVoices.map((n) => `saved:${n}`).join(", ") || "none"}` },
          (e: unknown) => ({ speakers: [] as string[], savedVoices: [] as string[], text: `ComfyUI server: ${e instanceof Error ? e.message : String(e)}`, error: true }),
        );
        const ttsUrl = process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL;
        let voices: { id: string; name: string; mode: string; language: string }[] = [];
        let text: string;
        try {
          const res = await fetch(`${ttsUrl}/voices`);
          if (!res.ok) throw new Error(`the voice worker answered ${res.status} for /voices`);
          voices = await res.json() as typeof voices;
          text = voices.length === 0 ? "no voice profiles" : voices.map((v) => `- ${v.name}: ${v.mode === "clone" ? `clone:${v.id}` : `${v.mode} ${v.id}`} (${v.language})`).join("\n");
        } catch (e) {
          // Without a ComfyUI server to list, the worker's failure is the answer, as before.
          if (!comfy || "error" in comfy) throw e;
          text = `voice worker: ${shownIn(e instanceof Error ? e.message : String(e))}`;
        }
        if (comfy) text = `${text}\n${comfy.text}`;
        return { content: [{ type: "text" as const, text }], details: { voices, ...(comfy ? { comfyUi: { speakers: comfy.speakers, savedVoices: comfy.savedVoices } } : {}) } as Record<string, unknown> };
      } catch (err) {
        return { content: [{ type: "text" as const, text: `❌ ${err instanceof Error ? err.message : String(err)}` }], details: {}, isError: true as unknown as boolean };
      }
    },
  });

  // --- Tool: pva_write_narration_manifest ---------------------------------

  pi.registerTool({
    name: "pva_write_narration_manifest",
    label: "Write Narration Manifest",
    description:
      "Write the canonical artifacts/narration/narration-manifest.json for an episode, measuring each WAV. Call this after synthesizing narration: the studio, the scene spine, and the timing and caption stages all read the episode's narration through this file, and skip it silently if it is not canonical. Segments default to the WAVs already on disk, or to the segments of a manifest written in an older shape.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      segments: Type.Optional(Type.Array(
        Type.Object({
          segmentId: Type.String({ description: "Segment ID (e.g. s1, s4a)" }),
          wavPath: Type.String({ description: "Episode-relative path to the segment WAV" }),
          text: Type.Optional(Type.String({ description: "Spoken text; becomes the caption cue" })),
          pauseAfterMs: Type.Optional(Type.Integer({ minimum: 0, description: "Silence after this segment" })),
        }),
        { description: "Segments in playback order. Defaults to what the episode already has." },
      )),
      finalWavPath: Type.Optional(Type.String({ description: "Episode-relative path to the assembled narration WAV" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const dir = episodeDir(params.channel, params.series, params.episode);

        // Every path in the document names a file inside the episode, so each
        // one is caller-supplied input that has to be checked before it is read.
        const explicit = params.segments as NarrationSegmentInput[] | undefined;
        for (const relative of [
          ...(explicit ?? []).map((s) => s.wavPath),
          ...(params.finalWavPath ? [params.finalWavPath] : []),
        ]) {
          const guard = await guardEpisodePath(
            LIBRARY_ROOT, params.channel, params.series, params.episode, relative,
          );
          if (!guard.allowed) throw new Error(guard.reason ?? `Path rejected: ${relative}`);
        }

        const segments = assembleNarrationSegments(dir, explicit);
        if (segments.length === 0) {
          throw new Error(
            "No narration segments found. Synthesize speech first, or pass segments explicitly.",
          );
        }

        // Silence at either end is part of the mastered WAV, and a manifest
        // that omits it disagrees with the audio it describes by exactly that
        // much. An existing manifest records it; so does the first segment's
        // start offset.
        // One that is there and cannot be read stops this: it would be written over, and what it said lost.
        const earlier = askHeldTextSync("record", join(dir, ...NARRATION_MANIFEST.split("/")), NARRATION_MANIFEST);
        let existing: unknown;
        try {
          existing = earlier === null ? undefined : JSON.parse(earlier);
        } catch { /* no earlier manifest to learn from */ }

        const document = buildNarrationManifest(dir, {
          episodeId: `${params.channel}/${params.series}/${params.episode}`,
          segments,
          finalWavPath: findFinalWav(dir, params.finalWavPath),
          ...silenceFromLegacyManifest(existing),
        });
        const written = await inOneGo(LIBRARY_ROOT, () => writeNarrationManifest(dir, document));

        const entries = document.entries as Array<{ wav: { durationSeconds: number } }>;
        const captions = (document.captions as unknown[] | undefined)?.length ?? 0;
        const spoken = entries.reduce((total, e) => total + e.wav.durationSeconds, 0);

        return {
          content: [{
            type: "text" as const,
            text: `✅ ${entries.length} segments (${spoken.toFixed(1)}s spoken, ${captions} captions) → ${written}`,
          }],
          details: {
            manifestPath: written,
            segmentCount: entries.length,
            captionCount: captions,
            spokenSeconds: spoken,
            finalWav: (document.finalWav as { path?: string } | undefined)?.path ?? null,
          },
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_compose_multitrack_video ---------------------------------

  pi.registerTool({
    name: "pva_compose_multitrack_video",
    label: "Compose Multitrack Video",
    description: "Compose an animated clip with frame-addressed local buzz, Foley, and music cues into an immutable canonical render.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      videoPath: Type.Optional(Type.String({ default: "assets/animation/visuals.mp4", description: "Visual MP4 relative to the episode" })),
      cueSheetPath: Type.Optional(Type.String({ default: "artifacts/sound-cues.json", description: "Sound cue JSON relative to the episode" })),
      label: Type.Optional(Type.String({ default: "wordless-short", description: "Lowercase kebab-case render label" })),
    }),
    async execute(_toolCallId, params, signal) {
      const relativeVideo = params.videoPath ?? "assets/animation/visuals.mp4";
      const relativeCues = params.cueSheetPath ?? "artifacts/sound-cues.json";
      const placed: string[] = [];
      for (const relative of [relativeVideo, relativeCues]) {
        const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, relative);
        if (!guard.allowed) throw new Error(guard.reason ?? "Composition input path rejected");
        placed.push(guard.resolved!);
      }
      const [videoFull, cuesFull] = placed as [string, string];
      const dir = episodeDir(params.channel, params.series, params.episode);
      const cueSheet = await loadSoundCueSheet(cuesFull);
      const currentPath = join(dir, "output", "current.json");
      return inTurn(currentPath, `the multitrack render of ${unitName(params)}`, async () => {
        const result = await composeMultitrackVideo({
          episodeDir: dir,
          videoPath: videoFull,
          cueSheet,
          label: params.label,
          signal,
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
          details: { render: result },
        };
      });
    },
  });

  // --- Tools: pva_build_timeline and pva_compose_video (ADR-0036) ---------
  // The episode is composed through its edit timeline: a reviewable document
  // in artifacts/, rendered by @av/remotion-composer. No FFmpeg runs here.

  /** A series rule's finding, one line: "⚠️ panel-long at artifacts/edit-timeline.json#…: …". */
  const findingLine = (f: Validation["findings"][number]) => `${f.severity === "error" ? "❌" : "⚠️"} ${f.code} at ${f.path}: ${f.message}`;
  const seriesWarnings = (validation: Validation | null) =>
    (validation?.findings ?? []).filter((f) => f.severity === "warning").map(findingLine);

  const profileParam = Type.Optional(Type.String({
    description: "Output profile id: youtube-1920x1080 (default) or vertical-1080x1920. An episode with episode-spec.json renders its template's profile.",
  }));

  pi.registerTool({
    name: "pva_init_spec",
    label: "Create Episode Spec",
    description: "Create the episode's episode-spec.json as a draft pinned to an exact release of its series' template (templates/<id>/<version>/): every value the editor must supply is __FILL__, and the reply lists them. Never replaces an existing spec. Fill it with the fill-episode-spec skill, then run pva_check_episode.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      template: Type.String({ description: "Template id, as in the series' templates/ folder" }),
      version: Type.String({ description: "Exact release version, x.y.z (no ranges, no latest)" }),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      const result = await withFileMutationQueue(join(dir, "episode-spec.json"), async () =>
        initEpisodeSpec(dir, { episodeRef, template: { id: params.template, version: params.version } }));
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: ["❌ No spec written", ...result.problems.map((p) => `  - ${p.code} at ${p.path}: ${p.message}`)].join("\n") }],
          details: { problems: result.problems } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
      const pin = result.spec.template;
      const lines = [
        `✅ ${result.path}: a draft pinned to ${pin.id}@${pin.version} (${pin.hash})`,
        `${result.placeholders.length} value(s) to fill:`,
        ...result.placeholders.map((p) => `  - ${p}`),
        "Read the release's FORMAT.md and fill them with the fill-episode-spec skill; then pva_check_episode.",
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: result as unknown as Record<string, unknown> };
    },
  });

  pi.registerTool({
    name: "pva_upgrade_spec",
    label: "Upgrade Episode Spec",
    description: "Move the episode's episode-spec.json to a newer release of the same series template (a new look or a corrected standard): the pin becomes that exact release, the data stays and must hold under its schema, the revision goes up by one. Never an implicit latest. Then pva_build_timeline and a new layout sheet: the old review no longer holds.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      version: Type.String({ description: "Exact newer release version, x.y.z, as in the series' templates/<id>/ folder" }),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      const result = await withFileMutationQueue(join(dir, "episode-spec.json"), async () =>
        upgradeEpisodeSpec(dir, { episodeRef, version: params.version }));
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: ["❌ The spec was not moved", ...result.problems.map((p) => `  - ${p.code} at ${p.path}: ${p.message}`)].join("\n") }],
          details: { problems: result.problems } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
      const { from, spec } = result;
      const text = [
        `✅ ${result.path}: ${from.id}@${from.version} → ${spec.template.id}@${spec.template.version} (${spec.template.hash}), revision ${spec.revision}`,
        "Rebuild the timeline (pva_build_timeline), check it, and make a new layout sheet for review.",
      ].join("\n");
      return { content: [{ type: "text" as const, text }], details: result as unknown as Record<string, unknown> };
    },
  });

  pi.registerTool({
    name: "pva_propose_reference",
    label: "Propose Series Reference",
    description: "Propose the episode's current render as one of its series' golden references: freezes its spec and timeline into reviews/references/<id>/ and writes the proposal. Only the operator can approve it (vpr reference approve); nothing here signs. Use it only when the person says this episode is exemplary of the series.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      referenceId: Type.String({ description: "Lowercase kebab-case id, new in the series, e.g. pilot-v1" }),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      const result = await inTurn(join(dir, "output", "current.json"), `the proposal of ${unitName(params)} as a reference`, async () =>
        inOneGo(LIBRARY_ROOT, () => proposeReference(dir, { episodeRef, referenceId: params.referenceId })));
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: ["❌ Nothing proposed", ...result.problems.map((p) => `  - ${p.code} at ${p.path}: ${p.message}`)].join("\n") }],
          details: { problems: result.problems } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
      const { proposal } = result;
      const lines = [
        `✅ proposed ${proposal.id} for ${params.channel}/${params.series} (template ${proposal.template.id}@${proposal.template.version})`,
        ...result.paths.map((p) => `  - ${p}`),
        `render: ${proposal.render.path}`,
        "Only a person can make it a reference. Ask them to run:",
        `  vpr reference approve ${params.channel}/${params.series}/${params.episode} ${proposal.id} --library ${LIBRARY_ROOT}`,
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: result as unknown as Record<string, unknown> };
    },
  });

  pi.registerTool({
    name: "pva_build_timeline",
    label: "Build Edit Timeline",
    description: `Build the episode's edit timeline (${EDIT_TIMELINE_PATH}): compiled from episode-spec.json by its series template's compiler when the episode has a spec, otherwise from its scene images, timing and narration. The reviewable account of what pva_compose_video will render.`,
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      profile: profileParam,
    }),
    async execute(_toolCallId, params) {
      try {
        const dir = episodeDir(params.channel, params.series, params.episode);
        const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
        // Queued with pva_compose_video, which may rebuild the same file.
        const { timeline, warnings, backup, compiledBy, validation } = await inTurn(join(dir, "output", "current.json"), `the timeline of ${unitName(params)}`, async () =>
          inOneGo(LIBRARY_ROOT, () => writeEditTimeline(dir, { episodeRef, ...(params.profile ? { profile: params.profile } : {}) })));
        const count = (id: string) => timeline.tracks.find((t) => t.id === id)?.items.length ?? 0;
        // The picture track is the lowest visual one: "scenes" from the legacy builder, "panels" from a compiler.
        const picture = timeline.tracks.filter((t) => t.type === "visual").sort((a, b) => Number(a.z) - Number(b.z))[0];
        const lines = [
          `✅ ${EDIT_TIMELINE_PATH}: ${picture?.items.length ?? 0} ${picture?.id ?? "scenes"}, ${count("captions")} captions, `
            + `${(timeline.durationInFrames / timeline.fps).toFixed(1)}s, ${timeline.profile.id}`,
          ...(compiledBy
            ? [`compiled by ${compiledBy.compiler} from episode-spec.json revision ${compiledBy.revision} (template ${compiledBy.template.id}@${compiledBy.template.version})`]
            : []),
          ...(backup ? [`previous timeline kept as ${backup}`] : []),
          ...(validation?.validator ? [`series rules ${validation.validator}: no errors`] : []),
          ...seriesWarnings(validation),
          ...warnings.map((w) => `⚠️ ${w}`),
        ];
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { path: EDIT_TIMELINE_PATH, timeline, warnings, compiledBy, validation } as Record<string, unknown>,
        };
      } catch (err) {
        const held = await sentBackAnswer(LIBRARY_ROOT, err);
        if (held) return held;
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {} as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_compose_video",
    label: "Compose Video",
    description: `Render the episode's edit timeline (${EDIT_TIMELINE_PATH}) with Remotion to output/<render-id>.mp4 and move output/current.json. Rebuilds the timeline first when it is missing, when the episode's material changed, or when another profile is asked for; otherwise renders it as it stands, hand edits included.`,
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      profile: profileParam,
      label: Type.Optional(Type.String({ default: "render", description: "Lowercase kebab-case render label" })),
      host: Type.Optional(Type.String({ description: "Render on another machine over SSH (packages/render-worker): a machine of the library's machines file, a tailnet peer name or a render-hosts.json host, or \"auto\" for the first engine that answers; \"local\" renders here. Omitted, the machines file's prefer.remotion decides (here when it says nothing). A named machine draws only the seconds this machine's render cache lacks, and this machine joins them and adds the sound. Needs the render code committed." })),
      hosts: Type.Optional(Type.Array(Type.String(), { description: "A shared render, only when the operator asks for one: the video's one-second segments split among these machines in order, the faster ones (as measured by earlier shared renders) drawing more (\"local\" is this one, the others as for host), then joined on one machine. Instead of host." })),
      assembleOn: Type.Optional(Type.String({ description: "With hosts: the machine that joins the segments, adds the audio and writes the mp4; \"local\" by default, and it need not draw a share." })),
      estimateOnly: Type.Optional(Type.Boolean({ description: "With a rented machine (named in host, hosts or assembleOn, or the executors.render default): check the episode, say what the machine would take and cost (its prepared image or an install at start), and start nothing." })),
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      // Before a machine is asked anything. The render asks again as it starts, since it may have waited for its turn.
      try {
        requireBuildable(LIBRARY_ROOT, episodeRef);
      } catch (err) {
        const held = await sentBackAnswer(LIBRARY_ROOT, err);
        if (held) return held;
        throw err;
      }
      let host = params.host?.trim();
      let hosts = params.hosts?.map((h) => h.trim()).filter(Boolean);
      let assembleOn = params.assembleOn?.trim() || undefined;
      const routed: string[] = [];
      const { machineDeps, studioMachines } = await import("./machines.js");
      const hostsFile = process.env.AVG_RENDER_HOSTS || join(LIBRARY_ROOT, ".render", "render-hosts.json");
      let machines: Machines;
      try {
        machines = studioMachines(LIBRARY_ROOT);
        // No machine asked for: the series', channel's or library's executors.render, then the machines file's preference; here when nothing says.
        if (!host && !hosts?.length) {
          const { chooseExecutor } = await import("./executors.js");
          const { RENDER_JOB } = await import("./rented-render.js");
          const chosen = chooseExecutor(LIBRARY_ROOT, RENDER_JOB, undefined, { channel: params.channel, series: params.series });
          if (chosen.executor) {
            host = chosen.executor;
            routed.push(`${host} chosen by the ${chosen.from}'s executors.${RENDER_JOB}`);
          }
        }
        if (!host && !hosts?.length) {
          // A machine is chosen only when its engine answers (`engine.sh version`), as `auto`
          // asks: one that answers SSH with a broken or missing clone is passed over.
          const config = hostsConfigOf({ configFile: hostsFile, machines });
          const chosen = await place(machines, "remotion", async (m) => {
            const probe = await probeEngine(machineDeps().exec, engineTarget(m.name, { config, peers: [] }));
            if (probe.ok) return { ok: true };
            return { ok: false, reason: probe.reachable ? `answers over SSH, but its engine does not: ${probe.reason}` : probe.reason };
          });
          for (const s of chosen.skipped) routed.push(`${s.name} passed over: ${s.reason}`);
          if (chosen.place.kind === "machine") {
            host = chosen.place.machine.name;
            routed.push(`${host} chosen by the machines file's prefer.remotion`);
          }
        }
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ ${(err as { code?: string }).code ? `${(err as { code?: string }).code}: ` : ""}${err instanceof Error ? err.message : String(err)}` }],
          details: { code: (err as { code?: string }).code ?? null } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
      if (host === LOCAL_MACHINE) host = undefined;
      const remote = {
        key: `${params.channel}/${params.series}/${params.episode}`,
        configFile: hostsFile,
        machines,
        onLog(line: string) {
          onUpdate?.({ content: [{ type: "text" as const, text: line }], details: { engine: line } });
        },
        ...(signal ? { signal } : {}),
      };
      const speedsFile = process.env.AVG_RENDER_SPEEDS || join(LIBRARY_ROOT, ".render", "render-speeds.json");
      try {
        if (host && hosts?.length) throw new Error("host or hosts, not both");
        if (assembleOn && !hosts?.length) throw new Error("assembleOn goes with hosts");
        // A rented machine (named here, or the executors.render default): started for this render, readied,
        // deleted after, its cost in the episode's budget (rented-render.ts). Named alone, it draws and assembles.
        const { rentedInCall } = await import("./rented-render.js");
        const rented = rentedInCall(machines, { ...(host ? { host } : {}), ...(hosts ? { hosts } : {}), ...(assembleOn ? { assembleOn } : {}) });
        if (params.estimateOnly && !rented) throw new Error("estimateOnly goes with a rented machine (in host, hosts or assembleOn, or the executors.render default)");
        if (rented) {
          if (host === rented) {
            hosts = [rented];
            assembleOn = rented;
            host = undefined;
          }
          const { machineLines, planLines, renderedLines, renderOnRented } = await import("./rented-render.js");
          const bar = renderProgressBar(Date.now());
          const result = await renderOnRented({
            libraryRoot: LIBRARY_ROOT, machine: rented, episodes: [{ ref: episodeRef, dir }],
            ...(params.profile ? { profile: params.profile } : {}), ...(params.label ? { label: params.label } : {}),
            hosts: hosts!, assembleOn: assembleOn ?? LOCAL_MACHINE, ...(params.estimateOnly ? { estimateOnly: true } : {}),
            ...(params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
            remote: { configFile: hostsFile, machines }, speedsFile,
            turn: (_jobs, task) => inTurn(join(dir, "output", "current.json"), `the render of ${unitName(params)} on ${rented}`, async () => {
              requireBuildable(LIBRARY_ROOT, episodeRef);
              return task();
            }, { signal }),
            ...(signal ? { signal } : {}), onLog: remote.onLog,
            onProgress(_ref, progress) {
              const line = bar(progress, Date.now());
              if (line) onUpdate?.({ content: [{ type: "text" as const, text: line }], details: { progress } });
            },
          }, machines);
          const only = result.episodes[0];
          if (result.estimateOnly || !only) {
            const lines = only && !only.ok ? [`❌ ${only.code ? `${only.code}: ` : ""}${only.error}`] : [`estimate only, nothing started:`, ...planLines(result.plan)];
            return { content: [{ type: "text" as const, text: [...lines, ...routed].join("\n") }], details: result as unknown as Record<string, unknown>, ...(only && !only.ok ? { isError: true as unknown as boolean } : {}) };
          }
          if (!only.ok) {
            return {
              content: [{ type: "text" as const, text: [`❌ ${only.code ? `${only.code}: ` : ""}${only.error}`, ...machineLines(result), ...routed].join("\n") }],
              details: result as unknown as Record<string, unknown>,
              isError: true as unknown as boolean,
            };
          }
          return {
            content: [{ type: "text" as const, text: [...renderedLines(only.render), ...machineLines(result), ...routed].join("\n") }],
            details: { ...only.render, rented: result.machines, plan: result.plan } as unknown as Record<string, unknown>,
          };
        }
        return await inTurn(join(dir, "output", "current.json"), `the render of ${unitName(params)}`, async () => {
          if (signal?.aborted) throw new Error("cancelled");
          const bar = renderProgressBar(Date.now());
          const render = await renderEpisode(dir, {
            episodeRef,
            by: runBy(),
            env: await studioEnvironment(),
            ...(params.profile ? { profile: params.profile } : {}),
            ...(params.label ? { label: params.label } : {}),
            ...(hosts?.length
              ? { render: sharedRenderer({ ...remote, hosts, speedsFile, ...(assembleOn ? { assembleOn } : {}) }) }
              // A named engine draws only the seconds this machine's cache lacks,
              // and this machine joins them: a correction redraws its seconds there.
              : host && host !== "auto"
                ? { render: sharedRenderer({ ...remote, hosts: [host], speedsFile: process.env.AVG_RENDER_SPEEDS || join(LIBRARY_ROOT, ".render", "render-speeds.json") }) }
                : host
                  ? { render: remoteRenderer({ ...remote, host }) }
                  : {}),
            onProgress(progress) {
              const line = bar(progress, Date.now());
              if (line) onUpdate?.({ content: [{ type: "text" as const, text: line }], details: { progress } });
            },
            // Cancelled while the render is read back: its measures end, and nothing of it is kept.
            ...(signal ? { signal } : {}),
          });
          const mb = (render.result.sizeBytes / 1024 / 1024).toFixed(1);
          const engine = (render.result as Partial<RemoteRenderResult & SharedRenderResult>).engine;
          const where = engine?.shares
            ? `shared: ${engine.shares.some((s) => s.runs.length > 0)
              ? engine.shares.filter((s) => s.runs.length > 0).map((s) => `${s.host} ${s.runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(",")} s in ${s.seconds.toFixed(0)} s`).join(", ")
              : "every second from the cache, none drawn"}; joined on ${engine.assembler}, ${engine.sentFiles} file(s) sent`
            : engine
              ? `rendered on ${engine.host}${engine.concurrency ? ` with ${engine.concurrency} Chrome tab(s)` : ""}, ${engine.sentFiles} file(s) sent`
              : `${render.concurrency} Chrome tab(s)`;
          const lines = [
            `✅ output/${render.renderId}.mp4 — ${render.result.durationSeconds.toFixed(1)}s, ${mb}MB, ${render.result.profile}, ${where}`,
            ...routed,
            ...(engine?.warnings ?? []).map((warning) => `⚠️ shared render: ${warning}`),
            ...(render.rebuilt ? [`timeline rebuilt: ${render.rebuilt}`] : [`rendered ${EDIT_TIMELINE_PATH} as it stands`]),
            ...(render.compiledBy
              ? [`compiled by ${render.compiledBy.compiler} from episode-spec.json revision ${render.compiledBy.revision}`
                + (render.compiledBy.editedByHand ? ", then edited by hand" : "")]
              : []),
            ...(render.backup ? [`previous timeline kept as ${render.backup}`] : []),
            ...seriesWarnings(render.validation),
            ...render.warnings.map((w) => `⚠️ ${w}`),
          ];
          return { content: [{ type: "text" as const, text: lines.join("\n") }], details: render as unknown as Record<string, unknown> };
        });
      } catch (err) {
        // a rented machine without the operator's cap: the estimate and the cap to ask for, nothing started
        const waiting = approvalAnswer(err) ?? await sentBackAnswer(LIBRARY_ROOT, err);
        if (waiting) return waiting;
        const e = err as { message?: string; code?: string; problems?: Array<{ code: string; message: string; path?: string }> };
        const problems = (e.problems ?? []).map((p) => `  - ${p.code}${p.path ? ` at ${p.path}` : ""}: ${p.message}`);
        return {
          content: [{ type: "text" as const, text: [`❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(err)}`, ...problems].join("\n") }],
          details: { code: e.code ?? null, problems: e.problems ?? [], ...noBrowserDetails(err) } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_check_episode",
    label: "Check Episode",
    description: `Check what pva_compose_video would render against the episode's series rules, without writing or rendering anything: which timeline (${EDIT_TIMELINE_PATH} as it stands, or a recompiled one and why) and every finding, errors first. An episode without a spec, or whose template names no validator, has no series rules.`,
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      profile: profileParam,
    }),
    async execute(_toolCallId, params) {
      try {
        const dir = episodeDir(params.channel, params.series, params.episode);
        const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
        // Reads only: not queued with the tools that write current.json.
        const decision = decideEditTimeline(dir, { episodeRef, ...(params.profile ? { profile: params.profile } : {}) });
        const validation = decision.validation;
        const findings = [...(validation?.findings ?? [])].sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning"));
        const errors = findings.filter((f) => f.severity === "error").length;
        const lines = [
          decision.rebuilt === null
            ? `${EDIT_TIMELINE_PATH} would be rendered as it stands`
            : `the timeline would be recompiled: ${decision.rebuilt}`,
          !validation?.validator
            ? "no series rules for this episode"
            : errors > 0
              ? `❌ ${errors} error(s) against ${validation.validator}: pva_compose_video would refuse it`
              : `✅ ${validation.validator}: no errors`,
          ...findings.map((f) => `  ${findingLine(f)}`),
          ...decision.warnings.map((w) => `⚠️ ${w}`),
        ];
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { rebuilt: decision.rebuilt, validation } as Record<string, unknown>,
        };
      } catch (err) {
        const e = err as { message?: string; problems?: Array<{ code: string; message: string; path?: string }> };
        const problems = (e.problems ?? []).map((p) => `  - ${p.code}${p.path ? ` at ${p.path}` : ""}: ${p.message}`);
        return {
          content: [{ type: "text" as const, text: [`❌ ${e.message ?? String(err)}`, ...problems].join("\n") }],
          details: { problems: e.problems ?? [] } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_layout_sheet",
    label: "Layout Sheet",
    description: `Render the episode's layout sheet: small stills of the timeline pva_compose_video would render without a profile argument, at the first and last frame, spread over its sections and at its series' declared instants, and one labelled grid of them (artifacts/layout-sheet/sheet.jpg). Open the grid and read it tile by tile with the review-layout-sheet skill before a render is spent. Refuses a timeline that breaks the series' rules.`,
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      try {
        // Queued with pva_compose_video, which may rewrite the timeline this shows.
        const sheet = await inTurn(join(dir, "output", "current.json"), `the layout sheet of ${unitName(params)}`, async () => makeLayoutSheet(dir, { episodeRef, by: runBy() }));
        const { report } = sheet;
        const lines = [
          `✅ layout sheet: ${report.frames.length} frames, ${report.sheet.columns}×${report.sheet.rows}, rules ${report.rules.source}`,
          ...(sheet.reused ? ["it already pictured this timeline: kept as it was, with its review"] : []),
          `open it: ${sheet.sheetPath}`,
          sheetApprovalPolicy(dir).approval === "auto"
            ? "the series sets sheet.approval: auto — read every tile, then record what you found with pva_record_sheet_reading"
            : "the operator approves it (vpr sheet approve) after reading it",
          `stills: ${join(dir, "artifacts", "layout-sheet", "frames")}`,
          `inputs ${report.inputsHash}`,
          ...(report.rebuilt ? [`it shows the timeline a render would recompile first: ${report.rebuilt}`] : []),
          ...report.warnings.map((w) => `⚠️ ${w}`),
        ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: sheet as unknown as Record<string, unknown> };
      } catch (err) {
        const held = await sentBackAnswer(LIBRARY_ROOT, err);
        if (held) return held;
        const e = err as { message?: string; code?: string; problems?: Array<{ code: string; message: string; path?: string }> };
        const problems = (e.problems ?? []).map((p) => `  - ${p.code}${p.path ? ` at ${p.path}` : ""}: ${p.message}`);
        return {
          content: [{ type: "text" as const, text: [`❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(err)}`, ...problems].join("\n") }],
          details: { code: e.code ?? null, problems: e.problems ?? [], ...noBrowserDetails(err) } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_record_sheet_reading",
    label: "Record Sheet Reading",
    description: "Only where the operator set `sheet.approval: auto` in the series' (or channel's) settings.yaml: record your reading of the CURRENT layout sheet as its review (artifacts/layout-sheet/review.json, origin: policy). Call it after opening the grid and reading every tile with the review-layout-sheet skill. `problems`: every problem found, one per entry (`#07 · 00:03.07 — the caption covers the cup`); empty only when you read every tile and found none. With problems the sheet is rejected and the render refuses it: stop and tell the operator. Refused where the series keeps the operator's review, or when the sheet is missing or stale.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      problems: Type.Array(Type.String(), { description: "Every problem found on the sheet, tile by tile; [] when every tile was read and none was found" }),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      const episodeRef = { channel: params.channel, series: params.series, episode: params.episode };
      try {
        const read = await inTurn(join(dir, "output", "current.json"), `the reading of ${unitName(params)}'s layout sheet`, async () =>
          inOneGo(LIBRARY_ROOT, () => recordSheetReading(dir, { episodeRef }, { problems: params.problems })));
        const text = read.decision === "approved"
          ? `✅ sheet approved by policy (${read.policy.from}): the render may use it\nreview: ${read.path}`
          : `⛔ sheet rejected: ${params.problems.length} problem(s) recorded; the render refuses it. Stop and tell the operator what you found, and what you propose to change.\nreview: ${read.path}`;
        return { content: [{ type: "text" as const, text }], details: read as unknown as Record<string, unknown> };
      } catch (err) {
        const e = err as { message?: string; problems?: Array<{ code: string; message: string }> };
        return {
          content: [{ type: "text" as const, text: `❌ ${e.problems?.[0]?.code ? `${e.problems[0].code}: ` : ""}${e.message ?? String(err)}` }],
          details: { problems: e.problems ?? [] } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_compare_versions",
    label: "Compare Versions",
    description: "Prove a correction touched only what was asked (UP-54): compare two renders of the episode — or a golden reference of its series — at the same instants (the layout sheet's, about 24, aligned section by section; or the `times` given), and report every compared frame that differs and every section added, removed or resized. Name the sections the correction should change in `expect`; the verdict is ok when every difference found is inside them. Only the compared instants are seen: pass `times` inside the corrected part to look closer. Writes reviews/compare/<old>--<new>/ with changed.jpg (old | new | difference) to open.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      old: Type.String({ description: "The version delivered before the correction: a render id (output/<render-id>.mp4) or reference:<template-id>/<reference-id>" }),
      new: Type.Optional(Type.String({ description: "The corrected version; default the current render" })),
      expect: Type.Optional(Type.Array(Type.String(), { description: "Section ids the correction should change; a trailing * matches a prefix (block-*)" })),
      threshold: Type.Optional(Type.Number({ description: "Mean grey difference (0–255) above which a frame has changed; default 1. A frame also changes when enough of its pixels do" })),
      times: Type.Optional(Type.Array(Type.Number(), { description: "Compare at these seconds of the new version instead of the layout sheet's instants" })),
      shifts: Type.Optional(Type.Array(Type.Object({ from: Type.Number(), by: Type.Number() }), { description: "Only for renders without a timeline: from <from> seconds on, the old version is <by> seconds later" })),
    }),
    async execute(_toolCallId, params) {
      const dir = episodeDir(params.channel, params.series, params.episode);
      try {
        const { report, changedPath } = await compareVersions(dir, {
          old: params.old,
          ...(params.new ? { new: params.new } : {}),
          ...(params.expect ? { expect: params.expect } : {}),
          ...(params.threshold !== undefined ? { threshold: params.threshold } : {}),
          ...(params.times ? { times: params.times } : {}),
          ...(params.shifts ? { shifts: params.shifts } : {}),
        });
        const verdict = report.verdict === "ok"
          ? `✅ ok: every difference found is inside ${report.expect!.join(", ")}`
          : report.verdict === "unexpected-changes"
            ? `❌ unexpected changes outside ${report.expect!.join(", ")}: ${report.unexpected.length} frame(s), ${report.unexpectedStructure.length} section(s)`
            : `${report.changed.length} of ${report.pairs.length} frames differ (no expectation given)`;
        const lines = [
          `${verdict} — ${report.old.ref} → ${report.new.ref}, ${report.pairs.length} instants compared, aligned by ${report.alignment}`,
          ...report.structure.map((c) =>
            `  ${report.unexpectedStructure.includes(c) ? "❌" : "·"} ${c.section ?? "the video"} ${c.change} (${c.oldFrames} → ${c.newFrames} frames)`),
          ...report.pairs.filter((p) => p.changed).map((p) =>
            `  ${report.unexpected.includes(p.index) ? "❌" : "·"} #${String(p.index).padStart(2, "0")} · ${p.seconds.toFixed(2)}s · ${p.section ?? "no section"} · `
            + (p.reason ?? `diff ${p.meanDiff} (${Math.round((p.changedShare ?? 0) * 100)}%)`)),
          ...(changedPath ? [`open: ${changedPath}`] : []),
          ...[...report.old.notes, ...report.new.notes, ...report.warnings].map((w) => `⚠️ ${w}`),
        ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { report, changedPath } as Record<string, unknown> };
      } catch (err) {
        const e = err as { message?: string; code?: string };
        return {
          content: [{ type: "text" as const, text: `❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(err)}` }],
          details: { code: e.code ?? null } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  pi.registerTool({
    name: "pva_align_take",
    label: "Align Take",
    description: "Measure a narration take's word timing (speech.align): when each word of its written text is said in its audio, by forced alignment, written beside the take and named in artifacts/narration/takes.json — what the series compiler reads. Local Qwen3-ForcedAligner in the voice worker by default (free); provider \"elevenlabs\" only when the person asks for it (paid, through the spend ledger); provider \"synthesis\" for a take pva_synthesize_speech made with ElevenLabs (free: it reads the word timings that synthesis returned). Never switches provider on its own.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      take: Type.String({ description: "The take's id in takes.json" }),
      provider: Type.Optional(StringEnum(ALIGN_PROVIDERS as unknown as ["qwen-local", "elevenlabs", "derived", "synthesis"], { description: "Leave it out unless the person names one: it is then whom the unit chose for words-timed, else qwen-local; derived: a take made by pva_edit_audio, its words carried from the takes it was cut from (no aligner); synthesis: a take whose <name>.synthesis.json holds the words its speech provider timed (ElevenLabs through pva_synthesize_speech; no aligner, $0)" })),
      language: Type.Optional(Type.String({ description: "ISO 639-1 code (it, en…) when the take does not give one" })),
    }),
    async execute(_toolCallId, params) {
      let provider = params.provider as string | undefined;
      let binding: ModelBinding | null = null;
      const unit = unitOf(params);
      try {
        const dir = where(params).dir;
        ({ provider, binding } = alignerFor(LIBRARY_ROOT, unit, provider));
        const apiKey = (await studioEnvironment())[ELEVENLABS_KEY_NAME];
        let alignedOn: string | undefined;
        const result = await alignTake(dir, {
          take: params.take,
          by: runBy(),
          provider: provider as AlignProvider,
          ...(binding ? { binding: alignedWith(binding) } : {}),
          ...(params.language ? { language: params.language } : {}),
          workerUrl: process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL,
          ...(provider === "elevenlabs" && apiKey ? {
            elevenlabs: {
              apiKey,
              reserveId: () => alignedOn,
              // Through the episode's spend ledger (avg-91o), at the profile's price per minute.
              pay: <T>(minutes: number, call: () => Promise<T>) => paidCall(
                { libraryRoot: LIBRARY_ROOT, ...episodeOf(where(params), "alignment with ElevenLabs") },
                {
                  capability: "speech.align", provider: "elevenlabs", model: "forced-alignment", purpose: `align ${params.take}`, binding: binding ?? undefined,
                  estimate: {
                    estimate: { currency: "USD", micros: toMicros(elevenLabsAlignmentUsd(minutes)) },
                    priced: true,
                    profile: "elevenlabs-forced-alignment",
                  },
                },
                async (spend) => {
                  alignedOn = spend.reserveId;
                  spend.sending();
                  try {
                    return { value: await call() };
                  } catch (e) {
                    // Refused before any processing: nothing was billed.
                    if (e instanceof AlignError && ["auth", "quota", "rate-limited", "bad-request", "unreachable"].includes(e.code)) spend.refused();
                    throw e;
                  }
                },
              ),
            },
          } : {}),
        });
        const { timing } = result;
        const lines = [
          `✅ ${params.take}: ${timing.words.length} words, ${provider} (${(timing.alignment as { model: string }).model}) → ${result.path}`,
          ...(result.pauses.length > 0 ? [`pauses over 0.35 s inside the speech: ${result.pauses.map((p) => `${p.toFixed(2)}s`).join(", ")}`] : []),
          ...(result.sound ?? []).map((note) => `⚠️ ${note}`),
          ...(result.unmapped.length > 0 ? [`⚠️ not placed by the aligner (given the gap around them): ${result.unmapped.join(" ")}`] : []),
        ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: result as unknown as Record<string, unknown> };
      } catch (err) {
        let e = err as { message?: string; code?: string; name?: string };
        const code = e.code;
        // Nobody aligns in its place unasked: who else could is said.
        if (code === "no-key" && binding) e = { message: `${e.message}. ${notHere(LIBRARY_ROOT, { binding, profile: null }, `${ELEVENLABS_KEY_NAME} is not set`, unit).message}` };
        return {
          content: [{ type: "text" as const, text: `❌ ${code ? `${code}: ` : ""}${e.message ?? String(err)}` }],
          details: { code: code ?? null } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_verify_take (avg-8hs.3) ---------------------------------

  pi.registerTool({
    name: "pva_verify_take",
    label: "Verify Take",
    description: "Check that a narration take says its text, before it is used: a local transcription (Whisper, in the voice worker, $0) made without the text " +
      "is compared with it — words or whole lines missing, extra, heard differently — and the take's alignment shows runs of words given almost no time " +
      "(not said, or mistimed). Also measures every pause at a verse end, a stanza end and inside a line, and the take's edges. Writes " +
      "artifacts/takes/<take>.verification.json. Judging the pauses is the series' or channel's rule (its skill or validator), not this tool's.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      take: Type.String({ description: "The take's id in takes.json" }),
      language: Type.Optional(Type.String({ description: "ISO 639-1 code (it, en…) when the take does not give one" })),
    }),
    async execute(_toolCallId, params) {
      try {
        const { path, report } = await verifyTake(where(params).dir, params.take, {
          transcribe: workerTranscriber(process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL),
          ...(params.language ? { language: params.language } : {}),
        });
        const p = report.pauses;
        const fmt = (s: { count: number; min: number | null; median: number | null; max: number | null }) => s.count ? `${s.count}: ${s.min}–${s.max} s, median ${s.median} s` : "none";
        const lines = [
          `${report.concerns.length === 0 ? "✅" : "⚠️"} ${params.take}: ${report.words.matched}/${report.words.expected} written words heard (${report.transcriber.model}) → ${path}`,
          ...(p ? [`pauses at verse ends ${fmt(p.verse)}; at stanza ends ${fmt(p.stanza)}; inside lines ≥ 0.2 s: ${p.line.length}`] : []),
          ...(report.edges ? [`starts after ${report.edges.leadSeconds} s, ends ${report.edges.tailSeconds} s after the last word${report.edges.endsLoud ? " (still loud)" : ""}`] : []),
          ...report.concerns.map((c) => `- ${c}`),
        ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { path, report } as unknown as Record<string, unknown> };
      } catch (err) {
        const e = err as { message?: string; code?: string };
        return {
          content: [{ type: "text" as const, text: `❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(err)}` }],
          details: { code: e.code ?? null } as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_register_take (avg-dcf.6.6) ----------------------------

  pi.registerTool({
    name: "pva_register_take",
    label: "Register Take",
    description: "Make an audio file a narration take of artifacts/narration/takes.json (what pva_align_take and the series compilers read): copied to assets/takes/<take>.<hash8>.<ext>, hashed, measured, with its text and the voice that said it, and placed in a unit's sequence — e.g. a short's unit \"recital\": titolo, then recita with pauseBefore 1. Registering a take again replaces it in place; a timing that measured other audio or text is dropped (align it again).",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      take: Type.String({ description: "The take's id (letters, digits, . _ -), e.g. titolo, recita" }),
      audio: Type.String({ description: "The audio file a speech tool made, relative to the episode, e.g. artifacts/narration/titolo.wav" }),
      text: Type.String({ description: "The written text the take says, exactly as shown on screen" }),
      spokenText: Type.Optional(Type.String({ description: "What the speech tool was given, when it differs from text (pronunciation spellings)" })),
      language: Type.Optional(Type.String({ description: "ISO 639-1, e.g. it" })),
      role: Type.Optional(Type.String({ description: "Who says it, e.g. guida, recitante" })),
      provider: Type.String({ description: "What made it, e.g. qwen3-tts-local, elevenlabs" }),
      model: Type.Optional(Type.String()),
      voiceId: Type.Optional(Type.String({ description: "The preset, designed or cloned voice used" })),
      direction: Type.Optional(Type.String({ description: "The instruction sent with the text (Qwen's direction)" })),
      settings: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Provider parameters, as sent" })),
      unit: Type.Optional(Type.String({ description: "The unit the take plays in, e.g. recital" })),
      pauseBefore: Type.Optional(Type.Number({ minimum: 0, maximum: 10, description: "Seconds of silence before this take in its unit (0–10; ignored for the unit's first take)" })),
      position: Type.Optional(Type.Integer({ minimum: 0, description: "Where the take goes in its unit (0 = first); by default appended, or kept in place when already there" })),
    }),
    async execute(_toolCallId, params) {
      try {
        const dir = where(params).dir;
        const result = await registerTake(dir, {
          by: runBy(),
          take: params.take,
          audio: params.audio,
          text: params.text,
          ...(params.spokenText !== undefined ? { spokenText: params.spokenText } : {}),
          ...(params.language !== undefined ? { language: params.language } : {}),
          ...(params.role !== undefined ? { role: params.role } : {}),
          voice: {
            provider: params.provider,
            ...(params.model !== undefined ? { model: params.model } : {}),
            ...(params.voiceId !== undefined ? { voiceId: params.voiceId } : {}),
            ...(params.direction !== undefined ? { direction: params.direction } : {}),
            ...(params.settings !== undefined ? { settings: params.settings as Record<string, unknown> } : {}),
          },
          ...(params.unit !== undefined ? { unit: {
            id: params.unit,
            ...(params.pauseBefore !== undefined ? { pauseBefore: params.pauseBefore } : {}),
            ...(params.position !== undefined ? { position: params.position } : {}),
          } } : {}),
        });
        const audio = result.take.audio as { durationSeconds: number };
        const lines = [
          `✅ take ${params.take}: ${audio.durationSeconds.toFixed(2)}s → ${result.audioPath}`,
          ...(result.sequence ? [`unit ${params.unit}: ${result.sequence.map((e) => (e.pauseBefore !== undefined ? `+${e.pauseBefore}s ${e.take}` : e.take)).join(" → ")}`] : []),
          ...(result.timingDropped ? ["⚠️ its timing measured other audio or text and was dropped: run pva_align_take"] : []),
          ...(result.recordNotRead ? [`⚠️ ${result.recordNotRead}: the take does not say how the model that spoke it was chosen`] : []),
        ];
        return { content: [{ type: "text" as const, text: lines.join("\n") }], details: result as unknown as Record<string, unknown> };
      } catch (err) {
        const e = err as { message?: string; code?: string };
        return {
          content: [{ type: "text" as const, text: `❌ ${e.code ? `${e.code}: ` : ""}${e.message ?? String(err)}` }],
          details: (err instanceof RegisterTakeError ? { code: err.code, retryable: err.retryable } satisfies TakeRefusal : { code: e.code ?? null }) as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_render_terminal (via VHS) -----------------------------

  pi.registerTool({
    name: "pva_render_terminal",
    label: "Render Terminal Recording",
    description: "Render a VHS terminal recording from a .tape file. Saves MP4 to episode assets/tapes/.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      sceneId: Type.String({ description: "Scene ID (e.g. s4a, s5)" }),
      tapeContent: Type.Optional(Type.String({ description: "Inline .tape file content (alternative to tapePath)" })),
      tapePath: Type.Optional(Type.String({ description: "Path to existing .tape file relative to episode" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      // Recording is done by @av/terminal-recorder. This used to shell out to
      // vhs here, with the tape handling, the Output directive, the move into
      // assets/ and the ffprobe all inlined — none of which is studio work.
      // What is left is studio work: where an episode keeps its tapes, and how
      // the result is reported to Pi.
      try {
        const dir = episodeDir(params.channel, params.series, params.episode);

        let tape: { content: string } | { path: string };
        if (params.tapeContent) {
          tape = { content: params.tapeContent };
        } else if (params.tapePath) {
          const held = await guardPath(dir, params.tapePath, "its unit");
          if (!held.allowed) throw new Error(held.reason ?? `Tape path rejected: ${params.tapePath}`);
          tape = { path: held.resolved! };
        } else {
          throw new Error("Either tapeContent or tapePath is required");
        }

        // The recording and its tape are named by the scene: each held in the unit before its folder is made (ADR-0104).
        const outputPath = await writePlace(dir, dir, join(dir, "assets", "tapes", `${params.sceneId}.mp4`));
        await writePlace(dir, dir, join(dir, "assets", "tapes", `${params.sceneId}.tape`));

        const { record } = await import("@av/terminal-recorder");
        const recording = record({
          tape,
          outputPath,
        });

        // Probing is the media.probe capability, provided by the composer.
        // Inlining ffprobe here again would be the same mistake in miniature.
        const { probeMedia } = await import("@av/video-composer");
        const probed = await probeMedia(recording.outputPath, recording.bytes);
        const durationSec = probed.durationSec ?? 0;

        return {
          content: [{
            type: "text" as const,
            text: `✅ ${params.sceneId} — ${durationSec.toFixed(1)}s, ` +
              `${(recording.bytes / 1024).toFixed(0)}KB → assets/tapes/${params.sceneId}.mp4`,
          }],
          details: {
            outputPath: recording.outputPath,
            tapePath: recording.tapePath,
            durationSec,
            fileSize: recording.bytes,
          },
        };
      } catch (err) {
        // The recorder's errors already say what to do about them — a missing
        // vhs names the install command — so they are passed through rather
        // than flattened into "failed".
        const detail = err && typeof err === "object" && "detail" in err
          ? String((err as { detail: unknown }).detail)
          : "";
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{
            type: "text" as const,
            text: `❌ Failed: ${message}${detail ? `\n${detail}` : ""}`,
          }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_probe_media ---------------------------------------------

  pi.registerTool({
    name: "pva_probe_media",
    label: "Probe Media",
    description: "Probe a media file for metadata: dimensions, duration, codec.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      assetPath: Type.String({ description: "Relative path within episode (e.g. assets/images/s1.jpg)" }),
    }),
    async execute(_toolCallId, params, signal) {
      try {
        const dir = where(params).dir;
        const held = await guardPath(dir, params.assetPath, "its unit");
        if (!held.allowed) throw new Error(held.reason ?? `Asset path rejected: ${params.assetPath}`);
        const fullPath = held.resolved!;
        const meta = await probeAsset(fullPath, params.assetPath, signal);
        const summary = {
          path: fullPath,
          exists: existsSync(fullPath),
          format: meta.format?.format_name,
          duration: meta.format?.duration,
          size: meta.format?.size,
          streams: (meta.streams || []).map((s: any) => ({
            codec: s.codec_name,
            type: s.codec_type,
            width: s.width,
            height: s.height,
            channels: s.channels,
          })),
        };

        return {
          content: [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }],
          details: { probe: summary } as Record<string, unknown>,
        };
      } catch (err) {
        return {
          content: [{ type: "text" as const, text: `❌ Failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {} as Record<string, unknown>,
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_capability_status ---------------------------------------

  pi.registerTool({
    name: "pva_capability_status",
    label: "Capability Status",
    description:
      "Check which media production capabilities are available and their status. Pass channel and series to " +
      "learn the image route that series resolves (fal.ai or openai-codex) and whether it is ready.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "Channel slug, with series: report that series' image route" })),
      series: Type.Optional(Type.String({ description: "Series slug, with channel" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const caps: Record<string, { available: boolean; detail: string }> = {};
      const { elevenLabsStatus, imageGenerationStatus, modelGenerationStatus, motionGenerationStatus, rigCreationStatus, videoGenerationStatus, voiceWorkerStatus } = await import("./capability-status.js");

      // Generated media: the route the series resolves, each with its own readiness (avg-twq).
      // Video generation (MiniMax H3, Wan 2.2) specifically requires fal.ai.
      let falConfigured = false;
      try {
        falConfigured = Boolean((await resolveConfig()).falKeyRef);
      } catch { /* generated-media clients unavailable: fal reads as not configured */ }
      const registry = (ctx as { modelRegistry?: { getApiKeyForProvider(p: string): Promise<string | undefined> } } | undefined)?.modelRegistry;
      caps["image-generation"] = await imageGenerationStatus({
        libraryRoot: LIBRARY_ROOT,
        ...(params.channel && params.series ? { series: { channel: params.channel, series: params.series } } : {}),
        falConfigured,
        codexLoggedIn: async () => Boolean(registry && await registry.getApiKeyForProvider(CODEX_PROVIDER)),
      }).catch((e: unknown) => ({ available: false, detail: e instanceof Error ? e.message : String(e) }));
      // Video generation through fal: MiniMax H3, Wan 2.2 turbo and H3 Max lip-sync, each with its own line.
      Object.assign(caps, videoGenerationStatus(falConfigured));
      // 3D models through fal: a character's model, a prop in the round.
      Object.assign(caps, modelGenerationStatus(falConfigured));
      Object.assign(caps, rigCreationStatus(falConfigured));
      Object.assign(caps, motionGenerationStatus(falConfigured));
      // A location's 3D set, through World Labs Atlas (ADR-0057): its own key, its own prices.
      const { atlasEnv, locationSetsStatus, readAtlasSettings } = await import("./location-tools.js");
      Object.assign(caps, locationSetsStatus(Boolean((await atlasEnv()).WLT_API_KEY), readAtlasSettings(LIBRARY_ROOT)));

      // The voice worker: speech only with a CustomVoice model installed, alignment only with /align (avg-twq, avg-07q).
      Object.assign(caps, await voiceWorkerStatus(process.env.AVG_TTS_WORKER_URL || DEFAULT_TTS_WORKER_URL));
      Object.assign(caps, elevenLabsStatus(Boolean((await studioEnvironment())[ELEVENLABS_KEY_NAME])));
      // Speech from a ComfyUI server: optional, never a fallback for the worker.
      caps[`text-to-speech-${COMFYUI_PROVIDER}`] = await comfyUiSpeechStatus(LIBRARY_ROOT);
      // Any other workflow on the same server (pva_comfyui_run): images, video, music.
      caps["comfyui-workflows"] = await comfyUiWorkflowsStatus(LIBRARY_ROOT);

      // FFmpeg
      try {
        const asked = spawnSync(ffmpegOf(), ["-version"], { encoding: "utf-8", windowsHide: true });
        if (asked.error) throw asked.error;
        const ver = asked.stdout.split("\n")[0]!.trim();
        caps["video-composition"] = { available: true, detail: ver || "ffmpeg available" };
      } catch (error) {
        const said = error as NodeJS.ErrnoException;
        caps["video-composition"] = { available: false, detail: said.code === "ENOENT" ? "ffmpeg not found" : said.message };
      }

      // VHS terminal recording
      try {
        // The recorder answers this itself, including what to install when it
        // is missing. Asking vhs directly meant the agent owned a second, and
        // slightly different, opinion about the same thing.
        const { probe } = await import("@av/terminal-recorder");
        caps["terminal-recording"] = probe();
      } catch (err) {
        caps["terminal-recording"] = {
          available: false,
          detail: err instanceof Error ? err.message : String(err),
        };
      }

      // The operator's machines (ADR-0056): each asked whether it answers, and where each role goes.
      const { machinesCapabilities, machinesReport } = await import("./machines.js");
      Object.assign(caps, machinesCapabilities(await machinesReport(LIBRARY_ROOT)));

      // Editable 3D scenes: use the same composition-aware status as the adapter.
      const { blenderCapabilityStatus } = await import("./blender-tools.js");
      Object.assign(caps, await blenderCapabilityStatus());

      // Graphics
      caps["graphics-rendering"] = { available: false, detail: "Not yet wired (sgr-3i9.4)" };

      // Deterministic rigged vector animation
      try {
        const asked = spawnSync("magick", ["-version"], { stdio: "ignore", windowsHide: true });
        if (asked.status !== 0) throw asked.error ?? new Error("magick failed");
        caps["vector-animation"] = { available: true, detail: "SVG rigs via ImageMagick + FFmpeg" };
      } catch {
        caps["vector-animation"] = { available: false, detail: "ImageMagick not found" };
      }

      // Local nonverbal synthesis has no external dependency.
      caps["nonverbal-audio"] = { available: true, detail: "Deterministic local PCM buzz synthesis" };
      // Sound effects, ambiences, applause and a music bed, synthesized here (avg-jur).
      caps["sound-effects"] = { available: true, detail: `pva_synthesize_sound, local and $0: ${SOUND_KINDS.join(", ")}` };
      // Music written as Strudel code, rendered offline in a headless Chrome (ADR-0053).
      const music = musicReadiness();
      caps["procedural-music"] = { available: music.available, detail: `pva_music_check / pva_music_render, local and $0: ${music.detail}` };
      // Archive and stock media with verifiable licences (avg-fe8.2): public APIs, no key, $0.
      caps["archive-media"] = { available: true, detail: "pva_search_media / pva_fetch_media: AIC, Met, Cleveland, Wikimedia Commons, NASA, Internet Archive, Openverse; licence and evidence kept" };

      const allAvailable = Object.values(caps).every(c => c.available);

      return {
        content: [{ type: "text" as const, text: JSON.stringify(caps, null, 2) }],
        details: { capabilities: caps, allAvailable },
      };
    },
  });
}

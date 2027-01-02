// ---------------------------------------------------------------------------
// Speech through a ComfyUI server's Qwen3-TTS nodes
// ---------------------------------------------------------------------------
// `pva_synthesize_speech` speaks through the local Qwen worker unless the
// caller names another provider: the provider is never switched for them.
// This module is the branch for provider "comfyui-qwen": a ComfyUI server
// the operator runs (their own GPU, so $0 and no spend ledger), with the
// ComfyUI-Qwen-TTS nodes. Five ways to speak, one per @av/comfyui-speech
// workflow:
//
//   voice: "<speaker>"                 a CustomVoice preset speaker
//   voice: "saved:<name>"              a voice saved on the server
//   voiceDesign: "<description>"       a voice made from a description; with
//                                      saveVoiceAs, saved on the server too
//   referenceAudioPath                 the voice of a recording of this workspace
//   referenceAudioPath + cleanReference  the same, after the server has cut the
//                                      recording and separated its voice from
//                                      music and noise
//
// The server is configuration, never code: AVG_COMFYUI_URL; else the
// machines file's comfyui machines (ADR-0056), reached by their `url` or
// through a tunnel @av/machines opens on demand, with the machine's GPU lock
// held around each call; else `url` in the library's .render/comfyui.json
// (AVG_COMFYUI_CONFIG names another file), which also holds the nodes'
// settings.
//
// ComfyUI saves FLAC; the take is a WAV, so FFmpeg converts it here. Qwen
// times no words: the take is aligned afterwards like any other.
// ---------------------------------------------------------------------------

import { ffmpegOf } from "@av/media-input/programs";
import { shownAddress } from "@av/start-environment";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  cleanAndClone,
  cleanVoice,
  ComfyUiError,
  createComfyUiClient,
  DEFAULT_REFERENCE_SECONDS,
  nodeSettingsOf,
  probeSpeech,
  QWEN_NODE_SPEAKERS,
  speakWithClonedVoice,
  speakWithDesignedVoice,
  speakWithSavedVoice,
  speakWithSpeaker,
  type ComfyUiSpeechConfig,
  type SpeechOptions,
  type SpeechProbe,
  type SpeechResult,
} from "@av/comfyui-speech";
import { DEFAULT_COMFYUI_HOST, DEFAULT_COMFYUI_PORT, findMachine, machinesWith, reachService, withLock, type Machine } from "@av/machines";
import { COMFYUI_CONFIG_RELATIVE, COMFYUI_URL_ENV, comfyUiConfig } from "./comfyui-library.js";
import { gpuLockOf, machineDeps, MACHINES_RELATIVE, studioMachines } from "./machines.js";
import { putNarration } from "./narration-put.js";
import { jsonText, putInUnit } from "./unit-writes.js";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { needHeld, needHeldSync } from "@studio/contracts/src/held-files.mjs";

export { COMFYUI_CONFIG_ENV, COMFYUI_CONFIG_RELATIVE, COMFYUI_URL_ENV, comfyUiConfig } from "./comfyui-library.js";
export const COMFYUI_PROVIDER = "comfyui-qwen";
const SAVED_PREFIX = "saved:";

export const COMFYUI_NOT_CONFIGURED = `${COMFYUI_URL_ENV} is not set, the library's ${MACHINES_RELATIVE.replace(/\\/g, "/")} gives no machine the comfyui role, and its ${COMFYUI_CONFIG_RELATIVE.replace(/\\/g, "/")} names no url`;

/** Where the server was found: the variable, a machine of the machines file, or comfyui.json. */
export interface ComfyUiEndpoint {
  config: ComfyUiSpeechConfig;
  url: string;
  via: "env" | "machine" | "file";
  machine?: Machine;
  tunnel?: boolean;
  /** The machines passed over first, and why. */
  skipped?: { name: string; reason: string }[];
}

/** Whether ComfyUI answers at this base URL. */
export async function comfyUiAnswers(url: string): Promise<boolean> {
  const res = await fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(3_000) });
  await res.body?.cancel();
  return res.ok;
}

/** Whether anything names a ComfyUI server here, without asking one. Throws on a file that names it badly. */
export function comfyUiEndpointSet(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[COMFYUI_URL_ENV]) || machinesWith(studioMachines(libraryRoot, env), "comfyui").length > 0 || Boolean(comfyUiConfig(libraryRoot, env).url);
}

/**
 * The server to speak through, in ADR-0056's order: AVG_COMFYUI_URL, else
 * the machines file's comfyui machines (the first that answers, a tunnel
 * opened when it listens only on its loopback), else comfyui.json's url.
 * Null when none names one. Machines that are declared but do not answer
 * are an error, not a reason to use comfyui.json.
 */
export async function comfyUiEndpoint(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<ComfyUiEndpoint | null> {
  const config = comfyUiConfig(libraryRoot, env);
  if (env[COMFYUI_URL_ENV]) return { config, url: env[COMFYUI_URL_ENV]!, via: "env" };
  const machines = studioMachines(libraryRoot, env);
  if (machinesWith(machines, "comfyui").length > 0) {
    const { pool, spawn } = machineDeps();
    const reached = await reachService(machines, "comfyui", { healthy: comfyUiAnswers, pool, ...(spawn ? { spawn } : {}) });
    return { config: { ...config, url: reached.url }, url: reached.url, via: "machine", machine: reached.machine, tunnel: reached.via === "tunnel", skipped: reached.skipped };
  }
  return config.url ? { config, url: config.url, via: "file" } : null;
}

/**
 * The ComfyUI of one named fixed workstation of the machines file (a call's
 * `machine`, or the unit's default executor): its `url`, else a tunnel to its
 * host:port. A rented machine is not reached here: it does not exist until a
 * batch starts it (comfyui-rented.ts).
 */
export async function comfyUiEndpointOn(libraryRoot: string, name: string, env: NodeJS.ProcessEnv = process.env): Promise<ComfyUiEndpoint> {
  const config = comfyUiConfig(libraryRoot, env);
  const machines = studioMachines(libraryRoot, env);
  const machine = findMachine(machines, name);
  if (!machine) throw new Error(`there is no machine "${name}" in the library's machines file`);
  if (machine.provision) throw new Error(`${name} is rented: it is started for a batch, not reached as a server`);
  const settings = machine.roles.comfyui;
  if (!settings) throw new Error(`${name} has no comfyui role in the library's machines file`);
  if (settings.url) {
    const url = settings.url.replace(/\/+$/, "");
    if (!(await comfyUiAnswers(url).catch(() => false))) throw new Error(`ComfyUI on ${name} (${shownAddress(url)}) does not answer`);
    return { config: { ...config, url }, url, via: "machine", machine, tunnel: false };
  }
  const { pool, spawn } = machineDeps();
  const tunnel = await pool.get(
    { destination: machine.ssh, remoteHost: settings.host ?? DEFAULT_COMFYUI_HOST, remotePort: settings.port ?? DEFAULT_COMFYUI_PORT },
    { healthy: comfyUiAnswers, ...(spawn ? { spawn } : {}) },
  );
  return { config: { ...config, url: tunnel.url }, url: tunnel.url, via: "machine", machine, tunnel: true };
}

/** Where the server is, as a line of a report says it. */
export function describeEndpoint(endpoint: ComfyUiEndpoint): string {
  if (endpoint.via !== "machine") return shownAddress(endpoint.url);
  const settings = endpoint.machine!.roles.comfyui ?? {};
  return endpoint.tunnel
    ? `${endpoint.machine!.name} (through a tunnel to ${settings.host ?? "127.0.0.1"}:${settings.port ?? 8188}, here ${shownAddress(endpoint.url)})`
    : `${endpoint.machine!.name} (${shownAddress(endpoint.url)})`;
}

/**
 * Runs one call to the server, holding its machine's GPU lock when the
 * machines file names one. `lockWaitSeconds` is how long to wait for a job
 * that holds it: at least as long as such a job may run (DEFAULT_LOCK_WAIT_SECONDS
 * otherwise, enough for speech).
 */
export async function onServer<T>(endpoint: ComfyUiEndpoint, work: () => Promise<T>, signal?: AbortSignal, lockWaitSeconds?: number): Promise<T> {
  const lock = endpoint.machine ? gpuLockOf(endpoint.machine, "comfyui") : undefined;
  try {
    return await withLock(machineDeps().exec, endpoint.machine?.ssh ?? "", lock, work, {
      ...(signal ? { signal } : {}),
      ...(lockWaitSeconds !== undefined ? { waitSeconds: lockWaitSeconds } : {}),
    });
  } catch (e) {
    if (e instanceof ComfyUiError && e.code === "unreachable") {
      throw new Error(endpoint.via === "machine"
        ? `${e.message}: is ComfyUI running on ${endpoint.machine!.name}?`
        : `${e.message}: is the server running${endpoint.via === "env" ? ", and the tunnel to it open" : ""}?`);
    }
    throw e;
  }
}

/** What a receipt says about the machine that spoke, when the machines file chose it. */
export function serverOf(endpoint: ComfyUiEndpoint): Record<string, unknown> {
  if (endpoint.via !== "machine") return {};
  const lock = gpuLockOf(endpoint.machine!, "comfyui");
  return { server: { machine: endpoint.machine!.name, ssh: endpoint.machine!.ssh, via: endpoint.tunnel ? "tunnel" : "url", ...(lock ? { gpuLock: lock } : {}) } };
}

/** What the tool says about this provider, in its description. */
export function comfyUiSpeechTerms(): string {
  return `free, on the operator's own ComfyUI server (${COMFYUI_URL_ENV}); voice is a speaker (${QWEN_NODE_SPEAKERS.join(", ")}) or saved:<name> for a voice saved there; ` +
    "or referenceAudioPath clones the voice of a recording in this workspace (referenceText: exactly what it says — much closer with it), " +
    `and cleanReference first cuts it (referenceStart, referenceDuration, default the first ${DEFAULT_REFERENCE_SECONDS} s) and separates the voice from music and noise; ` +
    "or voiceDesign makes a voice from a description (VoiceDesign), and with saveVoiceAs saves it on the server to say every later line as saved:<name>; " +
    "cloned and saved voices, and a design saved under a name, require voiceConsentPath, an operator-created consent record bound to the reference hash or saved name";
}

/** Whether the server answers and what it can do, for pva_capability_status. */
export async function comfyUiSpeechStatus(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<{ available: boolean; detail: string }> {
  let endpoint: ComfyUiEndpoint | null;
  try {
    endpoint = await comfyUiEndpoint(libraryRoot, env);
  } catch (e) {
    return { available: false, detail: e instanceof Error ? e.message : String(e) };
  }
  if (!endpoint) return { available: false, detail: COMFYUI_NOT_CONFIGURED };
  let probe: SpeechProbe;
  try {
    probe = await probeSpeech(createComfyUiClient({ baseUrl: endpoint.url, requestTimeoutMs: 5_000 }));
  } catch (e) {
    return {
      available: false,
      detail: `${e instanceof Error ? e.message : String(e)}` +
        (endpoint.via === "machine" ? "" : `; a server that listens on another machine's loopback is reached by giving that machine the comfyui role in ${MACHINES_RELATIVE.replace(/\\/g, "/")}`),
    };
  }
  const ready = Object.entries(probe.workflows).filter(([, w]) => w.available).map(([name]) => name);
  const missing = [...new Set(Object.values(probe.workflows).flatMap((w) => w.missingNodes))];
  const skipped = endpoint.skipped?.length ? `; passed over ${endpoint.skipped.map((k) => `${k.name} (${k.reason})`).join(", ")}` : "";
  const lock = endpoint.machine ? gpuLockOf(endpoint.machine, "comfyui") : undefined;
  const what = `ComfyUI ${probe.version ?? "?"} ${endpoint.via === "machine" ? "on" : "at"} ${describeEndpoint(endpoint)}${lock ? `, GPU lock ${lock}` : ""}${skipped}${probe.devices.length > 0 ? ` (${probe.devices.join(", ")})` : ""}`;
  if (!probe.workflows.speaker.available && !probe.workflows.clone.available) {
    return { available: false, detail: `${what} answers but lacks the Qwen3-TTS nodes (${missing.join(", ")})` };
  }
  return {
    available: true,
    detail: `${what}: pva_synthesize_speech with provider "${COMFYUI_PROVIDER}", $0; workflows ${ready.join(", ")}` +
      (missing.length > 0 ? `; missing nodes ${missing.join(", ")}` : "") +
      `; saved voices ${probe.savedVoices.length > 0 ? probe.savedVoices.map((v) => `${SAVED_PREFIX}${v}`).join(", ") : "none"}`,
  };
}

/** The voices the server offers, for pva_voices; null when no server is configured. */
export async function comfyUiVoices(libraryRoot: string): Promise<{ speakers: string[]; savedVoices: string[] } | null> {
  const endpoint = await comfyUiEndpoint(libraryRoot);
  if (!endpoint) return null;
  const probe = await probeSpeech(createComfyUiClient({ baseUrl: endpoint.url, requestTimeoutMs: 5_000 }));
  return { speakers: probe.speakers, savedVoices: probe.savedVoices };
}

/** FLAC to 16-bit PCM WAV, at the rate and channels it has. */
async function flacToWav(flac: Buffer, canonical = false, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const work = mkdtempSync(join(tmpdir(), "pva-comfyui-speech-"));
  try {
    const input = join(work, "speech.flac");
    const output = join(work, "speech.wav");
    writeFileSync(input, flac);
    const { status, stderr } = await new Promise<{ status: number | null; stderr: string }>((resolve) => {
      const child = spawn(ffmpegOf(), ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-map_metadata", "-1", ...(canonical ? ["-ar", "24000", "-ac", "1"] : []), "-c:a", "pcm_s16le", output], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
      let err = "";
      child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf-8"); });
      child.on("error", (e) => resolve({ status: null, stderr: e.message }));
      child.on("close", (code) => resolve({ status: code, stderr: err }));
    });
    if (status !== 0) throw new Error(`FFmpeg could not turn the server's FLAC into a WAV: ${stderr.trim().slice(-500) || "ffmpeg not found"}`);
    return needHeldSync("media", output, "the WAV that FFmpeg made");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Read RIFF chunks rather than searching for a word inside metadata or samples. */
function wavSeconds(wav: Buffer, requireSpeech = false): number {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("FFmpeg returned no PCM WAV");
  let byteRate = 0;
  let samples: Buffer | undefined;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("ascii", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const end = at + 8 + size;
    if (end > wav.length) throw new Error("FFmpeg returned a truncated WAV");
    if (id === "fmt " && size >= 16) {
      if (wav.readUInt16LE(at + 8) !== 1 || wav.readUInt16LE(at + 22) !== 16) throw new Error("Expected PCM16 WAV");
      if (requireSpeech && (wav.readUInt16LE(at + 10) !== 1 || wav.readUInt32LE(at + 12) !== 24000)) throw new Error("Expected mono 24 kHz speech");
      byteRate = wav.readUInt32LE(at + 16);
    }
    if (id === "data") samples = wav.subarray(at + 8, end);
    at = end + (size % 2);
  }
  if (!byteRate || !samples?.length) throw new Error("FFmpeg returned an empty WAV");
  if (requireSpeech && !samples.some((byte) => byte !== 0)) throw new Error("ComfyUI returned silent speech");
  return samples.length / byteRate;
}

export interface ComfyUiSpeechRequest {
  /** The workspace the WAV is written in. */
  dir: string;
  libraryRoot: string;
  sceneId: string;
  text: string;
  /** A speaker, or saved:<name>; absent when a reference is cloned or a voice designed. */
  voice?: string;
  /** A voice made from this description (VoiceDesign). */
  voiceDesign?: string;
  /** The recording to clone, already checked to be inside the workspace. */
  reference?: { absolutePath: string; relativePath: string };
  referenceText?: string;
  /** Operator-maintained consent record, guarded to this workspace. */
  consent?: { absolutePath: string; relativePath: string };
  cleanReference?: boolean;
  referenceStart?: number;
  referenceDuration?: number;
  saveVoiceAs?: string;
  language?: string;
  seed?: number;
  temperature?: number;
  repetitionPenalty?: number;
  instruct?: string;
  /** A fixed workstation of the machines file with the comfyui role: its server, rather than the first that answers. */
  machine?: string;
  signal?: AbortSignal;
  /** Which model was chosen for it, for its record. */
  binding?: ModelBinding;
}

export interface ComfyUiSpeechResult {
  /** What became of the takes that were the lines before, in words; empty when none was. */
  takes: string;
  audioPath: string;
  receiptPath: string;
  cleanedReferencePath?: string;
  durationSeconds: number;
  elapsedSeconds: number;
  method: string;
  receipt: Record<string, unknown>;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/**
 * A clone cannot bypass consent merely by choosing a different provider. A
 * designed voice is nobody's and needs none, until it is saved under a name:
 * then it is bound to that name, as a saved voice is.
 */
function cloneConsent(r: ComfyUiSpeechRequest, referenceBytes?: Buffer): Record<string, unknown> | undefined {
  const savedDesign = r.voiceDesign !== undefined && r.saveVoiceAs !== undefined ? `${SAVED_PREFIX}${r.saveVoiceAs}` : undefined;
  const cloning = Boolean(r.reference || r.voice?.startsWith(SAVED_PREFIX) || savedDesign);
  if (!cloning) {
    if (r.consent) throw new Error("voiceConsentPath is only for a cloned or saved voice");
    return undefined;
  }
  if (!r.consent) {
    throw new Error(savedDesign
      ? `saving a designed voice needs voiceConsentPath: an operator-created consent record with saved_voice "${savedDesign}"`
      : "cloning needs voiceConsentPath: an operator-created consent record bound to this reference or saved voice");
  }
  return checkVoiceConsent(r.consent, referenceBytes ? { referenceBytes } : { savedVoice: (savedDesign ?? r.voice)! });
}

/**
 * An operator-created consent record, read and checked against what it
 * consents to: the reference recording's bytes, or a saved voice's name.
 * Every Qwen clone checks it, wherever it runs (here, a fixed workstation's
 * ComfyUI, a rented GPU). Returns what a receipt records of it.
 */
export function checkVoiceConsent(file: { absolutePath: string; relativePath: string }, bound: { referenceBytes: Buffer } | { savedVoice: string }): Record<string, unknown> {
  const referenceBytes = "referenceBytes" in bound ? bound.referenceBytes : undefined;
  const bytes = needHeldSync("settings", file.absolutePath, file.relativePath);
  if (bytes.length > 16_384) throw new Error("voice consent record exceeds 16 KiB");
  const value: unknown = JSON.parse(bytes.toString("utf-8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("voice consent must be a JSON object");
  const c = value as Record<string, unknown>;
  if (c.confirmed !== true || typeof c.source !== "string" || !["self_recorded", "licensed", "synthetic"].includes(c.source) ||
      typeof c.statement !== "string" || c.statement.length < 10 || c.statement.length > 1000 ||
      typeof c.license_or_terms !== "string" || c.license_or_terms.length < 2 || c.license_or_terms.length > 500 ||
      typeof c.recorded_at !== "string" || !Number.isFinite(Date.parse(c.recorded_at))) {
    throw new Error("voice consent needs confirmed:true, source, statement (10–1000 chars), license_or_terms (2–500 chars), and recorded_at");
  }
  if (referenceBytes ? c.reference_audio_sha256 !== sha256(referenceBytes) : c.saved_voice !== (bound as { savedVoice: string }).savedVoice) {
    throw new Error("voice consent does not match this reference_audio_sha256 or saved_voice");
  }
  return { path: file.relativePath.replace(/\\/g, "/"), sha256: sha256(bytes), source: c.source, recordedAt: c.recorded_at,
    ...(referenceBytes ? { referenceAudioSha256: c.reference_audio_sha256 } : { savedVoice: c.saved_voice }) };
}

export async function synthesizeWithComfyUi(r: ComfyUiSpeechRequest): Promise<ComfyUiSpeechResult> {
  // Everything that can be refused is refused before the server is asked.
  const cleaning = (["referenceStart", "referenceDuration", "saveVoiceAs"] as const).filter((k) => r[k] !== undefined);
  if (r.voiceDesign !== undefined) {
    const other = [...(["voice", "reference", "referenceText", "cleanReference", "referenceStart", "referenceDuration", "instruct"] as const).filter((k) => r[k] !== undefined)]
      .map((k) => (k === "reference" ? "referenceAudioPath" : k));
    if (other.length > 0) throw new Error(`voiceDesign is the voice: it takes no ${other.join(", ")} (the description is its instruction); saveVoiceAs keeps it on the server`);
    if (r.voiceDesign.trim() === "") throw new Error("voiceDesign is empty: describe the voice — who speaks, their age, timbre, accent and manner");
  } else if (r.reference) {
    if (r.voice !== undefined) throw new Error("give voice or referenceAudioPath, not both: a reference is the voice");
    if (r.instruct) throw new Error("a cloned voice takes no instruct: its manner is the reference's");
    if (!r.cleanReference && cleaning.length > 0) throw new Error(`${cleaning.join(", ")} ${cleaning.length > 1 ? "belong" : "belongs"} to cleanReference: true (cut, separate the voice, then clone)`);
  } else {
    const referenceOnly = [...(["referenceText", "cleanReference"] as const).filter((k) => r[k] !== undefined), ...cleaning];
    if (referenceOnly.length > 0) throw new Error(`${referenceOnly.join(", ")} ${referenceOnly.length > 1 ? "need" : "needs"} referenceAudioPath: the recording to clone`);
    if (!r.voice) throw new Error(`provider "${COMFYUI_PROVIDER}" needs voice (${QWEN_NODE_SPEAKERS.join(", ")}, or ${SAVED_PREFIX}<name>), referenceAudioPath or voiceDesign`);
    if (r.voice.startsWith("clone:")) throw new Error(`${r.voice} is enrolled in the local voice worker, not on the ComfyUI server: there, use ${SAVED_PREFIX}<name> or referenceAudioPath`);
  }
  const saved = r.voice?.startsWith(SAVED_PREFIX) ? r.voice.slice(SAVED_PREFIX.length) : undefined;
  if (saved !== undefined && r.instruct) throw new Error("a saved voice takes no instruct: its manner is the reference's");

  const referenceBytes = r.reference ? await needHeld("media", r.reference.absolutePath, r.reference.relativePath) : undefined;
  const consent = cloneConsent(r, referenceBytes);
  r.signal?.throwIfAborted();
  const endpoint = r.machine ? await comfyUiEndpointOn(r.libraryRoot, r.machine) : await comfyUiEndpoint(r.libraryRoot);
  if (!endpoint) throw new Error(COMFYUI_NOT_CONFIGURED);
  const config = endpoint.config;
  const client = createComfyUiClient({ baseUrl: endpoint.url });
  const settings = nodeSettingsOf(config);
  const options: SpeechOptions = {
    client,
    text: r.text,
    settings,
    ...(r.language ? { language: r.language } : {}),
    ...(r.seed !== undefined ? { seed: r.seed } : {}),
    ...(r.temperature !== undefined ? { temperature: r.temperature } : {}),
    ...(r.repetitionPenalty !== undefined ? { repetitionPenalty: r.repetitionPenalty } : {}),
    ...(config.outputPrefix ? { outputPrefix: config.outputPrefix } : {}),
    ...(config.timeoutSeconds ? { timeoutMs: config.timeoutSeconds * 1000 } : {}),
    ...(r.signal ? { signal: r.signal } : {}),
  };

  let speech!: SpeechResult;
  let method!: string;
  await onServer(endpoint, async () => {
    if (r.reference) {
      const reference = {
        // Only the extension leaves this machine: the package names the upload by its content's hash.
        reference: { bytes: referenceBytes!, filename: basename(r.reference.absolutePath) },
        ...(r.referenceText ? { referenceText: r.referenceText } : {}),
        ...(config.inputSubfolder ? { inputSubfolder: config.inputSubfolder } : {}),
      };
      if (r.cleanReference) {
        method = "clean-and-clone";
        speech = await cleanAndClone({
          ...options,
          ...reference,
          ...(r.referenceStart !== undefined ? { referenceStart: r.referenceStart } : {}),
          ...(r.referenceDuration !== undefined ? { referenceDuration: r.referenceDuration } : {}),
          ...(r.saveVoiceAs ? { saveVoiceAs: r.saveVoiceAs } : {}),
        });
      } else {
        method = "voice-clone";
        speech = await speakWithClonedVoice({ ...options, ...reference });
      }
    } else if (r.voiceDesign !== undefined) {
      method = "voice-design";
      speech = await speakWithDesignedVoice({ ...options, voiceDescription: r.voiceDesign, ...(r.saveVoiceAs ? { saveVoiceAs: r.saveVoiceAs } : {}) });
    } else if (saved !== undefined) {
      method = "saved-voice";
      speech = await speakWithSavedVoice({ ...options, voice: saved });
    } else {
      method = "preset-speaker";
      speech = await speakWithSpeaker({ ...options, speaker: r.voice!, ...(r.instruct ? { instruct: r.instruct } : {}) });
    }
  }, r.signal);

  const wav = await flacToWav(speech.audio, true, r.signal);
  const durationSeconds = Math.round(wavSeconds(wav, true) * 1000) / 1000;
  r.signal?.throwIfAborted();
  const narrationDir = join(r.dir, "artifacts", "narration");
  const audioPath = join(narrationDir, `${r.sceneId}.wav`);
  const receiptPath = join(narrationDir, `${r.sceneId}.synthesis.json`);
  // The separated voice the model learned from, kept to be listened to: a bad separation explains a bad clone.
  const cleanedName = `${r.sceneId}.cleaned-reference.flac`;

  const sampling = {
    ...(r.temperature !== undefined ? { temperature: r.temperature } : {}),
    ...(r.repetitionPenalty !== undefined ? { repetitionPenalty: r.repetitionPenalty } : {}),
  };
  const receipt = {
    provider: COMFYUI_PROVIDER,
    method,
    ...(r.binding ? { binding: { ...r.binding, where: ["own-server"] } } : {}),
    workflow: speech.workflow,
    promptId: speech.promptId,
    workflowSha256: sha256(JSON.stringify(speech.prompt)),
    requestedRuntime: settings,
    ...serverOf(endpoint),
    runtimeVerified: false, // The server does not report exact checkpoint hashes or resolved runtime versions.
    ...(consent ? { consent } : {}),
    model: r.voiceDesign !== undefined ? "qwen3-tts-1.7B-voicedesign" : `qwen3-tts-${settings.model}`,
    precision: settings.precision,
    ...(r.voice !== undefined ? { requestedVoice: r.voice } : {}),
    ...(r.voiceDesign !== undefined ? {
      design: {
        description: r.voiceDesign.trim(),
        ...(r.saveVoiceAs ? { savedAs: `${SAVED_PREFIX}${r.saveVoiceAs}`, learnedBy: `qwen3-tts-${settings.model}` } : {}),
      },
    } : {}),
    ...(r.reference && referenceBytes ? {
      reference: {
        path: r.reference.relativePath.replace(/\\/g, "/"),
        audioSha256: sha256(referenceBytes),
        ...(r.referenceText ? { textSha256: sha256(r.referenceText) } : { timbreOnly: true }),
        ...(r.cleanReference ? {
          cleaned: true,
          startSeconds: r.referenceStart ?? 0,
          durationSeconds: r.referenceDuration ?? DEFAULT_REFERENCE_SECONDS,
          cleanedReference: `artifacts/narration/${cleanedName}`,
          ...(speech.cleanedReference ? { cleanedReferenceSha256: sha256(speech.cleanedReference.audio) } : {}),
        } : {}),
        ...(r.saveVoiceAs ? { savedAs: r.saveVoiceAs } : {}),
      },
    } : {}),
    language: r.language ?? "auto",
    seed: speech.seed,
    ...(r.instruct ? { instruct: r.instruct } : {}),
    ...(Object.keys(sampling).length > 0 ? { sampling } : {}),
    text: r.text,
    wav: `artifacts/narration/${r.sceneId}.wav`,
    wavSha256: sha256(wav),
    durationSeconds,
    sourceFormat: speech.format,
    sourceSha256: sha256(speech.audio),
    elapsedSeconds: Math.round(speech.elapsedSeconds * 100) / 100,
    estimatedCost: { amount: 0, currency: "USD" },
    createdAt: new Date().toISOString(),
  };
  const takes = await putNarration(r.libraryRoot, r.dir, [{
    audioPath,
    files: [
      { path: audioPath, content: wav },
      ...(speech.cleanedReference ? [{ path: join(narrationDir, cleanedName), content: speech.cleanedReference.audio }] : []),
      { path: receiptPath, content: jsonText(receipt) },
    ],
    record: receipt,
  }]);
  return {
    takes,
    audioPath,
    receiptPath,
    ...(speech.cleanedReference ? { cleanedReferencePath: join(narrationDir, cleanedName) } : {}),
    durationSeconds,
    elapsedSeconds: speech.elapsedSeconds,
    method,
    receipt,
  };
}

// ── Clean only: the voice of a recording, without its music and noise ───────

export interface ComfyUiCleanRequest {
  libraryRoot: string;
  /** The workspace the voice is kept in: its files are put there (ADR-0088). */
  dir: string;
  /** The recording, already checked to be inside the workspace. */
  input: { absolutePath: string; relativePath: string };
  /** Where the WAV goes, already checked; relative to the workspace. */
  output: { absolutePath: string; relativePath: string };
  start?: number;
  duration?: number;
  signal?: AbortSignal;
  /** Which model was chosen for it, for its record. */
  binding?: ModelBinding;
}

/** The name a workflow of the speech package has in the list of models. */
export const speechModelId = (workflow: string): string => `comfyui:speech/${workflow}`;

export async function cleanVoiceWithComfyUi(r: ComfyUiCleanRequest): Promise<{ recordPath: string; durationSeconds: number; elapsedSeconds: number; record: Record<string, unknown> }> {
  const endpoint = await comfyUiEndpoint(r.libraryRoot);
  if (!endpoint) throw new Error(COMFYUI_NOT_CONFIGURED);
  const config = endpoint.config;
  const inputBytes = await needHeld("media", r.input.absolutePath, r.input.relativePath);
  const cleaned = await onServer(endpoint, () => cleanVoice({
      client: createComfyUiClient({ baseUrl: endpoint.url }),
      // Only the extension leaves this machine: the package names the upload by its content's hash.
      input: { bytes: inputBytes, filename: basename(r.input.absolutePath) },
      ...(r.start !== undefined ? { start: r.start } : {}),
      ...(r.duration !== undefined ? { duration: r.duration } : {}),
      ...(config.outputPrefix ? { outputPrefix: config.outputPrefix } : {}),
      ...(config.inputSubfolder ? { inputSubfolder: config.inputSubfolder } : {}),
      ...(config.timeoutSeconds ? { timeoutMs: config.timeoutSeconds * 1000 } : {}),
      ...(r.signal ? { signal: r.signal } : {}),
    }), r.signal);
  const wav = await flacToWav(cleaned.audio, false, r.signal);
  r.signal?.throwIfAborted();
  const durationSeconds = Math.round(wavSeconds(wav) * 1000) / 1000;
  const recordPath = `${r.output.absolutePath}.clean.json`;
  const record = {
    provider: COMFYUI_PROVIDER,
    operation: "clean-voice",
    ...(r.binding ? { binding: { ...r.binding, where: ["own-server"] } } : {}),
    workflow: cleaned.workflow,
    promptId: cleaned.promptId,
    separation: "AudioSeparation (Hybrid Demucs), Vocals",
    ...serverOf(endpoint),
    input: { path: r.input.relativePath.replace(/\\/g, "/"), sha256: sha256(inputBytes) },
    ...(r.start !== undefined || r.duration !== undefined ? { cut: { startSeconds: r.start ?? 0, ...(r.duration !== undefined ? { durationSeconds: r.duration } : {}) } } : {}),
    output: { path: r.output.relativePath.replace(/\\/g, "/"), sha256: sha256(wav), durationSeconds },
    sourceFormat: cleaned.format,
    sourceSha256: sha256(cleaned.audio),
    elapsedSeconds: Math.round(cleaned.elapsedSeconds * 100) / 100,
    estimatedCost: { amount: 0, currency: "USD" },
    createdAt: new Date().toISOString(),
  };
  // Never over a file that came to that name while the server worked.
  await putInUnit(r.libraryRoot, r.dir, [{ path: r.output.absolutePath, content: wav, expected: null }, { path: recordPath, content: jsonText(record) }]);
  return { recordPath, durationSeconds, elapsedSeconds: cleaned.elapsedSeconds, record };
}

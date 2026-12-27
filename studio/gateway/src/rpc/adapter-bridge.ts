// ---------------------------------------------------------------------------
// Adapter bridge health
// ---------------------------------------------------------------------------
// Probes capability providers and reports consolidated health.
// Providers: fal.ai (media generation: whether its key is set, never asked
// here, #238), Qwen TTS (narration), FFmpeg (composition)
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hearPipes } from "../lib/pipes.js";
import type { ComponentHealth, ReadinessState } from "../health/index.js";
import { falHealthLine } from "../health/provider-keys.js";

export interface AdapterStatus {
  name: string;
  status: ReadinessState;
  detail: string;
}

/** Runs ffmpeg with these arguments and returns its stdout; throws when it cannot run. */
export type FfmpegRunner = (args: string[], signal?: AbortSignal) => Promise<string>;

const runFfmpeg: FfmpegRunner = async (args, signal) => {
  // ffmpeg directly, not through a shell pipeline: `head` and `grep` exist
  // on Windows only when Git's tools are on PATH, and without them a
  // working ffmpeg was reported as not found.
  // Beside the gateway's work, never holding it.
  const asked = promisify(execFile)("ffmpeg", ["-hide_banner", ...args], { encoding: "utf-8", timeout: 3000, windowsHide: true, ...(signal ? { signal } : {}) });
  hearPipes(asked.child);
  return (await asked).stdout;
};

/** Filters the composition needs: burnt-in captions and loudness normalisation. */
const REQUIRED_FILTERS = ["subtitles", "loudnorm"];

export class AdapterBridge {
  private ttsUrl: string;
  private ffmpeg: FfmpegRunner;

  private envFile: () => string | null;

  /** `envFile`: the .env the agent reads keys from, so the fal line says whether the agent has one (#238). */
  constructor(ttsUrl = "http://127.0.0.1:5197", ffmpeg: FfmpegRunner = runFfmpeg, envFile: () => string | null = () => null) {
    this.ttsUrl = ttsUrl;
    this.ffmpeg = ffmpeg;
    this.envFile = envFile;
  }

  /** Probe all providers and return consolidated health. */
  async check(signal?: AbortSignal): Promise<Pick<ComponentHealth, "status" | "detail">> {
    const providers = await Promise.all([
      this.checkFal(),
      this.checkTts(signal),
      this.checkFfmpeg(signal),
    ]);

    // The reason travels with the status: "fal: degraded (User is locked. Reason: TOP_UP.)".
    const details = providers.map((p) => `${p.name}: ${p.status}${p.detail ? ` (${p.detail})` : ""}`).join(", ");
    const hasDown = providers.some((p) => p.status === "down");
    const hasDegraded = providers.some((p) => p.status === "degraded");
    const allUnknown = providers.every((p) => p.status === "unknown");

    let status: ReadinessState;
    if (hasDown) status = "degraded"; // some providers work, some don't
    else if (hasDegraded) status = "degraded";
    else if (allUnknown) status = "unknown";
    else status = "ready";

    return {
      status,
      detail: `${providers.length} providers: ${details}`,
    };
  }

  /**
   * fal: whether its key is set, and no more. Asking fal whether it takes
   * the key sent the key to a third party at every call of a public route
   * (#238): POST /api/keys/fal/check asks it, behind the token, and keeps the
   * answer.
   */
  private async checkFal(): Promise<AdapterStatus> {
    return falHealthLine(process.env, this.envFile());
  }

  /** Check TTS worker health. */
  private async checkTts(signal?: AbortSignal): Promise<AdapterStatus> {
    try {
      const res = await fetch(`${this.ttsUrl}/health`, {
        signal: AbortSignal.any([AbortSignal.timeout(3000), ...(signal ? [signal] : [])]),
      });
      if (res.ok) {
        const data = await res.json() as Record<string, unknown>;
        const model = (data.model as string) || "none";
        return { name: "tts", status: "ready", detail: `model=${model}` };
      }
      return { name: "tts", status: "down", detail: `HTTP ${res.status}` };
    } catch {
      return { name: "tts", status: "unknown", detail: "not reachable" };
    }
  }

  /** Check FFmpeg availability. */
  private async checkFfmpeg(signal?: AbortSignal): Promise<AdapterStatus> {
    let ver: string, filters: string;
    try {
      ver = (await this.ffmpeg(["-version"], signal)).split(/\r?\n/)[0]!.trim();
      filters = await this.ffmpeg(["-filters"], signal);
    } catch {
      return { name: "ffmpeg", status: "down", detail: "ffmpeg not found" };
    }
    // A filter line is " T.. name  A->A  description": the name is the second column.
    const names = new Set(filters.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[1]));
    const missing = REQUIRED_FILTERS.filter((name) => !names.has(name));
    const version = `${ver.split(" ")[0]} ${ver.split(" ")[2]}`;
    // It runs, but cannot burn captions or level the sound: not ready to compose.
    if (missing.length > 0) return { name: "ffmpeg", status: "degraded", detail: `${version} without ${missing.join(", ")}` };
    return { name: "ffmpeg", status: "ready", detail: version };
  }
}

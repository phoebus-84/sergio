import { afterEach, describe, expect, it, vi } from "vitest";
import { AdapterBridge, type FfmpegRunner } from "../src/rpc/adapter-bridge.js";

const VERSION = "ffmpeg version 7.1 Copyright (c) 2000-2024 the FFmpeg developers";
const filterLines = (...names: string[]) =>
  ["Filters:", ...names.map((name) => ` T.. ${name}           A->A       ${name} filter`)].join("\r\n");

/** An ffmpeg that answers -version and -filters with these filters. */
const ffmpegWith = (...filters: string[]): FfmpegRunner => async (args) =>
  args[0] === "-version" ? VERSION : filterLines(...filters);

/** fal answers with this status and body; the TTS worker is never reachable. */
function falAnswers(status: number, body: unknown = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.startsWith("https://fal.run/")) throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify(body), { status });
  }));
}

const provider = (detail: string, name: string) => detail.split(", ").find((p) => p.includes(`${name}: `));

describe("AdapterBridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // What fal answers about its key is asked by POST /api/keys/fal/check, and
  // tested in provider-keys.test.ts: /health asks fal nothing (#238).
  it("says whether fal's key is set, and sends it nowhere", async () => {
    vi.stubEnv("FAL_KEY", "test-key");
    falAnswers(422);
    const health = await new AdapterBridge(undefined, ffmpegWith("subtitles", "loudnorm")).check();
    expect(provider(health.detail!, "fal")).toContain("fal: unknown (FAL_KEY set; not checked here: POST /api/keys/fal/check)");
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://fal.run/"))).toEqual([]);
  });

  it("says when no fal key is set", async () => {
    vi.stubEnv("FAL_KEY", "");
    vi.stubEnv("FAL_API_KEY", "");
    falAnswers(422);
    const health = await new AdapterBridge(undefined, ffmpegWith("subtitles", "loudnorm")).check();
    expect(provider(health.detail!, "fal")).toContain("fal: unknown (FAL_KEY not set)");
  });

  it("a fal account fal would refuse does not make the bridge degraded: /health cannot know it", async () => {
    vi.stubEnv("FAL_KEY", "test-key");
    falAnswers(403, { detail: "User is locked. Reason: TOP_UP." });
    const health = await new AdapterBridge(undefined, ffmpegWith("subtitles", "loudnorm")).check();
    expect(health.detail).not.toContain("TOP_UP");
  });

  it("ffmpeg with the filters the composition needs is ready", async () => {
    vi.stubEnv("FAL_KEY", "");
    falAnswers(422);
    const health = await new AdapterBridge(undefined, ffmpegWith("anull", "subtitles", "loudnorm")).check();
    expect(provider(health.detail!, "ffmpeg")).toBe("ffmpeg: ready (ffmpeg 7.1)");
  });

  it("ffmpeg without subtitles or loudnorm is degraded, naming what is missing", async () => {
    vi.stubEnv("FAL_KEY", "");
    falAnswers(422);
    const health = await new AdapterBridge(undefined, ffmpegWith("anull", "loudnorm")).check();
    expect(provider(health.detail!, "ffmpeg")).toBe("ffmpeg: degraded (ffmpeg 7.1 without subtitles)");
    expect(health.status).toBe("degraded");
  });

  it("an ffmpeg that cannot run is down", async () => {
    vi.stubEnv("FAL_KEY", "");
    falAnswers(422);
    const missing: FfmpegRunner = async () => { throw new Error("spawn ffmpeg ENOENT"); };
    const health = await new AdapterBridge(undefined, missing).check();
    expect(provider(health.detail!, "ffmpeg")).toBe("ffmpeg: down (ffmpeg not found)");
  });
});

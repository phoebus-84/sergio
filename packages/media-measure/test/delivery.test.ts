// The delivery audit on real files: each of its checks is held by a test
// here, which fails when that check is taken out. @av/remotion-composer keeps
// its own copy of the audit (ADR-0072), and its tests hold that copy, not this.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditDelivery, type DeliveryExpectation } from "../src/index.js";
import { ffmpeg, workDir } from "./make.js";

let work: ReturnType<typeof workDir>;
const at = (name: string) => join(work.dir, name);
beforeAll(() => { work = workDir("delivery"); });
afterAll(() => work.remove());

function make(name: string, { size = "320x180", rate = 30, seconds = 2, sound = true, volume = "0.3" } = {}): string {
  ffmpeg(["-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}`, ...(sound ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"] : []), "-t", String(seconds),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(sound ? ["-c:a", "aac", "-af", `volume=${volume}`] : []), "-shortest", at(name)]);
  return at(name);
}

/** The good file made again with other settings: only what `args` change differs. */
function reencode(from: string, name: string, args: string[]): string {
  ffmpeg(["-i", from, ...args, at(name)]);
  return at(name);
}

/**
 * A copy of `from` with a quarter of its bytes zeroed from `from` (a fraction
 * of the file), or cut at two thirds. Its container still reads.
 */
function damaged(from: string, name: string, how: "zeroed" | "truncated", start = 1 / 3): string {
  const bytes = readFileSync(from);
  const at = Math.floor(bytes.length * start);
  if (how === "zeroed") bytes.fill(0, at, at + Math.floor(bytes.length / 4));
  writeFileSync(join(work.dir, name), how === "zeroed" ? bytes : bytes.subarray(0, Math.floor(bytes.length * 2 / 3)));
  return join(work.dir, name);
}

const EXPECT: DeliveryExpectation = { width: 320, height: 180, fps: 30, frames: 60, audio: {} };
const codes = (r: { findings: { code: string }[] }) => r.findings.map((f) => f.code);

describe("auditDelivery", () => {
  it("passes a file that is what was promised, and says what it counted", async () => {
    const r = await auditDelivery(make("good.mp4"), EXPECT);
    expect(r).toMatchObject({ passed: true, checks: ["decode", "streams", "duration"], findings: [], frames: 60, loudness: null });
  });

  it("names the wrong size and length", async () => {
    const r = await auditDelivery(make("wrong.mp4", { size: "640x360", seconds: 3 }), EXPECT);
    expect(codes(r)).toEqual(["wrong-video", "wrong-duration", "wrong-duration"]);
    expect(r.passed).toBe(false);
  });

  it("asks nothing of the sound when none is promised, and misses it when one is", async () => {
    const silent = make("silent.mp4", { sound: false });
    expect((await auditDelivery(silent, { ...EXPECT, audio: false })).passed).toBe(true);
    expect((await auditDelivery(make("good-2.mp4"), { ...EXPECT, audio: false })).passed).toBe(true);
    expect(codes(await auditDelivery(silent, EXPECT))).toEqual(["wrong-audio"]);
  });

  it("measures loudness and says which part of it is off", async () => {
    // a tone at half of full scale: about −9 LUFS, peaking near −6 dBTP
    const file = make("loud.mp4", { seconds: 4, volume: "4" });
    const expect4 = { ...EXPECT, frames: 120 };
    const measured = (await auditDelivery(file, { ...expect4, loudness: { integrated: -14, truePeak: -1 } })).loudness!;
    expect(measured.integrated).toBeLessThan(-6);
    expect(measured.integrated).toBeGreaterThan(-12);
    const level = Math.round(measured.integrated!);
    const peak = measured.truePeak!;
    expect((await auditDelivery(file, { ...expect4, loudness: { integrated: level, truePeak: peak + 1 } })).passed).toBe(true);
    const off = await auditDelivery(file, { ...expect4, loudness: { integrated: level - 6, truePeak: peak + 1 } });
    expect(off.findings).toMatchObject([{ code: "loudness-off", part: "integrated" }]);
    const over = await auditDelivery(file, { ...expect4, loudness: { integrated: level, truePeak: peak - 2 } });
    expect(over.findings).toMatchObject([{ code: "loudness-off", part: "true-peak" }]);
    const quiet = await auditDelivery(make("quiet.mp4", { seconds: 4, volume: "0" }), { ...expect4, loudness: { integrated: -14, truePeak: -1 } });
    expect(quiet.findings).toMatchObject([{ code: "loudness-off", part: "silent" }]);
  });

  it("stops at a file that does not decode", async () => {
    const r = await auditDelivery(at("absent.mp4"), EXPECT);
    expect(codes(r)).toEqual(["decode-errors"]);
    expect(r.checks).toEqual(["decode"]);
  });

  describe("holds each field it promises", () => {
    let good: string;
    beforeAll(() => { good = make("source.mp4"); });

    it("the video codec", async () => {
      const r = await auditDelivery(reencode(good, "mpeg4.mp4", ["-c:v", "mpeg4", "-c:a", "copy"]), EXPECT);
      expect(codes(r)).toEqual(["wrong-video"]);
      expect(r.findings[0]!.measured).toMatchObject({ codec: "mpeg4", pixelFormat: "yuv420p" });
    });

    it("the pixel format", async () => {
      const r = await auditDelivery(reencode(good, "yuv444p.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv444p", "-c:a", "copy"]), EXPECT);
      expect(codes(r)).toEqual(["wrong-video"]);
      expect(r.findings[0]!.measured).toMatchObject({ codec: "h264", pixelFormat: "yuv444p" });
    });

    it("the frame rate", async () => {
      // 25 fps for the same two seconds: the 50 frames are asked for, so only the rate is wrong.
      const r = await auditDelivery(reencode(good, "25fps.mp4", ["-vf", "fps=25", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an"]), { ...EXPECT, frames: 50, audio: false });
      expect(codes(r)).toEqual(["wrong-video"]);
      expect(r.findings[0]!.measured).toMatchObject({ codec: "h264", pixelFormat: "yuv420p", fps: 25 });
    });

    it("the audio sample rate", async () => {
      const r = await auditDelivery(reencode(good, "44k.mp4", ["-c:v", "copy", "-c:a", "aac", "-ar", "44100"]), EXPECT);
      expect(codes(r)).toEqual(["wrong-audio"]);
      expect(r.findings[0]!.measured).toEqual({ codec: "aac", sampleRate: 44100 });
    });

    it("the audio codec", async () => {
      const r = await auditDelivery(reencode(good, "mp3.mp4", ["-c:v", "copy", "-c:a", "libmp3lame", "-ar", "48000"]), EXPECT);
      expect(codes(r)).toEqual(["wrong-audio"]);
      expect(r.findings[0]!.measured).toEqual({ codec: "mp3", sampleRate: 48000 });
    });
  });

  it("stops at a zeroed file by the errors FFmpeg prints, though it exits 0", async () => {
    const r = await auditDelivery(damaged(make("whole-zeroed.mp4"), "zeroed.mp4", "zeroed"), EXPECT);
    expect(codes(r)).toEqual(["decode-errors"]);
    expect(r.checks).toEqual(["decode"]);
  });

  it("stops at a truncated file", async () => {
    const r = await auditDelivery(damaged(make("whole-truncated.mp4"), "truncated.mp4", "truncated"), EXPECT);
    expect(codes(r)).toEqual(["decode-errors"]);
    expect(r.checks).toEqual(["decode"]);
  });

  it("decodes in several stretches at once, and still finds the damage and passes the good", async () => {
    expect((await auditDelivery(make("parts.mp4"), EXPECT, { decoders: 3 })).passed).toBe(true);
    // A picture alone, zeroed past its first stretch: only the decoders of the later stretches see the damage.
    const silent = { ...EXPECT, audio: false as const };
    const r = await auditDelivery(damaged(make("parts-whole.mp4", { sound: false }), "parts-zeroed.mp4", "zeroed", 0.6), silent, { decoders: 3 });
    expect(codes(r)).toEqual(["decode-errors"]);
  });
});

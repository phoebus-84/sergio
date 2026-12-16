// The delivery audit on real files. @av/remotion-composer's own audit is this
// one with a loop check after it, and its tests cover each fault again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
});

// Defects on real files: what each measure finds, where, and what it leaves alone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { countDefects, defectFindings, measureDefects, timecode, type Defects } from "../src/index.js";
import { mux, picture, sound, workDir } from "./make.js";

let work: ReturnType<typeof workDir>;
const at = (name: string) => join(work.dir, name);
beforeAll(() => { work = workDir("defects"); });
afterAll(() => work.remove());

const TONE = "sine=frequency=440";

describe("measureDefects", () => {
  it("finds nothing in a moving picture under steady sound", async () => {
    const file = mux(at("clean.mp4"), picture(at("clean-v.mp4"), [["testsrc2", 4]]), sound(at("clean-a.wav"), [[TONE, 4]]));
    const d = await measureDefects(file);
    expect(d.measured).toMatchObject({ video: true, audio: true });
    expect(countDefects(d)).toEqual({ black: 0, frozen: 0, silence: 0, clipping: 0 });
  });

  it("times a run of black, and leaves out black the script asked for", async () => {
    const file = picture(at("black.mp4"), [["testsrc2", 2], ["color=c=black", 1], ["testsrc2", 2]]);
    const d = await measureDefects(file);
    expect(d.black).toHaveLength(1);
    expect(d.black[0]!.start).toBeCloseTo(2, 1);
    expect(d.black[0]!.end).toBeCloseTo(3, 1);
    expect(d.measured.audio).toBe(false);
    expect((await measureDefects(file, { allowBlack: [{ start: 1.9, end: 3.1 }] })).black).toEqual([]);
  });

  it("does not call black what is shorter than the threshold", async () => {
    const file = picture(at("flash.mp4"), [["testsrc2", 2], ["color=c=black", 0.3], ["testsrc2", 2]]);
    expect((await measureDefects(file)).black).toEqual([]);
    expect((await measureDefects(file, { thresholds: { blackSeconds: 0.2 } })).black).toHaveLength(1);
  });

  it("calls a still picture frozen only while the sound goes on", async () => {
    const still = picture(at("still-v.mp4"), [["testsrc2", 1], ["smptebars", 5]]);
    // sound for the first three seconds of the still, then nothing
    const spoken = mux(at("still-spoken.mp4"), still, sound(at("spoken.wav"), [[TONE, 4], [null, 2]]));
    const d = await measureDefects(spoken);
    expect(d.frozen).toHaveLength(1);
    expect(d.frozen[0]!.start).toBeCloseTo(1, 0);
    expect(d.frozen[0]!.end).toBeCloseTo(4, 0);

    // the same picture with no sound at all freezes under no speech
    expect((await measureDefects(still)).frozen).toEqual([]);
    const always = await measureDefects(still, { speech: "always" });
    expect(always.frozen).toHaveLength(1);
    expect(always.frozen[0]!.duration).toBeGreaterThan(4);

    // speech given by the caller: only one second of it under the still
    expect((await measureDefects(spoken, { speech: [{ start: 0, end: 2 }] })).frozen).toEqual([]);
  });

  it("finds a hole in the sound, not its lead-in or its tail", async () => {
    const file = sound(at("hole.wav"), [[null, 2], [TONE, 2], [null, 2], [TONE, 2], [null, 2]]);
    const d = await measureDefects(file);
    expect(d.measured).toMatchObject({ video: false, audio: true });
    expect(d.silence).toHaveLength(1);
    expect(d.silence[0]!.start).toBeCloseTo(4, 1);
    expect(d.silence[0]!.end).toBeCloseTo(6, 1);
    // a pause shorter than the threshold is speech breathing
    const breath = sound(at("breath.wav"), [[TONE, 2], [null, 1], [TONE, 2]]);
    expect((await measureDefects(breath)).silence).toEqual([]);
  });

  it("counts samples at full scale and says where they are", async () => {
    // half a second of a tone driven far past full scale, between two clean seconds
    const file = sound(at("clipped.wav"), [[TONE, 1], [TONE, 0.5, 40], [TONE, 1]]);
    const d = await measureDefects(file);
    expect(d.clipping.samples).toBeGreaterThan(1000);
    expect(d.clipping.runs[0]!.start).toBeCloseTo(1, 1);
    expect(d.clipping.runs[d.clipping.runs.length - 1]!.end).toBeCloseTo(1.5, 1);
    expect(d.clipping.truncated).toBe(false);
    const short = await measureDefects(file, { clippingRuns: 1 });
    expect(short.clipping.samples).toBe(d.clipping.samples);
  });

  it("refuses a file it cannot read", async () => {
    await expect(measureDefects(at("missing.mp4"))).rejects.toMatchObject({ code: "unreadable" });
  });
});

describe("defectFindings", () => {
  const found = (over: Partial<Defects>): Defects => ({
    measured: { duration: 90, video: true, audio: true },
    thresholds: {} as Defects["thresholds"],
    black: [], frozen: [], silence: [],
    clipping: { samples: 0, runs: [], truncated: false },
    ...over,
  });

  it("says nothing of a file with no defects", () => {
    expect(defectFindings(found({}))).toEqual([]);
  });

  it("says what each defect is and when, in the order they happen", () => {
    const findings = defectFindings(found({
      frozen: [{ start: 70, end: 74.5, duration: 4.5 }],
      black: [{ start: 12.4, end: 13.6, duration: 1.2 }],
      silence: [{ start: 31, end: 33, duration: 2 }],
      clipping: { samples: 12, runs: [{ start: 5, end: 5.001, duration: 0.001, samples: 4 }, { start: 80, end: 80.002, duration: 0.002, samples: 8 }], truncated: false },
    }));
    expect(findings.map((f) => [f.code, f.start, f.end])).toEqual([["clipping", 5, 80.002], ["black", 12.4, 13.6], ["silence", 31, 33], ["frozen", 70, 74.5]]);
    expect(findings.map((f) => f.message)).toEqual([
      "12 sample frames are at full scale, in 2 stretches from 0:05.0",
      "the picture is black for 1.2 s from 0:12.4",
      "the sound is silent for 2 s from 0:31.0",
      "the picture does not change for 4.5 s from 1:10.0 while the sound goes on",
    ]);
  });

  it("writes a time as minutes, seconds and tenths", () => {
    expect([0, 9.96, 59.99, 61.25, 3725.5].map(timecode)).toEqual(["0:00.0", "0:10.0", "1:00.0", "1:01.3", "62:05.5"]);
  });
});

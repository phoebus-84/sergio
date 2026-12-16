// Locality on real files: a version whose one stretch was replaced by a
// longer one changes nothing outside the window, and a change outside it is
// found where it is.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { measureLocality } from "../src/index.js";
import { AAC, H264, SIZE, FPS, ffmpeg, workDir } from "./make.js";

let work: ReturnType<typeof workDir>;
const at = (name: string) => join(work.dir, name);

/**
 * `before`: six seconds of a moving picture under a tone that glides.
 * `after`: its seconds 2–4 replaced by three seconds of something else, so
 * everything after second 5 is `before` from second 4, a second later.
 * `drifted`: `after` with a box drawn over second 6 and the sound of 6–6.5 replaced.
 */
beforeAll(() => {
  work = workDir("locality");
  // The source, without loss, so every version cuts the same frames and samples.
  ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=${SIZE}:r=${FPS}:d=6`, "-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*(300+40*t)*t)':s=48000:d=6",
    "-c:v", "ffv1", "-c:a", "pcm_s16le", at("source.mkv")]);
  ffmpeg(["-i", at("source.mkv"), ...H264, ...AAC, at("before.mp4")]);
  const replaced = [
    `[0:v]trim=0:2,setpts=PTS-STARTPTS[v0];[1:v]trim=0:3,setpts=PTS-STARTPTS[v1];[0:v]trim=4:6,setpts=PTS-STARTPTS[v2];[v0][v1][v2]concat=n=3:v=1:a=0[v]`,
    `[0:a]atrim=0:2,asetpts=PTS-STARTPTS[a0];[2:a]atrim=0:3,asetpts=PTS-STARTPTS[a1];[0:a]atrim=4:6,asetpts=PTS-STARTPTS[a2];[a0][a1][a2]concat=n=3:v=0:a=1[a]`,
  ];
  const others = ["-f", "lavfi", "-i", `smptebars=s=${SIZE}:r=${FPS}:d=3`, "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=3"];
  ffmpeg(["-i", at("source.mkv"), ...others, "-filter_complex", replaced.join(";"), "-map", "[v]", "-map", "[a]", ...H264, ...AAC, at("after.mp4")]);
  ffmpeg(["-i", at("source.mkv"), ...others, "-filter_complex",
    `${replaced[0]};[v]drawbox=x=40:y=40:w=160:h=90:color=white:t=fill:enable='between(t,6,6.5)'[vd];${replaced[1]};[a]volume=0:enable='between(t,6,6.5)'[ad]`,
    "-map", "[vd]", "-map", "[ad]", ...H264, ...AAC, at("drifted.mp4")]);
});
afterAll(() => work.remove());

const WINDOW = { before: { start: 2, end: 4 }, after: { start: 2, end: 5 } };

describe("measureLocality", () => {
  it("finds nothing changed outside the window when only the window changed", async () => {
    const l = await measureLocality(at("before.mp4"), at("after.mp4"), { window: WINDOW });
    expect(l.video!.compared).toBeGreaterThan(80);
    expect(l.video!.below).toBe(0);
    expect(l.video!.unmatched).toBe(0);
    expect(l.video!.passes).toBe(true);
    expect(l.video!.lowest!.value).toBeGreaterThan(0.98);
    expect(l.audio!.compared).toBeGreaterThan(25);
    expect(l.audio!.share).toBe(0);
    expect(l.audio!.passes).toBe(true);
  });

  it("says where the picture and the sound changed outside the window", async () => {
    const l = await measureLocality(at("before.mp4"), at("drifted.mp4"), { window: WINDOW });
    expect(l.video!.passes).toBe(false);
    expect(l.video!.below).toBeGreaterThanOrEqual(14);
    expect(l.video!.below).toBeLessThanOrEqual(17);
    expect(l.video!.changed).toHaveLength(1);
    expect(l.video!.changed[0]!.start).toBeCloseTo(6, 1);
    expect(l.video!.changed[0]!.end).toBeCloseTo(6.5, 1);
    expect(l.audio!.passes).toBe(false);
    expect(l.audio!.changed).toHaveLength(1);
    expect(l.audio!.changed[0]!.start).toBeCloseTo(6, 1);
    expect(l.audio!.changed[0]!.end).toBeCloseTo(6.5, 1);
  });

  it("without a window compares frame for frame, and counts what one version has more of", async () => {
    const same = await measureLocality(at("before.mp4"), at("before.mp4"));
    expect(same.video).toMatchObject({ below: 0, unmatched: 0, share: 0 });
    expect(same.audio).toMatchObject({ below: 0, unmatched: 0, share: 0 });
    const l = await measureLocality(at("before.mp4"), at("after.mp4"));
    // from second 2 nothing matches, and the last second of `after` has no counterpart
    expect(l.video!.share).toBeGreaterThan(0.6);
    expect(l.video!.unmatched).toBe(FPS);
    expect(l.video!.changed[0]!.start).toBeCloseTo(2, 1);
    expect(l.audio!.passes).toBe(false);
  });

  it("refuses versions of different sizes, and a window that makes no sense", async () => {
    ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=160x90:r=${FPS}:d=1`, ...H264, at("small.mp4")]);
    ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=${SIZE}:r=${FPS}:d=1`, ...H264, at("large.mp4")]);
    await expect(measureLocality(at("small.mp4"), at("large.mp4"))).rejects.toMatchObject({ code: "differs" });
    await expect(measureLocality(at("large.mp4"), at("large.mp4"), { window: { before: { start: 3, end: 1 }, after: { start: 0, end: 1 } } })).rejects.toMatchObject({ code: "bad-options" });
  });
});

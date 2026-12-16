// The consistency index on pictures made in the test: the same subject in
// another crop stays near 1, an unrelated picture near 0, whatever embedder
// is bound, and a video that leaves its references says when.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { calibrate, cosine, paletteStructureEmbedder, referenceConsistency, videoPictures, type Embedder } from "../src/index.js";
import { FPS, H264, ffmpeg, still, workDir } from "./make.js";

let work: ReturnType<typeof workDir>;
const at = (name: string) => join(work.dir, name);

// The subject: one frame of a fractal, seen through different crops.
const crop = (x: number, y: number) => `crop=iw*0.8:ih*0.8:iw*${x}:ih*${y}`;
/** A crop of the subject as its own picture. */
const view = (file: string, x: number, y: number): string => {
  ffmpeg(["-i", at("subject.png"), "-vf", crop(x, y), file]);
  return file;
};
let references: string[];
let unrelated: string[];
let sameSubject: string;
let strangers: string[];

beforeAll(() => {
  work = workDir("consistency");
  still(at("subject.png"), "mandelbrot=s=640x360:start_scale=0.01", "select='eq(n,40)'");
  references = [view(at("ref-1.png"), 0, 0), view(at("ref-2.png"), 0.2, 0.2), view(at("ref-3.png"), 0.1, 0)];
  sameSubject = view(at("same.png"), 0.05, 0.15);
  unrelated = [
    still(at("u-bars.png"), "smptebars=s=640x360"),
    still(at("u-test.png"), "testsrc=s=640x360"),
    still(at("u-rgb.png"), "rgbtestsrc=s=640x360"),
    still(at("u-yuv.png"), "yuvtestsrc=s=640x360"),
    still(at("u-gradients.png"), "gradients=s=640x360:seed=7"),
    still(at("u-cells.png"), "cellauto=s=640x360:seed=3", "select='eq(n,100)'"),
  ];
  // Pictures that are in neither set.
  strangers = [still(at("s-test2.png"), "testsrc2=s=640x360"), still(at("s-gradients.png"), "gradients=s=640x360:seed=99"), still(at("s-pal.png"), "pal75bars=s=640x360")];
});
afterAll(() => work.remove());

describe("referenceConsistency", () => {
  it("puts the same subject in another crop near 1 and unrelated pictures near 0", async () => {
    const r = await referenceConsistency({ images: [sameSubject, ...strangers] }, { references, unrelated });
    expect(r.embedder).toEqual({ name: "palette-structure", version: "1" });
    expect(r.calibration.usable).toBe(true);
    expect(r.calibration.ceilingFrom).toBe("references");
    expect(r.calibration.separation).toBeGreaterThan(0.2);
    const [same, ...others] = r.frames.map((f) => f.index!);
    expect(same).toBeGreaterThan(0.8);
    for (const index of others) expect(index).toBeLessThan(0.25);
    expect(r.summary!.minimum.source).not.toBe(sameSubject);
    expect(r.summary!.dips).toBe(strangers.length);
    expect(r.counts).toEqual({ references: 3, unrelated: 6, frames: 4 });
  });

  it("gives the same numbers every time", async () => {
    const one = await referenceConsistency({ images: [sameSubject, ...strangers] }, { references, unrelated });
    const two = await referenceConsistency({ images: [sameSubject, ...strangers] }, { references, unrelated });
    expect(two).toEqual(one);
  });

  it("with a single reference measures against the picture itself", async () => {
    const r = await referenceConsistency({ images: [references[0]!, sameSubject, strangers[0]!] }, { references: [references[0]!], unrelated });
    expect(r.calibration).toMatchObject({ ceiling: 1, ceilingFrom: "identity" });
    const [itself, same, stranger] = r.frames.map((f) => f.index!);
    expect(itself).toBeCloseTo(1, 3);
    expect(same).toBeGreaterThan(0.5);
    expect(same).toBeLessThan(1);
    expect(stranger).toBeLessThan(0.25);
  });

  it("says when a video leaves its references", async () => {
    // four seconds of the subject (the crop drifting across it), then four of something else
    ffmpeg(["-loop", "1", "-framerate", String(FPS), "-t", "4", "-i", at("subject.png"), "-f", "lavfi", "-i", `testsrc2=s=512x288:r=${FPS}:d=4`,
      "-filter_complex", `[0:v]crop=512:288:128*t/4:72*t/4,format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]concat=n=2:v=1:a=0[v]`, "-map", "[v]", ...H264, at("leaves.mp4")]);
    const r = await referenceConsistency({ video: at("leaves.mp4"), every: 1 }, { references, unrelated });
    expect(r.frames.map((f) => f.source)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const f of r.frames.slice(0, 4)) expect(f.index!).toBeGreaterThan(0.6);
    for (const f of r.frames.slice(4)) expect(f.index!).toBeLessThan(0.25);
    expect(r.summary!.dipSpans).toEqual([{ start: 4, end: 8, duration: 4 }]);
    expect(r.summary!.minimum.source).toBeGreaterThanOrEqual(4);
  });

  it("records whichever embedder was bound, and holds its index to the same scale", async () => {
    // A cruder embedder: the picture's mean colour and the colour of its four quarters.
    const quarters: Embedder = {
      name: "quarters", version: "test", input: { width: 8, height: 8 },
      embed: ({ rgb, width, height }) => {
        const out = new Float32Array(15);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) {
          const v = rgb[(y * width + x) * 3 + c]! / 255 / (width * height);
          out[c] += v;
          out[3 + ((y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)) * 3 + c] += v * 4;
        }
        const mean = out.reduce((s, v) => s + v, 0) / out.length;
        return out.map((v) => v - mean);
      },
    };
    const r = await referenceConsistency({ images: [sameSubject, strangers[0]!] }, { references, unrelated, embedder: quarters });
    expect(r.embedder).toEqual({ name: "quarters", version: "test" });
    expect(r.calibration.usable).toBe(true);
    expect(r.frames[0]!.index!).toBeGreaterThan(0.7);
    expect(r.frames[1]!.index!).toBeLessThan(0.4);
  });

  it("reads no index from an embedder that cannot tell the references from anything", async () => {
    const blind: Embedder = { name: "blind", version: "0", input: { width: 2, height: 2 }, embed: () => new Float32Array([1, 0]) };
    const r = await referenceConsistency({ images: [sameSubject] }, { references, unrelated, embedder: blind });
    expect(r.calibration).toMatchObject({ usable: false, separation: 0 });
    expect(r.frames).toEqual([{ source: sameSubject, index: null }]);
    expect(r.summary).toBeNull();
  });

  it("refuses to measure with nothing to measure from", async () => {
    await expect(referenceConsistency({ images: [sameSubject] }, { references, unrelated: [] })).rejects.toMatchObject({ code: "uncalibrated" });
    await expect(referenceConsistency({ images: [sameSubject] }, { references: [], unrelated })).rejects.toMatchObject({ code: "uncalibrated" });
    await expect(referenceConsistency({ images: [at("nothing.png")] }, { references, unrelated })).rejects.toMatchObject({ code: "unreadable" });
  });
});

describe("the scale", () => {
  it("is the floor at 0 and the references' own likeness at 1", () => {
    const v = (...x: number[]) => new Float32Array(x);
    const c = calibrate([v(1, 0, 0), v(0.8, 0.6, 0)], [v(0, 0, 1), v(0, 1, 0)]);
    expect(c.ceiling).toBeCloseTo(0.8, 5);
    expect(c.floor).toBeCloseTo(0.15, 5);
    expect(c.separation).toBeCloseTo(0.65, 5);
    expect(cosine(v(1, 0), v(0, 1))).toBe(0);
    expect(() => cosine(v(1), v(1, 2))).toThrow(/different lengths/);
  });

  it("the model-less embedder sees the same pixels the same way and a flat picture as like nothing in layout or edges", async () => {
    const flat = { width: 64, height: 64, rgb: new Uint8Array(64 * 64 * 3).fill(128) };
    const a = await paletteStructureEmbedder.embed(flat);
    const b = await paletteStructureEmbedder.embed(flat);
    expect(Array.from(a)).toEqual(Array.from(b));
    // only the palette part carries anything: its weight is the vector's whole squared length
    expect(Array.from(a).reduce((s, x) => s + x * x, 0)).toBeCloseTo(0.5, 5);
  });
  it("fails once, with the error, when what reads a video's pictures fails on one of them", async () => {
    const video = at("failing.mp4");
    ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=64x36:r=${FPS}:d=2`, ...H264, video]);
    const unhandled: unknown[] = [];
    const seen = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", seen);
    try {
      // Later, as an embedder that runs a model does: after the picture was handed over.
      const later = videoPictures(video, 0.25, { width: 16, height: 9 }, async (_picture, i) => {
        await new Promise((r) => setTimeout(r, 1));
        if (i >= 2) throw new Error(`embed failed at ${i}`);
      });
      await expect(later).rejects.toThrow("embed failed at 2");
      // At once, as a function that is not async does.
      const atOnce = videoPictures(video, 0.25, { width: 16, height: 9 }, (_picture, i) => { if (i === 1) throw new Error("no"); });
      await expect(atOnce).rejects.toThrow("no");
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", seen);
    }
  });
});

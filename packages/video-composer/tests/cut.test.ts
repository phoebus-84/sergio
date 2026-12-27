// The cut renderer: its catalog and planning as pure functions, then real
// renders with FFmpeg — a few seconds of generated picture and tone.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as programs from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listEffects, validateEffect, validateCut, cutFrames, divide, renderCut, renderCutFrame, checkCut, renderSize, CutError,
  probeFile, contactSheet, detectSegments, makeProxy, extractStill, measureLoudness,
  type Cut,
} from "../src/index.js";
import { duckExpression, pictureEncoding, pictureJob, soundJob } from "../src/cut/graph.js";
import { buses, cutFiles } from "../src/cut/plan.js";
import { holdMaster } from "../src/cut/render.js";
import { effectFilters, tempoFilters } from "../src/cut/effects.js";
import type { MediaInfo } from "../src/cut/types.js";

/** A program a test runs, ended if it is stuck: a test that times out does not end what it started. */
const BOUND = { timeout: 30_000, killSignal: "SIGKILL" } as const;
const execFileSync = ((command: string, args: string[], options = {}) => programs.execFileSync(command, args, { ...BOUND, ...options })) as typeof programs.execFileSync;
const spawnSync = ((command: string, args: string[], options = {}) => programs.spawnSync(command, args, { ...BOUND, ...options })) as typeof programs.spawnSync;

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const info = (file: string, extra: Partial<MediaInfo> = {}): MediaInfo => ({
  file, kind: "video", duration: 10, width: 320, height: 180, fps: 24, hasVideo: true, hasAudio: true, audioChannels: 2,
  sampleRate: 48000, videoCodec: "h264", audioCodec: "aac", hasAlpha: false, size: 1, mtimeMs: 1, identity: "1:1:1:1:1", ...extra,
});

const cutOf = (tracks: Cut["tracks"], master?: Cut["master"]): Cut => ({ width: 320, height: 180, fps: 24, tracks, ...(master ? { master } : {}) });

describe("the effect catalog", () => {
  it("describes every effect and every parameter", () => {
    const effects = listEffects();
    expect(effects.length).toBeGreaterThan(35);
    expect(new Set(effects.map((e) => `${e.domain}:${e.type}`)).size).toBe(effects.length);
    for (const effect of effects) {
      expect(effect.title, effect.type).toBeTruthy();
      expect(effect.description, effect.type).toBeTruthy();
      expect("filters" in effect).toBe(false);
      for (const [name, param] of Object.entries(effect.params)) expect(param.description, `${effect.type}.${name}`).toBeTruthy();
    }
    expect(listEffects("audio").every((e) => e.domain === "audio")).toBe(true);
  });

  it("builds filters from every effect's defaults", () => {
    const context = { width: 320, height: 180, fps: 24, clipFrames: 48, frameOffset: 0, resolveFile: (f: string) => `/luts/${f}` };
    for (const effect of listEffects()) {
      const params = effect.type === "lut" ? { file: "look.cube" } : {};
      const filters = effectFilters(effect.domain, [{ type: effect.type, params }], context);
      for (const filter of filters) expect(filter, effect.type).toMatch(/^[a-z0-9_]+(=|$)/);
    }
    expect(effectFilters("video", [{ type: "lut", params: { file: "a:b.cube" } }], context)[0]).toContain("/luts/a\\:b.cube");
    expect(effectFilters("video", [{ type: "blur", enabled: false }], context)).toEqual([]);
  });

  it("refuses what it does not know, saying where", () => {
    expect(validateEffect("video", { type: "sparkle" }, "$.e")[0]).toMatchObject({ code: "unknown-effect", path: "$.e.type" });
    expect(validateEffect("video", { type: "reverb" }, "$.e")[0]).toMatchObject({ code: "wrong-domain" });
    expect(validateEffect("video", { type: "exposure", params: { stops: 9 } }, "$.e")[0]).toMatchObject({ code: "bad-param", path: "$.e.params.stops" });
    expect(validateEffect("video", { type: "exposure", params: { ev: 1 } }, "$.e")[0]).toMatchObject({ code: "unknown-param" });
    expect(validateEffect("video", { type: "lut" }, "$.e")[0]).toMatchObject({ code: "missing-param" });
    expect(validateEffect("video", { type: "lut", params: { file: "look.png" } }, "$.e")[0]).toMatchObject({ code: "bad-param" });
    expect(validateEffect("audio", { type: "reverb", params: { space: "hall", mix: 0.2 } }, "$.e")).toEqual([]);
  });

  it("slows sound past atempo's own limit", () => {
    expect(tempoFilters(1)).toEqual([]);
    expect(tempoFilters(2)).toEqual(["atempo=2"]);
    expect(tempoFilters(0.2)).toEqual(["atempo=0.5", "atempo=0.5", "atempo=0.8"]);
  });
});

describe("the range a picture is rendered in", () => {
  const all = { width: 320, height: 180, resolveFile: (file: string) => file };
  const graphOf = (clip: Partial<Cut["tracks"][number]["clips"][number]>, media: Partial<MediaInfo>, master?: Cut["master"]) => {
    const cut = cutOf([{ id: "v", kind: "video", clips: [{ id: "a", at: 0, duration: 24, media: { file: "/a" }, ...clip }] }] as Cut["tracks"], master);
    const { args } = pictureJob(cut, [0, 24], new Map([["/a", info("/a", media)]]), all);
    return args[args.indexOf("-filter_complex") + 1]!;
  };

  it.each(["cover", "contain", "fill"] as const)("is said of every clip where it is sized, and of the whole at its end: %s", (fit) => {
    for (const media of [{ kind: "image" as const }, { kind: "image" as const, hasAlpha: true }, {}, { hasAlpha: true }]) {
      for (const effects of [undefined, [{ type: "exposure", params: { stops: 1 } }]]) {
        const graph = graphOf({ fit, ...(effects ? { effects } : {}) } as never, media);
        expect(graph.split(/[,;]/).find((step) => step.includes("scale="))).toMatch(/:out_range=tv$/);
        expect(graph).toMatch(/scale=out_range=tv,format=yuv420p,setsar=1\[vout\]$/);
      }
    }
    for (const quality of ["preview", "final"] as const) expect(pictureEncoding(quality, 24).join(" ")).toContain("-pix_fmt yuv420p -color_range tv");
  });

  it.skipIf(!hasFfmpeg)("is the same whatever the source's: a white picture, a still or a clip, is video white", async () => {
    const at = mkdtempSync(join(tmpdir(), "range-"));
    try {
      const white = (file: string, ...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=white:s=64x64:r=24:d=1", ...args, join(at, file)]);
      const full = (format: string) => ["-vf", `scale=out_range=pc,format=${format}`, "-color_range", "pc", "-c:v", "libx264"];
      for (const still of ["w.jpg", "w.png", "w.webp", "w.bmp", "w.tiff"]) white(still, "-frames:v", "1", "-update", "1");
      white("alpha.png", "-vf", "format=rgba", "-frames:v", "1", "-update", "1");
      white("limited.mp4", "-pix_fmt", "yuv420p", "-c:v", "libx264");
      for (const format of ["yuv420p", "yuv444p", "yuv420p10le"]) white(`${format}.mp4`, ...full(format));
      const files = readdirSync(at);
      expect(files).toHaveLength(10);
      for (const file of files) {
        for (const effects of [undefined, [{ type: "exposure", params: { stops: 0 } }]]) {
          const cut = cutOf([{ id: "v", kind: "video", clips: [{ id: "a", at: 0, duration: 6, media: { file: join(at, file) }, ...(effects ? { effects } : {}) }] }] as Cut["tracks"]);
          const output = join(at, "out", "made.mp4");
          await renderCut(cut, { output, workDir: join(at, "work"), quality: "preview" });
          // Video's range is what H.264 means when it says none.
          expect(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=pix_fmt,color_range", "-of", "csv=p=0", output], { encoding: "utf8" }).trim(), file).toMatch(/^yuv420p,(tv|unknown)$/);
          const [luma] = execFileSync("ffmpeg", ["-v", "error", "-i", output, "-vf", "extractplanes=y", "-frames:v", "1", "-f", "rawvideo", "-"]);
          expect(Math.abs(luma! - 235), `${file}: ${luma}`).toBeLessThanOrEqual(2);
        }
      }
    } finally { rmSync(at, { recursive: true, force: true }); }
  }, 120_000);
});

describe("planning a cut", () => {
  it("divides the timeline where clips begin and end", () => {
    expect(divide([0, 100, 250, 400, 700], 0, 700, 240, 720)).toEqual([[0, 250], [250, 700]]);
    expect(divide([], 0, 2000, 240, 720)).toEqual([[0, 720], [720, 1440], [1440, 2000]]);
    expect(divide([50], 10, 60, 240, 720)).toEqual([[10, 60]]);
  });

  it("refuses overlaps, unknown effects and sound on a colour", () => {
    const cut = cutOf([
      { id: "v", kind: "video", clips: [
        { id: "a", media: { file: "/a.mp4" }, at: 0, duration: 48 },
        { id: "b", media: { file: "/b.mp4" }, at: 40, duration: 48, effects: [{ type: "sparkle" }] },
      ] },
      { id: "s", kind: "audio", duck: { under: ["nobody"], gain: -10 }, clips: [{ id: "c", media: { color: "#000000" }, at: 0, duration: 10 }] },
    ]);
    expect(validateCut(cut).map((p) => p.code).sort()).toEqual(["clip-overlap", "clip-source", "duck-unknown", "unknown-effect"]);
    expect(cutFrames(cut)).toBe(88);
  });

  it("refuses a rate sound cannot follow", () => {
    expect(validateCut({ ...cutOf([{ id: "v", kind: "video", clips: [{ id: "a", media: { color: "#000000" }, at: 0, duration: 7 }] }]), fps: 23 }).map((p) => p.code)).toContain("bad-rate");
  });

  it("warns when a clip asks for more than its source has", () => {
    const cut = cutOf([{ id: "v", kind: "video", clips: [{ id: "a", media: { file: "/a.mp4" }, at: 0, duration: 480, in: 2 }] }]);
    const problems = validateCut(cut, new Map([["/a.mp4", info("/a.mp4")]]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ code: "clip-past-source", severity: "warning" });
  });

  it("renders a preview smaller and a final at the cut's size", () => {
    expect(renderSize({ width: 1920, height: 1080 }, "preview")).toEqual({ width: 960, height: 540 });
    expect(renderSize({ width: 2048, height: 858 }, "preview")).toEqual({ width: 960, height: 402 });
    expect(renderSize({ width: 1920, height: 1080 }, "final")).toEqual({ width: 1920, height: 1080 });
    expect(renderSize({ width: 640, height: 360 }, "preview")).toEqual({ width: 640, height: 360 });
  });
});

describe("a window as an FFmpeg run", () => {
  const media = new Map([["/a.mp4", info("/a.mp4")], ["/t.png", info("/t.png", { kind: "image", duration: null, hasAudio: false, hasAlpha: true })]]);
  const cut = cutOf([
    { id: "v1", kind: "video", clips: [{ id: "a", media: { file: "/a.mp4" }, at: 0, duration: 96, in: 1, speed: 2, transitionOut: { type: "dissolve", duration: 12 }, effects: [{ type: "exposure", params: { stops: 0.5 } }] }] },
    { id: "v2", kind: "video", clips: [{ id: "t", media: { file: "/t.png" }, at: 24, duration: 48, fit: "contain", transitionIn: { type: "wipe-left", duration: 12 } }] },
    { id: "m", kind: "audio", gain: -6, duck: { under: ["v1"], gain: -12 }, clips: [{ id: "music", media: { file: "/a.mp4" }, at: 0, duration: 96, fadeOut: 24 }] },
  ]);

  it("seeks into a clip where the window starts inside it", () => {
    const job = pictureJob(cut, [48, 96], media, { width: 320, height: 180, resolveFile: (f) => f });
    // 48 frames into a clip at twice the speed that starts 1 s into its source: 1 + 2 * 2 = 5 s.
    expect(job.args.slice(0, 6)).toEqual(["-ss", "5", "-t", "5", "-i", "/a.mp4"]);
    const graph = job.args[job.args.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain("setpts=(PTS-STARTPTS)/2");
    expect(graph).toContain("exposure=exposure=0.5");
    // The dissolve out is where the clip says, on the clip's own clock: 84 frames in, for 12.
    expect(graph).toContain("setpts=PTS+2/TB,fade=t=out:st=3.5:d=0.5:alpha=1");
    expect(graph).toContain("pad=320:180:(ow-iw)/2:(oh-ih)/2:color=black@0");
    expect(job.args.slice(-2)).toEqual(["-frames:v", "48"]);
    expect(job.files).toEqual(["/a.mp4", "/t.png"]);
  });

  it("masks a wipe only in the windows it happens in", () => {
    const first = pictureJob(cut, [0, 48], media, { width: 320, height: 180, resolveFile: (f) => f });
    expect(first.args[first.args.indexOf("-filter_complex") + 1]).toContain("alphamerge");
  });

  it("ducks a bed under the tracks it names", () => {
    const all = buses(cut, media);
    expect(all.map((b) => b.id)).toEqual(["v1", "m"]);
    const job = soundJob(cut, all[1]!, [0, 96], all);
    const graph = job.args[job.args.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain("afade=t=out:st=3:d=1:curve=qsin");
    expect(graph).toContain("eval=frame");
    expect(graph).toContain("atrim=end_sample=192000");
    expect(duckExpression([[1, 2], [2.2, 3], [9, 10]], -10, 0.25, 0.6)).toBe(
      "-10*max(min(clip((t-0.75)/0.25\\,0\\,1)\\,clip((3.6-t)/0.6\\,0\\,1))\\,min(clip((t-8.75)/0.25\\,0\\,1)\\,clip((10.6-t)/0.6\\,0\\,1)))",
    );
  });
});

describe("a bed ducked under many phrases", () => {
  const phrases = (count: number) => Array.from({ length: count }, (_, k): [number, number] => [0.1 + k * 0.1, 0.14 + k * 0.1]);

  it("writes up to fifty to the letter as they were, so that no kept piece is rendered again", () => {
    // As it was written before many phrases were divided in time.
    const number = (value: number) => String(Math.round(value * 1e6) / 1e6);
    const nested = (spans: [number, number][]) => `-10*${spans
      .map(([start, end]) => `min(clip((t-${number(start - 0.01)})/0.01\\,0\\,1)\\,clip((${number(end + 0.01)}-t)/0.01\\,0\\,1))`)
      .reduce((all, x) => `max(${all}\\,${x})`)}`;
    for (const count of [1, 2, 5, 50]) expect(duckExpression(phrases(count), -10, 0.01, 0.01), `${count}`).toBe(nested(phrases(count)));
  });

  it("nests a thousand no deeper than FFmpeg reads", () => {
    const depth = (expr: string) => {
      let now = 0;
      return Math.max(...[...expr].map((c) => (c === "(" ? ++now : c === ")" ? now-- : now)));
    };
    expect(depth(duckExpression(phrases(1000), -10, 0.01, 0.01))).toBeLessThan(20);
    for (const count of [50, 51, 99, 100, 101]) expect(depth(duckExpression(phrases(count), -10, 0.01, 0.01)), `${count}`).toBeLessThan(60);
  });

  it.skipIf(!hasFfmpeg)("is a level FFmpeg can read, for as many as there are: a thousand", () => {
    const level = (count: number, from: number) => {
      const run = spawnSync("ffmpeg", ["-hide_banner", "-f", "lavfi", "-i", "aevalsrc=0.5*sin(2*PI*1000*t):s=48000:d=101", "-af",
        `asetnsamples=n=64:p=0,volume='pow(10\\,(${duckExpression(phrases(count), -20, 0.01, 0.01)})/20)':eval=frame,atrim=start=${from}:duration=0.02,volumedetect`, "-f", "null", "-"], { encoding: "utf8" });
      expect(run.status, run.stderr.slice(-300)).toBe(0);
      return Number(/max_volume: (-?[0-9.]+) dB/.exec(run.stderr)?.[1]);
    };
    for (const k of [0, 499, 999]) expect(level(1000, 0.11 + k * 0.1), `phrase ${k}`).toBeCloseTo(-26, 0);
    expect(level(1000, 0.165 + 499 * 0.1)).toBeCloseTo(-6, 0);
    expect(level(5, 0.31)).toBeCloseTo(-26, 0);
  }, 60_000);
});

describe("a master held under its true-peak ceiling as it is encoded (#117)", () => {
  const target = { integrated: -16, truePeak: -1 };
  /** A maker whose masters measure what `measured` says, in the order they are made. */
  const maker = (...measured: [integrated: number | null, truePeak: number | null][]) => {
    const made: string[][] = [];
    const make = async (filters: string[]) => {
      made.push(filters);
      const [integrated, truePeak] = measured[made.length - 1]!;
      return { name: made.length, loudness: { integrated, truePeak, range: 1 } };
    };
    /** Where each master's limiter aimed, dB; null for a gain alone. */
    const aims = () => made.map((filters) => {
      const limit = /limit=([0-9.]+)/.exec(filters.join())?.[1];
      return limit ? Math.round(200 * Math.log10(Number(limit))) / 10 : null;
    });
    return { make, made, aims };
  };

  it("is one gain where the peaks stay under it", async () => {
    const m = maker([-16, -3]);
    expect(await holdMaster(target, { gainDb: 4, truePeak: -7 }, 4, m.make)).toMatchObject({ name: 1, limited: false });
    expect(m.made).toEqual([["volume=4dB"]]);
  });

  it("limits what the gain puts over it, between the samples too", async () => {
    const m = maker([-16.2, -1.1]);
    expect(await holdMaster(target, { gainDb: 6, truePeak: -2 }, 4, m.make)).toMatchObject({ name: 1, limited: true });
    expect(m.made[0]!.slice(1).map((f) => f.split("=")[0])).toEqual(["aresample", "alimiter", "aresample"]);
    expect(m.made[0]![1]).toBe("aresample=192000");
    expect(m.aims()).toEqual([-1.5]);
  });

  it("aims lower by what the encoder added, until it holds", async () => {
    const m = maker([-16, -0.4], [-16.1, -0.9], [-16.2, -1.2]);
    expect(await holdMaster(target, { gainDb: 4, truePeak: -5.1 }, 4, m.make)).toMatchObject({ name: 3, limited: true });
    expect(m.aims()).toEqual([null, -1.8, -2.1]);
  });

  it("says why, where what it delivers is over the ceiling, and nothing where it is not", async () => {
    const mix = { gainDb: 6, truePeak: -2 };
    const over = async (tries: number, ...measured: [number, number][]) => (await holdMaster(target, mix, tries, maker(...measured).make)).over;
    expect(await over(4, [-16, -1.2])).toBeUndefined();
    expect(await over(4, [-16, -0.5], [-16.1, -1])).toBeUndefined();
    // The next would lose the level; or the first did, and the lighter limiter lets more through.
    expect(await over(4, [-16.6, -0.5], [-17.1, -1.2])).toBe("level");
    expect(await over(4, [-17.1, -1.2], [-16.8, 0.9])).toBe("level");
    expect(await over(4, [-17.1, -1.2], [-16.8, -1.1])).toBeUndefined();
    expect(await over(4, [-16, 1], [-16, 0.5], [-16, 0.4], [-16, 0.2])).toBe("tries");
    expect(await over(1, [-16, 1])).toBe("tries");
  });

  it("stops after its tries, with the lowest peaks it made", async () => {
    const m = maker([-16, 1], [-16.1, 0], [-16.2, 0.3], [-16.3, -0.2]);
    expect(await holdMaster(target, { gainDb: 4, truePeak: -5.1 }, 4, m.make)).toMatchObject({ name: 4 });
    expect(m.made).toHaveLength(4);
    const once = maker([-16, 1]);
    expect(await holdMaster(target, { gainDb: 4, truePeak: -5.1 }, 1, once.make)).toMatchObject({ name: 1, limited: false });
  });

  it("aims no lower than FFmpeg's limiter can, whatever the encoder made of a peak", async () => {
    // FFmpeg 6.1's encoder can put a hard mix's peaks 15 dB over.
    const m = maker([-16, 14.4], [-16.4, 14], [-16.8, 13]);
    expect(await holdMaster(target, { gainDb: 4, truePeak: -5.1 }, 3, m.make)).toMatchObject({ name: 3 });
    expect(m.aims()).toEqual([null, -16.6, -24]);
  });

  it("never takes a level that was on its target off it", async () => {
    // A try that lost the level: the one before it.
    const lower = maker([-16.6, -0.5], [-17.1, -1.2]);
    expect(await holdMaster(target, { gainDb: 6, truePeak: -2 }, 4, lower.make)).toMatchObject({ name: 1 });
    expect(lower.made).toHaveLength(2);
    // The first one lost it: the limiter that takes the least, as every master was held before this one, and not late as it was.
    const light = maker([-17.1, -1.2], [-16.8, -0.3]);
    expect(await holdMaster(target, { gainDb: 6, truePeak: -2 }, 4, light.make)).toMatchObject({ name: 2, limited: true });
    expect(light.made).toHaveLength(2);
    expect(light.made[1]).toEqual(["volume=6dB", "alimiter=limit=0.891251:level=disabled:attack=5:release=80:latency=1", "aresample=48000"]);
  });
});

describe.skipIf(!hasFfmpeg)("rendering with FFmpeg", () => {
  let dir: string;
  const file = (name: string) => join(dir, name);
  const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  const frames = (path: string) => Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", path]).toString().trim());
  const meanLuma = (path: string) => {
    const out = spawnSync("ffmpeg", ["-hide_banner", "-i", path, "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-frames:v", "1", "-f", "null", "-"]).stderr.toString();
    return Number(/YAVG=([0-9.]+)/.exec(out)?.[1]);
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "cut-render-"));
    ffmpeg("-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=14", "-f", "lavfi", "-i", "sine=frequency=440:duration=14", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", file("a.mp4"));
    ffmpeg("-f", "lavfi", "-i", "color=c=white:size=640x360:rate=30:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", file("white.mp4"));
    ffmpeg("-f", "lavfi", "-i", "color=c=red@0.5:size=200x60,format=rgba", "-frames:v", "1", file("title.png"));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=220:duration=14", "-ac", "1", file("music.wav"));
    writeFileSync(file("identity.cube"), ["LUT_3D_SIZE 2", "0 0 0", "1 0 0", "0 1 0", "1 1 0", "0 0 1", "1 0 1", "0 1 1", "1 1 1", ""].join("\n"));
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const film = (): Cut => cutOf([
    { id: "v1", kind: "video", clips: [
      { id: "a", media: { file: file("a.mp4") }, at: 0, duration: 264, audio: { gain: -6, fadeOut: 12 } },
      { id: "w", media: { file: file("white.mp4") }, at: 252, duration: 60, transitionIn: { type: "dissolve", duration: 12 }, effects: [{ type: "lut", params: { file: "identity.cube" } }] },
      { id: "end", media: { color: "#000000" }, at: 312, duration: 12, transitionIn: { type: "fade", duration: 6 } },
    ] },
    { id: "v2", kind: "video", clips: [
      { id: "title", media: { file: file("title.png") }, at: 12, duration: 48, fit: "contain", transitionIn: { type: "wipe-right", duration: 12 }, transitionOut: { type: "dissolve", duration: 12 }, effects: [{ type: "saturation", params: { amount: 0.5 } }] },
    ] },
    { id: "music", kind: "audio", gain: -3, duck: { under: ["v1"], gain: -9 }, effects: [{ type: "highpass", params: { frequency: 60 } }], clips: [
      { id: "theme", media: { file: file("music.wav") }, at: 0, duration: 324, fadeIn: 12, fadeOut: 24, effects: [{ type: "reverb", params: { space: "room" } }] },
    ] },
  ], { video: [{ type: "vignette" }], audio: [{ type: "limiter" }], loudness: { integrated: -18, truePeak: -1 } });

  it("probes picture, sound and stills", async () => {
    expect(await probeFile(file("a.mp4"))).toMatchObject({ kind: "video", width: 320, height: 180, fps: 24, hasAudio: true, hasAlpha: false });
    expect(await probeFile(file("title.png"))).toMatchObject({ kind: "image", duration: null, hasAlpha: true, hasAudio: false });
    expect(await probeFile(file("music.wav"))).toMatchObject({ kind: "audio", hasVideo: false, audioChannels: 1 });
    await expect(probeFile(file("nope.mp4"))).rejects.toMatchObject({ code: "missing-file" });
    await expect(probeFile(file("identity.cube"))).rejects.toMatchObject({ code: "unreadable-media" });
  });

  it("takes a still of a JPEG, and refuses a still it did not make", async () => {
    // FFmpeg 6.1 reads no frame of a JPEG it is asked to seek in, even to 0, and exits 0 having written nothing.
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=4000x3000", "-frames:v", "1", file("big.jpg"));
    expect((await probeFile(await extractStill(file("big.jpg"), 0, file("stills/big.jpg"), { width: 320 }))).width).toBe(320);
    // Past the end of a clip there is no frame: said, never a path to nothing.
    // FFmpeg 6 exits 0 having written nothing (`no-frame`); FFmpeg 9 fails (`ffmpeg-failed`).
    await expect(extractStill(file("a.mp4"), 60, file("stills/after.jpg"))).rejects.toMatchObject({ code: expect.stringMatching(/^(no-frame|ffmpeg-failed)$/) });
    expect(existsSync(file("stills/after.jpg"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("leaves no still behind, whichever way FFmpeg says it made none", async () => {
    // Two stand-ins for the two ways: one writes an empty file and exits 0, the other writes it and fails.
    const standIn = (name: string, exit: number) => {
      writeFileSync(file(name), `#!/bin/sh\nfor a; do out="$a"; done\n: > "$out"\nexit ${exit}\n`);
      chmodSync(file(name), 0o755);
      return file(name);
    };
    await expect(extractStill(file("a.mp4"), 1, file("stills/quiet.jpg"), { ffmpegPath: standIn("ffmpeg-quiet", 0) })).rejects.toMatchObject({ code: "no-frame" });
    expect(existsSync(file("stills/quiet.jpg"))).toBe(false);
    await expect(extractStill(file("a.mp4"), 1, file("stills/failed.jpg"), { ffmpegPath: standIn("ffmpeg-failing", 1) })).rejects.toMatchObject({ code: "ffmpeg-failed" });
    expect(existsSync(file("stills/failed.jpg"))).toBe(false);
  });

  it("renders a cut to the frame, to its loudness, and keeps what it made", async () => {
    const seen: string[] = [];
    const result = await renderCut(film(), {
      output: file("out/film.mp4"), workDir: file("work"), keepMix: true, resolveFile: (f) => file(f),
      onProgress: (p) => { if (!seen.includes(p.phase)) seen.push(p.phase); },
    });
    expect(seen).toEqual(["probe", "picture", "sound", "mix", "master", "mux"]);
    expect(result.frames).toBe(324);
    expect(frames(result.output)).toBe(324);
    expect(result).toMatchObject({ width: 320, height: 180, fps: 24, hasAudio: true, quality: "final", durationSeconds: 13.5 });
    expect(result.work).toMatchObject({ pictureChunks: 2, pictureReused: 0, soundChunks: 2, soundReused: 0 });
    expect(result.loudness!.after!.integrated!).toBeCloseTo(-18, 0);
    expect(result.loudness!.after!.truePeak!).toBeLessThanOrEqual(-0.5);
    expect(result.mix).toBe(file("out/film.mix.wav"));
    expect(existsSync(result.mix!)).toBe(true);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.warnings).toEqual([]);
    const probe = await probeFile(result.output);
    expect(probe.duration!).toBeCloseTo(13.5, 1);
    expect(readdirSync(file("work/pieces")).some((name) => name.includes(".partial"))).toBe(false);

    // The same cut again: nothing is rendered twice.
    const again = await renderCut(film(), { output: file("out/film-2.mp4"), workDir: file("work"), resolveFile: (f) => file(f) });
    expect(again.work).toMatchObject({ pictureChunks: 2, pictureReused: 2, soundChunks: 2, soundReused: 2 });
    expect(again.sha256).toBe(result.sha256);

    // One clip changed: the window it is in is rendered, the other is kept.
    const changed = film();
    changed.tracks[0]!.clips[1]!.effects = [{ type: "exposure", params: { stops: -1 } }];
    const third = await renderCut(changed, { output: file("out/film-3.mp4"), workDir: file("work"), resolveFile: (f) => file(f) });
    expect(third.work).toMatchObject({ pictureChunks: 2, pictureReused: 1, soundReused: 2 });
    expect(third.sha256).not.toBe(result.sha256);
  }, 180_000);

  it("delivers its peaks under the ceiling, its level where it was, and an ordinary mix's samples as they were (#117)", async () => {
    const sounds: Record<string, string> = {
      // Peaks a gain leaves far under the ceiling.
      ordinary: "aevalsrc='0.3*sin(2*PI*180*t)*(0.4+0.6*sin(2*PI*2.3*t))+0.1*sin(2*PI*1300*t)*sin(2*PI*3.1*t)':s=48000:d=10",
      // Noise in bursts: its level is reached only past the ceiling.
      bursts: "anoisesrc=color=pink:seed=3:r=48000:d=10,volume=2,aeval='val(0)*(0.2+0.8*exp(-mod(t,0.5)*12))':c=same",
      // High tones struck hard, whose peaks are between the samples.
      struck: "aevalsrc='0.9*sin(2*PI*11025*t+0.7)*exp(-mod(t,0.5)*20)+0.12*sin(2*PI*330*t)|0.9*sin(2*PI*9000*t)*exp(-mod(t,0.37)*20)+0.12*sin(2*PI*331*t)':s=48000:d=10",
    };
    for (const [name, source] of Object.entries(sounds)) ffmpeg("-f", "lavfi", "-i", source, "-ac", "2", "-c:a", "pcm_f32le", file(`${name}.wav`));
    const samples = (path: string) => execFileSync("ffmpeg", ["-v", "error", "-i", path, "-vn", "-f", "md5", "-"]).toString();
    const master = async (name: string, integrated: number) => {
      const cut = cutOf([
        { id: "v", kind: "video", clips: [{ id: "black", media: { color: "#000000" }, at: 0, duration: 240 }] },
        { id: "a", kind: "audio", clips: [{ id: "sound", media: { file: file(`${name}.wav`) }, at: 0, duration: 240 }] },
      ], { loudness: { integrated, truePeak: -1 } });
      const result = await renderCut(cut, { output: file(`out/${name}${integrated}.mp4`), workDir: file("work-master") });
      const delivered = await measureLoudness(result.output);
      // What the render says is what the file holds.
      expect(result.loudness!.after).toEqual({ integrated: delivered.integrated, truePeak: delivered.truePeak, range: delivered.range });
      // The master as every one was made before: a gain, and a limiter of the samples at the ceiling.
      const before = (limited: boolean) => {
        ffmpeg("-i", file(`${name}.wav`), "-af", `volume=${result.loudness!.gainDb}dB${limited ? ",alimiter=limit=0.891251:level=disabled:attack=5:release=80,aresample=48000" : ""}`, "-c:a", "pcm_s24le", file("was.wav"));
        ffmpeg("-i", file("was.wav"), "-c:a", "aac", "-b:a", "256k", file("was.mp4"));
        return file("was.mp4");
      };
      return { result, delivered, before, off: Math.abs(delivered.integrated! - integrated) };
    };

    const ordinary = await master("ordinary", -16);
    expect(ordinary.result.loudness!.limited).toBe(false);
    expect(samples(ordinary.result.output)).toBe(samples(ordinary.before(false)));

    const held = await master("bursts", -16);
    expect(held.result.loudness!.limited).toBe(true);
    expect((await measureLoudness(held.before(true))).truePeak!).toBeGreaterThan(-1);
    expect(held.delivered.truePeak!).toBeLessThanOrEqual(-1);
    expect(held.off).toBeLessThanOrEqual(1);

    expect(ordinary.result.warnings).toEqual([]);
    expect(held.result.warnings).toEqual([]);

    // Louder than their peaks let them be: a level an audit let through still is, and one it did not is no further off.
    for (const [name, integrated] of [["bursts", -14], ["struck", -12], ["struck", -9]] as const) {
      const loud = await master(name, integrated);
      const { truePeak } = loud.delivered;
      expect(loud.result.warnings.map((w) => w.code), `${name} at ${integrated}: ${truePeak}`).toEqual(truePeak! > -1 ? ["true-peak-over"] : []);
      const was = Math.abs((await measureLoudness(loud.before(loud.result.loudness!.before!.truePeak! + loud.result.loudness!.gainDb > -1))).integrated! - integrated);
      expect(loud.off, `${name} at ${integrated}`).toBeLessThanOrEqual(Math.max(1, was + 0.05));
    }
  }, 120_000);

  it("keeps the sound with the picture, and all of it, where only the encoding asked for a limiter (#117)", async () => {
    // A click at sample 4,800 and one 100 samples before the end.
    ffmpeg("-f", "lavfi", "-i", "aevalsrc='0.4*(eq(n,4800)+eq(n,23900))':s=48000:d=0.5", "-ac", "2", "-c:a", "pcm_f32le", file("clicks.wav"));
    const heard: { samples: number; clicks: number[] }[] = [];
    let levels = [-16, -16];
    const make = async (filters: string[]) => {
      const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", file("clicks.wav"), "-af", filters.join(","), "-ac", "1", "-f", "f32le", "-"]);
      const samples = Array.from({ length: pcm.length / 4 }, (_, k) => Math.abs(pcm.readFloatLE(k * 4)));
      const loudest = (from: number, to: number) => samples.slice(from, to).reduce((best, v, k, all) => (v > all[best]! ? k : best), 0) + from;
      heard.push({ samples: samples.length, clicks: [loudest(0, 12_000), loudest(12_000, samples.length)] });
      // The encoder is said to put the first over the ceiling, whichever FFmpeg this is.
      return { loudness: { integrated: levels[heard.length - 1]!, truePeak: heard.length === 1 ? 2 : -2, range: 1 } };
    };
    const made = await holdMaster({ integrated: -16, truePeak: -1 }, { gainDb: 0, truePeak: -8 }, 4, make);
    expect(made.limited).toBe(true);
    const inTime = { samples: 24_000, clicks: [4800, 23_900] };
    expect(heard).toEqual([inTime, inTime]);
    // And where a mix needs a limiter and its level the lighter one: both that are tried.
    heard.length = 0;
    levels = [-20, -16];
    await holdMaster({ integrated: -16, truePeak: -1 }, { gainDb: 0, truePeak: 3 }, 4, make);
    expect(heard).toEqual([inTime, inTime]);
  });

  it("keeps a clip's, a track's and the master's limiter effect in time, and all of the sound", async () => {
    // A click at sample 4,800 and one 100 samples before the end of a second.
    ffmpeg("-f", "lavfi", "-i", "aevalsrc='0.4*(eq(n,4800)+eq(n,47900))':s=48000:d=1", "-ac", "2", "-c:a", "pcm_f32le", file("two-clicks.wav"));
    const effects = [{ type: "limiter" }];
    for (const where of ["none", "clip", "track", "master"]) {
      const cut = cutOf([{ id: "a", kind: "audio", ...(where === "track" ? { effects } : {}), clips: [
        { id: "clicks", media: { file: file("two-clicks.wav") }, at: 0, duration: 24, ...(where === "clip" ? { effects } : {}) },
      ] }], where === "master" ? { audio: effects } : {});
      const { mix } = await renderCut(cut, { output: file(`out/limiter-${where}.mp4`), workDir: file("work-limiter"), keepMix: true });
      const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", mix!, "-ac", "1", "-f", "f32le", "-"]);
      const samples = Array.from({ length: pcm.length / 4 }, (_, k) => Math.abs(pcm.readFloatLE(k * 4)));
      const loudest = (from: number, to: number) => samples.slice(from, to).reduce((best, v, k, all) => (v > all[best]! ? k : best), 0) + from;
      expect([samples.length, loudest(0, 24_000), loudest(24_000, 48_000)], where).toEqual([48_000, 4800, 47_900]);
    }
  }, 60_000);

  it.skipIf(process.platform === "win32")("makes a final render's master again up to three times, a preview's never, and keeps only the one it takes", async () => {
    // FFmpeg, but every encoding measures as far over the ceiling as it is told: its own answer to a loudness, for each in turn.
    const log = file("asked.log");
    const standIn = (peaks: number[]) => {
      rmSync(log, { force: true });
      writeFileSync(file("ffmpeg-over"), [
        "#!/bin/sh",
        `case "$*" in *.m4a*loudnorm*) echo measure >> "${log}"; set -- ${peaks.join(" ")}; shift $(( $(grep -c measure "${log}") - 1 ))`,
        `  printf '{"input_i":"-18.0","input_tp":"%s","input_lra":"1.0","input_thresh":"-28.0"}\\n' "$1" >&2; exit 0;; esac`,
        `case "$*" in *pcm_s24le*) echo master >> "${log}";; *"-c:a aac"*) echo encode >> "${log}";; esac`,
        'exec ffmpeg "$@"', "",
      ].join("\n"));
      chmodSync(file("ffmpeg-over"), 0o755);
      return file("ffmpeg-over");
    };
    const cut = cutOf([{ id: "a", kind: "audio", clips: [{ id: "tone", media: { file: file("music.wav") }, at: 0, duration: 48 }] }], { loudness: { integrated: -18, truePeak: -1 } });
    const render = async (work: string, peaks: number[], quality: "preview" | "final") => {
      const result = await renderCut(cut, { output: file(`out/${work}.mp4`), workDir: file(work), quality, ffmpegPath: standIn(peaks) });
      const asked = readFileSync(log, "utf8").trim().split("\n");
      const count = (what: string) => asked.filter((line) => line === what).length;
      const masters = readdirSync(file(`${work}/pieces`)).filter((name) => name.endsWith(".wav") && execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file(`${work}/pieces/${name}`)]).toString().trim() === "pcm_s24le");
      return { made: count("master"), encoded: count("encode"), measured: count("measure"), kept: masters.length, truePeak: result.loudness!.after!.truePeak, said: result.warnings.map((w) => w.message) };
    };
    const over = (peak: number, why: string) => [`the true peak of the file delivered is ${peak} dBTP, over the ceiling of -1 dBTP: ${why}`];
    // Never under it: the first and three more, and the lowest is delivered.
    expect(await render("work-over", [0.4, 0.2, -0.5, 0.1, 9, 9, 9, 9], "final")).toEqual({ made: 4, encoded: 4, measured: 4, kept: 1, truePeak: -0.5, said: over(-0.5, "limited lower 3 times, the encoded sound still passed it. Tame the mix's peaks, or lower the ceiling") });
    // As soon as it is under it, no more.
    expect(await render("work-under", [0.4, -1.1, 9, 9], "final")).toEqual({ made: 2, encoded: 2, measured: 2, kept: 1, truePeak: -1.1, said: [] });
    // The same cut again: measured again, and nothing is made or encoded a second time.
    expect(await render("work-under", [0.4, -1.1, 9, 9], "final")).toEqual({ made: 0, encoded: 0, measured: 2, kept: 1, truePeak: -1.1, said: [] });
    expect(await render("work-look", [0.4, -1.1, 9, 9], "preview")).toEqual({ made: 1, encoded: 1, measured: 1, kept: 1, truePeak: 0.4, said: over(0.4, "a preview is not made again to hold it, a final render is") });
  }, 60_000);

  it.skipIf(process.platform === "win32")("leaves no master behind when it fails, or is stopped, between two of them", async () => {
    const cut = cutOf([{ id: "a", kind: "audio", clips: [{ id: "tone", media: { file: file("music.wav") }, at: 0, duration: 48 }] }], { loudness: { integrated: -18, truePeak: -1 } });
    for (const how of ["fails", "is stopped"]) {
      const work = `work-${how.replace(" ", "-")}`;
      const stopping = new AbortController();
      const seen: number[] = [];
      const masters = () => readdirSync(file(`${work}/pieces`)).filter((name) => name.endsWith(".wav") && execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file(`${work}/pieces/${name}`)]).toString().trim() === "pcm_s24le").length;
      // The first encoding is over the ceiling; the second cannot be measured.
      writeFileSync(file("ffmpeg-ends"), [
        "#!/bin/sh", `case "$*" in *.m4a*loudnorm*) [ -e "${file(`${work}/once`)}" ] && exit 1; : > "${file(`${work}/once`)}"`,
        `  printf '{"input_i":"-18.0","input_tp":"0.4","input_lra":"1.0","input_thresh":"-28.0"}\\n' >&2; exit 0;; esac`, 'exec ffmpeg "$@"', "",
      ].join("\n"));
      chmodSync(file("ffmpeg-ends"), 0o755);
      await expect(renderCut(cut, {
        output: file(`out/${work}.mp4`), workDir: file(work), ffmpegPath: file("ffmpeg-ends"), signal: stopping.signal,
        onProgress: (p) => { if (p.phase === "master" && p.detail) { seen.push(masters()); if (how === "is stopped") stopping.abort(); } },
      }), how).rejects.toThrow();
      expect(seen, `${how}: one was made before`).toEqual([1]);
      expect(masters(), how).toBe(0);
      expect(existsSync(file(`out/${work}.mp4`))).toBe(false);
    }
  }, 60_000);

  it("shows the frame the timeline shows: a dissolve halfway, a fade to black", async () => {
    const cut = film();
    cut.master = {};
    const start = await renderCutFrame(cut, 240, file("frames/a.png"), { resolveFile: (f) => file(f) });
    const middle = await renderCutFrame(cut, 258, file("frames/mid.png"), { resolveFile: (f) => file(f) });
    const white = await renderCutFrame(cut, 300, file("frames/white.png"), { resolveFile: (f) => file(f) });
    const black = await renderCutFrame(cut, 323, file("frames/black.png"), { resolveFile: (f) => file(f) });
    const [ya, ym, yw, yb] = [start, middle, white, black].map(meanLuma) as [number, number, number, number];
    expect(yw).toBeGreaterThan(225);
    expect(ym).toBeGreaterThan(ya + 15);
    expect(ym).toBeLessThan(yw - 15);
    expect(yb).toBeLessThan(20);
  }, 60_000);

  it("keys black out from under a white title and leaves the white (#116)", async () => {
    // A title card: white and grey on black, over a red shot.
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180,drawbox=x=40:y=40:w=80:h=60:color=white:t=fill,drawbox=x=160:y=40:w=80:h=60:color=0x808080:t=fill", "-frames:v", "1", file("card.png"));
    ffmpeg("-loop", "1", "-t", "2", "-i", file("card.png"), "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", file("card.mp4"));
    const over = async (card: string, effect: { type: string; params: Record<string, string | number> }, extra: Partial<Cut["tracks"][number]["clips"][number]> = {}) => {
      const cut = cutOf([
        { id: "v1", kind: "video", clips: [{ id: "shot", media: { color: "#c00000" }, at: 0, duration: 24 }] },
        { id: "v2", kind: "video", clips: [{ id: "card", media: { file: file(card) }, at: 0, duration: 24, effects: [effect], ...extra }] },
      ]);
      const shown = await renderCutFrame(cut, 12, file("frames/keyed.png"));
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", shown, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      const at = (x: number, y: number) => [...rgb.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)];
      return { white: at(80, 70), grey: at(200, 70), black: at(20, 150), warnings: await checkCut(cut) };
    };
    const near = (got: number[], wanted: number[], what: string) => got.forEach((v, k) => expect(Math.abs(v - wanted[k]!), `${what}: ${got.join(",")}`).toBeLessThanOrEqual(8));
    const key = { type: "color-key", params: { color: "#000000", similarity: 0.08, blend: 0.2 } };
    for (const [card, extra] of [["card.png", {}], ["card.mp4", {}], ["card.png", { transitionIn: { type: "wipe-right", duration: 6 } }], ["card.png", { opacity: 0.999 }]] as const) {
      const keyed = await over(card, key, extra);
      near(keyed.white, [255, 255, 255], `${card} white`);
      near(keyed.grey, [128, 128, 128], `${card} grey`);
      near(keyed.black, [192, 0, 0], `${card} black`);
      expect(keyed.warnings).toEqual([]);
    }
    // White is a colour to it too.
    const white = await over("card.png", { type: "color-key", params: { color: "#ffffff" } });
    near(white.white, [192, 0, 0], "white keyed");
    near(white.black, [0, 0, 0], "black kept");
    // The chroma key is what it was, and says that this is not what it is for.
    const chroma = await over("card.png", { type: "chroma-key", params: { color: "#000000", similarity: 0.08, blend: 0.2 } });
    near(chroma.white, [192, 0, 0], "chroma white");
    expect(chroma.warnings).toMatchObject([{ code: "key-without-hue", severity: "warning", path: "$.tracks[1].clips[0].effects[0].params.color", message: expect.stringMatching(/color-key/) }]);
  }, 60_000);

  it("leaves every colour a colour key keeps as it was, of a BT.709 clip too, on two clips and twice on one", async () => {
    // Red and blue on black, tagged as a camera's or a phone's clip is.
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=1,drawbox=x=40:y=40:w=80:h=60:color=0xdf2020:t=fill,drawbox=x=160:y=40:w=80:h=60:color=0x2040c0:t=fill",
      "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-crf", "10", file("colours.mp4"));
    const key = (color: string) => ({ type: "color-key", params: { color, similarity: 0.08, blend: 0.1 } });
    const shown = async (name: string, effects: ReturnType<typeof key>[]) => {
      const clip = { media: { file: file("colours.mp4") }, at: 0, duration: 24, ...(effects.length > 0 ? { effects } : {}) };
      const cut = cutOf([{ id: "v1", kind: "video", clips: [{ id: "a", ...clip }] }, { id: "v2", kind: "video", clips: [{ id: "b", ...clip }] }]);
      const { output } = await renderCut(cut, { output: file(`out/${name}.mp4`), workDir: file("work-colours") });
      const yuv = execFileSync("ffmpeg", ["-v", "error", "-i", output, "-frames:v", "1", "-pix_fmt", "yuv444p", "-f", "rawvideo", "-"]);
      const at = (x: number, y: number) => [0, 1, 2].map((plane) => yuv[plane * 320 * 180 + y * 320 + x]!);
      return { red: at(80, 70), blue: at(200, 70) };
    };
    const plain = await shown("colours", []);
    for (const [name, effects] of [["one-key", [key("#000000")]], ["two-keys", [key("#000000"), key("#ffffff")]]] as const) {
      const keyed = await shown(name, [...effects]);
      for (const part of ["red", "blue"] as const) {
        keyed[part].forEach((v, k) => expect(Math.abs(v - plain[part][k]!), `${name}, ${part}: ${keyed[part].join()} was ${plain[part].join()}`).toBeLessThanOrEqual(2));
      }
    }
  }, 60_000);

  it("adds a second key to the first, and to a picture's own transparency, in either order", async () => {
    // Red, black, white and green, side by side; the last quarter of the PNG is clear already.
    const bars = "color=red:s=320x180,drawbox=x=80:y=0:w=80:h=180:color=black:t=fill,drawbox=x=160:y=0:w=80:h=180:color=white:t=fill,drawbox=x=240:y=0:w=80:h=180:color=0x00ff00:t=fill";
    ffmpeg("-f", "lavfi", "-i", bars, "-frames:v", "1", file("bars.png"));
    ffmpeg("-f", "lavfi", "-i", bars, "-vf", "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(gte(X,240),0,255)'", "-frames:v", "1", file("bars-clear.png"));
    const key = (type: string, color: string) => ({ type, params: { color } });
    const black = key("color-key", "#000000");
    const white = key("color-key", "#ffffff");
    const green = key("chroma-key", "#00ff00");
    const blue = [0, 0, 255];
    const [redBar, blackBar, whiteBar, greenBar] = [[255, 0, 0], [0, 0, 0], [255, 255, 255], [0, 255, 0]];
    for (const [card, effects, wanted] of [
      ["bars.png", [black], [redBar, blue, whiteBar, greenBar]],
      ["bars.png", [black, white], [redBar, blue, blue, greenBar]],
      ["bars.png", [white, black], [redBar, blue, blue, greenBar]],
      ["bars.png", [black, green], [redBar, blue, whiteBar, blue]],
      ["bars.png", [green, black], [redBar, blue, whiteBar, blue]],
      ["bars-clear.png", [white], [redBar, blackBar, blue, blue]],
    ] as const) {
      const cut = cutOf([
        { id: "v1", kind: "video", clips: [{ id: "under", media: { color: "#0000ff" }, at: 0, duration: 24 }] },
        { id: "v2", kind: "video", clips: [{ id: "over", media: { file: file(card) }, at: 0, duration: 24, effects: [...effects] }] },
      ]);
      const shown = await renderCutFrame(cut, 12, file("frames/bars.png"));
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", shown, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      wanted.forEach((colour, k) => {
        const got = [...rgb.subarray((90 * 320 + k * 80 + 40) * 3, (90 * 320 + k * 80 + 40) * 3 + 3)];
        got.forEach((v, c) => expect(Math.abs(v - colour![c]!), `${card}, ${effects.map((e) => `${e.type} ${e.params.color}`).join(" then ")}, bar ${k + 1}: ${got.join()}`).toBeLessThanOrEqual(12));
      });
    }
  }, 60_000);

  it("warns of a chroma key on a colour with no hue, and of no other", () => {
    const said = (type: string, color?: string, enabled = true) => validateCut(cutOf([{ id: "v", kind: "video", clips: [
      { id: "a", media: { color: "#000000" }, at: 0, duration: 24, effects: [{ type, enabled, ...(color ? { params: { color } } : {}) }] },
    ] }])).map((p) => `${p.severity} ${p.code}`);
    for (const grey of ["#000000", "#ffffff", "#808080", "#0a0c10"]) expect(said("chroma-key", grey), grey).toEqual(["warning key-without-hue"]);
    for (const hue of [undefined, "#00ff00", "#0000ff", "#1f7a3c", "#203018"]) expect(said("chroma-key", hue), String(hue)).toEqual([]);
    expect(said("chroma-key", "#000000", false)).toEqual([]);
    expect(said("color-key", "#000000")).toEqual([]);
  });

  it("renders a range, and a preview no wider than 960", async () => {
    const result = await renderCut({ ...film(), width: 1920, height: 1080 }, {
      output: file("out/range.mp4"), workDir: file("work-preview"), quality: "preview", range: { from: 240, to: 288 }, resolveFile: (f) => file(f),
    });
    expect(result).toMatchObject({ frames: 48, width: 960, height: 540, mix: null });
    expect(frames(result.output)).toBe(48);
  }, 60_000);

  it("refuses a cut whose source is missing, before rendering anything", async () => {
    const cut = film();
    cut.tracks[0]!.clips[0]!.media = { file: file("gone.mp4") };
    const error = await renderCut(cut, { output: file("out/never.mp4"), workDir: file("work-never") }).catch((e) => e);
    expect(error).toBeInstanceOf(CutError);
    expect(error.code).toBe("invalid-cut");
    expect(error.problems[0]).toMatchObject({ code: "missing-file" });
    expect(existsSync(file("out/never.mp4"))).toBe(false);
    expect((await checkCut(cut)).map((p) => p.code)).toContain("missing-file");
  });

  it("stops when asked", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(renderCut(film(), { output: file("out/stopped.mp4"), workDir: file("work-stop"), signal: controller.signal, resolveFile: (f) => file(f) }))
      .rejects.toMatchObject({ name: expect.stringMatching(/CutError|MediaError|ProcessCancelledError/) });
    expect(existsSync(file("out/stopped.mp4"))).toBe(false);
  });

  it("reads footage before it is cut: a sheet, its segments, a proxy, a still, its level", async () => {
    ffmpeg("-f", "lavfi", "-i", "color=c=black:size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "color=c=white:size=320x180:rate=24:duration=2",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-pix_fmt", "yuv420p", file("reel.mp4"));
    expect(await detectSegments(file("reel.mp4"))).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }]);
    const sheet = await contactSheet(file("a.mp4"), file("sheets/a.jpg"), { columns: 3, rows: 2, tileWidth: 160 });
    expect(sheet.instants).toHaveLength(6);
    expect(sheet.instants[0]).toBeCloseTo(14 / 12, 2);
    const sheetInfo = await probeFile(sheet.output);
    expect(sheetInfo.width!).toBeGreaterThan(3 * 160);
    expect((await probeFile(await makeProxy(file("a.mp4"), file("proxies/a.mp4"), { height: 90 }))).height).toBe(90);
    expect((await probeFile(await extractStill(file("a.mp4"), 1, file("stills/a.jpg"), { width: 160 }))).width).toBe(160);
    const level = await measureLoudness(file("music.wav"));
    expect(level.integrated!).toBeLessThan(0);
    expect(level.truePeak!).toBeLessThan(0);
  }, 60_000);

  it("leaves a clip turned off out of the picture and of the sound, and keeps its place", async () => {
    const mean = (path: string, at: number) => {
      const out = spawnSync("ffmpeg", ["-hide_banner", "-ss", String(at), "-i", path, "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-frames:v", "1", "-f", "null", "-"]).stderr.toString();
      return Number(/YAVG=([0-9.]+)/.exec(out)?.[1]);
    };
    /** The loudest sample of a file's sound between two instants, dB; -91 for silence. */
    const loudest = (path: string, from: number, seconds: number) => {
      const out = spawnSync("ffmpeg", ["-hide_banner", "-ss", String(from), "-t", String(seconds), "-i", path, "-vn", "-af", "volumedetect", "-f", "null", "-"]).stderr.toString();
      return Number(/max_volume: (-?[0-9.]+) dB/.exec(out)?.[1]);
    };
    // Black for two seconds; over its second half a white clip, and under it a tone: both can be turned off.
    const cut = (enabled: boolean) => cutOf([
      { id: "v1", kind: "video", clips: [{ id: "black", media: { color: "#000000" }, at: 0, duration: 24 }] },
      { id: "v2", kind: "video", clips: [{ id: "white", media: { file: file("white.mp4") }, at: 24, duration: 24, ...(enabled ? {} : { enabled: false }) }] },
      { id: "a1", kind: "audio", clips: [{ id: "tone", media: { file: file("music.wav") }, at: 0, duration: 48, ...(enabled ? {} : { enabled: false }) }] },
    ]);
    const on = await renderCut(cut(true), { output: file("out/enabled.mp4"), workDir: file("work-enabled"), resolveFile: (f) => file(f) });
    expect(mean(on.output, 1.5)).toBeGreaterThan(200);
    expect(on.hasAudio).toBe(true);
    expect(loudest(on.output, 0.5, 1)).toBeGreaterThan(-40);

    const off = await renderCut(cut(false), { output: file("out/disabled.mp4"), workDir: file("work-enabled"), resolveFile: (f) => file(f) });
    // Its place is kept: the cut is as long as it was, and what was under the clip shows.
    expect(off.frames).toBe(48);
    expect(frames(off.output)).toBe(48);
    expect(mean(off.output, 1.5)).toBeLessThan(30);
    // Its sound is not in the mix: no sound at all here, or silence.
    if (off.hasAudio) expect(loudest(off.output, 0.5, 1)).toBeLessThan(-80);
    else expect((await probeFile(off.output)).hasAudio).toBe(false);
    expect(off.sha256).not.toBe(on.sha256);
    // Turned off, it is held to the cut's rules as any clip: a clip over it on its track is still refused.
    const over = cut(false);
    over.tracks[1]!.clips.push({ id: "over", media: { color: "#ffffff" }, at: 30, duration: 12 });
    expect(validateCut(over).map((p) => p.code)).toContain("clip-overlap");
    // Its media is not looked for: one that is not there, or is no media, stops nothing until it is turned on.
    const later = (enabled: boolean) => {
      const one = cut(false);
      for (const track of one.tracks.slice(1)) for (const clip of track.clips) Object.assign(clip, { media: { file: file("not-made-yet.mov") }, enabled });
      return one;
    };
    expect(cutFiles(later(false))).toEqual([]);
    expect(await checkCut(later(false))).toEqual([]);
    expect((await checkCut(later(true))).map((p) => p.severity)).toContain("error");
    // One frame of it, the same.
    expect(meanLuma(await renderCutFrame(cut(false), 36, file("frames/disabled.png"), { resolveFile: (f) => file(f) }))).toBeLessThan(30);
    expect(meanLuma(await renderCutFrame(cut(true), 36, file("frames/enabled.png"), { resolveFile: (f) => file(f) }))).toBeGreaterThan(200);
  }, 120_000);

  it("makes a proxy a browser shows any frame of: a key frame every so many frames exactly, no B-frame, a constant rate, never enlarged, and says how far it is", async () => {
    // What an encoder hands over: one long group of pictures, B-frames, an odd size.
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=321x181:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv444p", "-g", "250", "-bf", "2", "-c:a", "aac", "-ac", "1", file("long-groups.mp4"));
    const frames = (of: string) => spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=key_frame,pict_type", "-of", "csv=p=0", of], { encoding: "utf8" })
      .stdout.trim().split("\n").map((line) => (line.startsWith("1") ? "K" : line.split(",")[1]!.trim()));
    expect(frames(file("long-groups.mp4")).filter((type) => type === "K")).toHaveLength(1);
    expect(frames(file("long-groups.mp4"))).toContain("B");

    const said: number[] = [];
    const proxy = await makeProxy(file("long-groups.mp4"), file("proxies/exact.mp4"), { keyFrameEvery: 12, onProgress: (seconds) => said.push(seconds) });
    const shown = frames(proxy);
    expect(shown).toHaveLength(60);
    expect(shown.map((type, at) => (type === "K" ? at : -1)).filter((at) => at >= 0)).toEqual([0, 12, 24, 36, 48]);
    expect(new Set(shown)).toEqual(new Set(["K", "P"]));
    const info = await probeFile(proxy);
    expect(info).toMatchObject({ width: 320, height: 180, fps: 30, videoCodec: "h264", audioCodec: "aac", audioChannels: 2 });
    // How far, as it goes: never backwards, and to the end.
    expect(said.length).toBeGreaterThan(0);
    expect([...said].sort((a, b) => a - b)).toEqual(said);
    expect(said.at(-1)!).toBeGreaterThan(1.9);
    // The height asked is the most it is high.
    expect((await probeFile(await makeProxy(file("long-groups.mp4"), file("proxies/low.mp4"), { keyFrameEvery: 12, height: 90 }))).height).toBe(90);

    // A sound alone: its sound, no picture, whatever its container.
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=1", file("voice.aiff"));
    expect(await probeFile(await makeProxy(file("voice.aiff"), file("proxies/voice.mp4"), { keyFrameEvery: 12 }))).toMatchObject({ kind: "audio", hasVideo: false, audioCodec: "aac", audioChannels: 2 });
    await expect(makeProxy(file("long-groups.mp4"), file("proxies/never.mp4"), { keyFrameEvery: 0 })).rejects.toMatchObject({ code: "invalid-option" });
  }, 60_000);
});

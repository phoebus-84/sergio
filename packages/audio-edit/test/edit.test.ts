import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeAudio, place, quietestPoint, renderRecipe, scan, type Recipe } from "../src/index.js";
import { curveExpression, duckExpression } from "../src/graph.js";
import { until } from "../src/media.js";
import { joinReport } from "../src/report.js";
import { execFileSync, framed, frequency, noise, pcm, quickTone, rmsDb, tone, toneDb, workdir } from "./helpers.js";
import { onTestedFfmpeg } from "../../../tools/ffmpeg-version.mjs";

/** A program started here is ended if it is stuck. */
const BOUND = { timeout: 30_000, killSignal: "SIGKILL" } as const;

let dir: string;
beforeEach(() => { dir = workdir(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const render = (recipe: Recipe, name = "out.wav") => renderRecipe(recipe, { root: dir, output: join(dir, name), timeoutMs: 50_000 });

describe("placing clips", () => {
  it("puts a clip after the previous one, overlapped by its crossfade, both faded over it", () => {
    const recipe: Recipe = { output: {}, tracks: [{ id: "voice", clips: [
      { id: "a", source: "a.wav", in: 0, out: 1.5, at: 0 },
      { id: "b", source: "b.wav", in: 0.5, at: "after", crossfade: 0.05 },
    ] }] };
    const [a, b] = place(recipe, { "a.wav": 2, "b.wav": 2 });
    expect(a).toMatchObject({ start: 0, end: 1.5, fadeOut: 0.05 });
    expect(b).toMatchObject({ in: 0.5, out: 2, start: 1.45, end: 2.95, fadeIn: 0.05 });
  });

  it("names the field of every mistake", () => {
    const err = (recipe: unknown) => { try { place(recipe as Recipe, { "a.wav": 2 }); } catch (e) { return (e as { path?: string }).path; } return "ok"; };
    const one = (clip: object) => ({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0, ...clip }] }] });
    expect(err(one({ in: 1, out: 0.5 }))).toBe("$.tracks[0].clips[0].out");
    expect(err(one({ at: "after" }))).toBe("$.tracks[0].clips[0].at");
    expect(err(one({ in: 3 }))).toBe("$.tracks[0].clips[0].in");
    expect(err(one({ automation: [[1, 0], [0.5, -3]] }))).toBe("$.tracks[0].clips[0].automation[1]");
    expect(err({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0 }] , duck: { under: "t", gain: -6 } }] })).toBe("$.tracks[0].duck.under");
    expect(err({ output: { channels: 3 }, tracks: [] })).toBe("$.output.channels");
  });
});

describe("rendering", () => {
  it("joins the start of one take to the end of another, without a click", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 440, 2);
    tone(dir, "b.wav", 660, 2);
    const result = await render({ output: {}, tracks: [{ id: "voice", clips: [
      { id: "a", source: "a.wav", out: 1.5, at: 0 },
      { id: "b", source: "b.wav", in: 0.5, at: "after", crossfade: 0.03 },
    ] }] });
    expect(result.durationSeconds).toBeCloseTo(2.97, 2);
    expect(frequency(pcm(result.path, 0.3, 0.5))).toBeCloseTo(440, -1);
    expect(frequency(pcm(result.path, 2.0, 0.5))).toBeCloseTo(660, -1);
    expect(result.joins).toEqual([{ track: "voice", before: "a", after: "b", at: 1.47, click: false, jumpDb: expect.any(Number) }]);
    expect(Math.abs(result.joins[0]!.jumpDb!)).toBeLessThan(1);
    expect(result.concerns).toEqual([]);
  }));

  it("hears the click of a hard cut in the middle of a wave, and says where", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 440, 2, -6);
    const result = await render({ output: {}, tracks: [{ id: "voice", clips: [
      // Cut on the wave's crest (440 Hz: 1.000568 s is a quarter period past a zero), then start at a zero: a step of the full amplitude.
      { id: "a", source: "a.wav", out: 1.000568, at: 0 },
      { id: "b", source: "a.wav", in: 0.5, at: "after" },
    ] }] });
    expect(result.joins[0]!.click).toBe(true);
    expect(result.concerns.join("\n")).toMatch(/a click at 1\.001 s \(voice: a → b\): lengthen the crossfade/);
  }));

  it("applies a clip's gain, and an automation curve over it", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 440, 3);
    const flat = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0 }] }] }, "flat.wav");
    const lower = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0, gain: -6 }] }] }, "lower.wav");
    expect(rmsDb(pcm(lower.path)) - rmsDb(pcm(flat.path))).toBeCloseTo(-6, 0);
    const ramp = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0, automation: [[0, 0], [1, -20]] }] }] }, "ramp.wav");
    const early = rmsDb(pcm(ramp.path, 0, 0.02));
    const late = rmsDb(pcm(ramp.path, 1.5, 0.5));
    expect(early - late).toBeCloseTo(20, 0);
  }));

  it("layers tracks and ducks the bed under the voice by what it says", onTestedFfmpeg(async () => {
    tone(dir, "voice.wav", 880, 1);
    noise(dir, "bed.wav", 4);
    const tracks = (duck: boolean): Recipe["tracks"] => [
      { id: "voice", gain: -90, clips: [{ id: "v", source: "voice.wav", at: 1.5 }] },
      { id: "bed", clips: [{ id: "b", source: "bed.wav", at: 0 }], ...(duck ? { duck: { under: "voice", gain: -12, attack: 0.2, release: 0.2 } } : {}) },
    ];
    const ducked = await render({ output: {}, tracks: tracks(true) }, "ducked.wav");
    const plain = await render({ output: {}, tracks: tracks(false) }, "plain.wav");
    // The same bed, the same window: only the duck differs.
    expect(rmsDb(pcm(plain.path, 1.7, 0.6)) - rmsDb(pcm(ducked.path, 1.7, 0.6))).toBeCloseTo(12, 0);
    expect(rmsDb(pcm(plain.path, 0.2, 0.8)) - rmsDb(pcm(ducked.path, 0.2, 0.8))).toBeCloseTo(0, 0);
  }));

  it("brings the mix to its loudness with a gain, and keeps the true peak under the ceiling", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 440, 4, -30);
    const result = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0 }] }], master: { loudness: -16, truePeak: -1 } });
    expect(result.loudness.integrated).toBeCloseTo(-16, 0);
    expect(result.loudness.truePeak).toBeLessThanOrEqual(-0.8);
    expect(result.normalization).toBe("gain");
  }));

  it("trims the head and the tail to the silence it keeps, and says by how much", onTestedFfmpeg(async () => {
    framed(dir, "f.wav", 1, 2, 1.5);
    const result = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "f", source: "f.wav", at: 0 }] }], master: { trim: { head: 0.1, tail: 0.25 }, fadeOut: 0.1 } });
    expect(result.headTrim).toBeCloseTo(0.9, 1);
    expect(result.durationSeconds).toBeCloseTo(2.35, 1);
    expect(result.placements[0]!.start).toBeCloseTo(-0.9, 1);
  }));

  it("holds the true peak with a limiter when the gain alone would pass it, and says so", onTestedFfmpeg(async () => {
    // A spiky signal: loud peaks, low average.
    tone(dir, "a.wav", 440, 4, -40);
    tone(dir, "spike.wav", 2000, 0.02, -6);
    const result = await render({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0 }, { id: "s", source: "spike.wav", at: 2 }] }], master: { loudness: -14, truePeak: -1 } });
    expect(result.normalization).toBe("gain+limiter");
    expect(result.loudness.truePeak).toBeLessThanOrEqual(-0.5);
    expect(result.concerns.join("\n")).toContain("needed a limiter");
  }));

  it("makes the same file from the same recipe", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 440, 2);
    noise(dir, "n.wav", 2);
    const recipe: Recipe = { output: {}, tracks: [
      { id: "a", clips: [{ id: "a", source: "a.wav", at: 0, fadeIn: 0.1 }] },
      { id: "n", gain: -10, clips: [{ id: "n", source: "n.wav", at: 0.5 }] },
    ], master: { loudness: -20 } };
    expect((await render(recipe, "one.flac")).sha256).toBe((await render(recipe, "two.flac")).sha256);
  }));

  it("refuses a source outside its root and a format it does not write", async () => {
    tone(dir, "a.wav", 440, 1);
    const outside = workdir();
    try {
      tone(outside, "far.wav", 440, 1);
      symlinkSync(join(outside, "far.wav"), join(dir, "link.wav"));
      await expect(render({ output: {}, tracks: [{ id: "t", clips: [{ id: "x", source: "link.wav", at: 0 }] }] })).rejects.toMatchObject({ code: "missing-source" });
      await expect(render({ output: {}, tracks: [{ id: "t", clips: [{ id: "x", source: "../x.wav", at: 0 }] }] })).rejects.toMatchObject({ code: "missing-source" });
      await expect(render({ output: {}, tracks: [{ id: "t", clips: [{ id: "x", source: "a.wav", at: 0 }] }] }, "out.aiff")).rejects.toMatchObject({ code: "bad-recipe" });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("analysis", () => {
  it("measures loudness, silences, peaks per 10 ms, and clipping", async () => {
    framed(dir, "f.wav", 0.5, 1, 0.5);
    const a = await analyzeAudio(join(dir, "f.wav"));
    expect(a.durationSeconds).toBeCloseTo(2, 2);
    expect(a.peaks.length).toBe(200);
    expect(a.silences[0]![0]).toBe(0);
    expect(a.silences[0]![1]).toBeCloseTo(0.5, 1);
    expect(a.loudness.integrated).toBeLessThan(-5);
    tone(dir, "hot.wav", 440, 1, 6, true);
    expect((await scan(join(dir, "hot.wav"))).clipped).toBeGreaterThan(1000);
  });

  it("gives its peaks over a wider window when asked, still reading the sound as a stream", async () => {
    framed(dir, "w.wav", 0.5, 1, 0.5);
    const wide = await scan(join(dir, "w.wav"), { window: 0.1 });
    expect(wide.peaks.length).toBe(20);
    expect(wide.peaks[0]).toEqual([0, 0]);
    expect(wide.peaks[10]![1]).toBeGreaterThan(0.3);
  });

  it("ends its FFmpeg on the signal and says it was stopped", async () => {
    // A named pipe no one writes to: FFmpeg waits on it until it is ended.
    const pipe = join(dir, "never-written.wav");
    expect(spawnSync("mkfifo", [pipe], BOUND).status).toBe(0);
    const controller = new AbortController();
    const scanning = scan(pipe, { signal: controller.signal });
    const running = () => spawnSync("pgrep", ["-f", pipe], { encoding: "utf8", ...BOUND }).stdout.trim();
    for (let i = 0; i < 50 && running() === ""; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(running()).not.toBe("");
    controller.abort();
    await expect(scanning).rejects.toMatchObject({ code: "cancelled" });
    expect(running()).toBe("");
  });

  it("finds the quietest point between two times", () => {
    const rms = Array.from({ length: 100 }, (_, i) => (i >= 40 && i <= 44 ? 0.001 : 0.3));
    expect(quietestPoint(rms, 0.2, 0.8)).toBeCloseTo(0.425, 2);
  });

  it("ramps a duck in before the voice and out after it", () => {
    const expr = duckExpression([[1, 2], [2.3, 3]], -12, 0.25, 0.6);
    // the two phrases are closer than attack + release: one merged span
    expect(expr).toBe("-12*min(clip((t-0.75)/0.25,0,1),clip((3.6-t)/0.6,0,1))");
  });

  // ffmpeg's parser refuses an expression nested a hundred deep.
  const depth = (expr: string) => {
    let now = 0;
    let most = 0;
    for (const c of expr) { if (c === "(") most = Math.max(most, ++now); else if (c === ")") now--; }
    return most;
  };

  it("nests a duck and a curve no deeper for a thousand phrases or points", () => {
    const phrases = Array.from({ length: 1000 }, (_, k): [number, number] => [k * 2 + 1, k * 2 + 2]);
    expect(depth(duckExpression(phrases, -6, 0.2, 0.4))).toBeLessThan(20);
    expect(depth(curveExpression(phrases.map(([at], k) => [at, -(k % 7)])))).toBeLessThan(20);
  });

  it("gives every phrase of a duck and every segment of a curve its own level", () => {
    // The expression as JavaScript: the same words.
    const level = (expr: string) => {
      const read = new Function("t", "when", "lt", "clip", "min", `return ${expr.replace(/\bif\b/g, "when")}`);
      return (t: number): number => read(t, (c: boolean, a: number, b: number) => (c ? a : b), (a: number, b: number) => a < b,
        (x: number, low: number, high: number) => Math.min(high, Math.max(low, x)), Math.min);
    };
    const phrases = Array.from({ length: 37 }, (_, k): [number, number] => [k * 3 + 1, k * 3 + 2]);
    const duck = level(duckExpression(phrases, -6, 0.2, 0.4));
    expect(duck(0)).toBeCloseTo(0);
    for (const [start, end] of phrases) {
      expect(duck(start - 0.1)).toBeCloseTo(-3);
      expect(duck((start + end) / 2)).toBeCloseTo(-6);
      expect(duck(end + 0.2)).toBeCloseTo(-3);
      expect(duck(end + 0.6)).toBeCloseTo(0);
    }
    const points = Array.from({ length: 37 }, (_, k): [number, number] => [k + 1, -((k * 5) % 7)]);
    const curve = level(curveExpression(points));
    expect(curve(0)).toBeCloseTo(points[0]![1]);
    points.forEach(([at, v], k) => {
      expect(curve(at)).toBeCloseTo(v);
      const next = points[k + 1];
      if (next) expect(curve(at + 0.5)).toBeCloseTo((v + next[1]) / 2);
    });
    expect(curve(99)).toBeCloseTo(points.at(-1)![1]);
  });

  it("renders a bed ducked under a thousand phrases, and a curve of a thousand points", onTestedFfmpeg(async () => {
    tone(dir, "voice.wav", 3000, 1, -30);
    tone(dir, "bed.wav", 500, 101, -12);
    const phrases = 1000;
    const made = await render({
      output: {},
      tracks: [
        { id: "voice", clips: Array.from({ length: phrases }, (_, k) => ({ id: `v${k}`, source: "voice.wav", in: 0, out: 0.04, at: 0.5 + k * 0.1 })) },
        { id: "bed", duck: { under: "voice", gain: -20, attack: 0.01, release: 0.01 }, clips: [
          { id: "bed", source: "bed.wav", at: 0, automation: Array.from({ length: phrases }, (_, k): [number, number] => [k * 0.1, 0]) },
        ] },
      ],
    });
    expect(made.durationSeconds).toBeCloseTo(101, 2);
    const mix = pcm(made.path);
    // Every phrase is heard, and nothing between two; the bed is down under each, and back up after it.
    for (let k = 0; k < phrases; k++) {
      const window = (from: number) => mix.subarray(Math.round((0.5 + k * 0.1 + from) * 48000), Math.round((0.5 + k * 0.1 + from + 0.02) * 48000));
      const under = window(0.01);
      const after = window(0.06);
      expect(Math.abs(toneDb(under, 3000) + 30), `phrase ${k}`).toBeLessThan(1);
      expect(toneDb(after, 3000), `after phrase ${k}`).toBeLessThan(-60);
      expect(Math.abs(toneDb(under, 500) + 32), `the bed under phrase ${k}`).toBeLessThan(1);
      expect(Math.abs(toneDb(after, 500) + 12), `the bed after phrase ${k}`).toBeLessThan(1);
    }
  }), 60_000);
});

describe("a mix as long as its recipe, whatever ends first", () => {
  type Clips = Recipe["tracks"][number]["clips"];
  const clips = (count: number, of: (k: number) => Omit<Clips[number], "id">): Clips => Array.from({ length: count }, (_, k) => ({ id: `c${k}`, ...of(k) }));
  /** Every clip heard where it was placed, the last one too, and the file as long as the recipe. */
  const whole = async (recipe: Recipe, seconds: number, freqs: (k: number) => number, track = "t") => {
    const made = await render(recipe);
    expect(made.durationSeconds).toBeCloseTo(seconds, 2);
    const mix = pcm(made.path);
    made.placements.filter((p) => p.track === track).forEach((p, k) => {
      const from = Math.round(((p.start + p.end) / 2 - 0.05) * 48000);
      expect(Math.abs(toneDb(mix.subarray(from, from + 4800), freqs(k)) + 12), `clip ${k} of ${made.placements.length}`).toBeLessThan(1);
    });
    return mix;
  };

  it.each([33, 65, 100])("%i clips of one source", onTestedFfmpeg(async (count) => {
    tone(dir, "one.wav", 500, 1);
    await whole({ output: {}, tracks: [{ id: "t", clips: clips(count, (k) => ({ source: "one.wav", in: 0.2, out: 0.5, at: k * 0.4 })) }] }, (count - 1) * 0.4 + 0.3, () => 500);
  }), 60_000);

  it.each([33, 65, 100])("%i clips, each of its own file, with gaps between", onTestedFfmpeg(async (count) => {
    for (let k = 0; k < count; k++) quickTone(dir, `f${k}.wav`, 300 + k * 10, 0.3);
    await whole({ output: {}, tracks: [{ id: "t", clips: clips(count, (k) => ({ source: `f${k}.wav`, at: k * 0.4 })) }] }, (count - 1) * 0.4 + 0.3, (k) => 300 + k * 10);
  }), 60_000);

  it("forty clips, each crossfaded into the next", onTestedFfmpeg(async () => {
    for (let k = 0; k < 40; k++) quickTone(dir, `f${k}.wav`, 300 + k * 10, 0.4);
    await whole({ output: {}, tracks: [{ id: "t", clips: clips(40, (k) => (k === 0 ? { source: "f0.wav", at: 0 } : { source: `f${k}.wav`, at: "after", crossfade: 0.1 })) }] }, 40 * 0.4 - 39 * 0.1, (k) => 300 + k * 10);
  }), 60_000);

  it("a few lines of one source, and a bed ducked under them that goes on after", onTestedFfmpeg(async () => {
    tone(dir, "line.wav", 500, 1);
    tone(dir, "bed.wav", 200, 12);
    const mix = await whole({ output: {}, tracks: [
      { id: "t", clips: clips(5, (k) => ({ source: "line.wav", at: 0.5 + k * 2 })) },
      { id: "bed", duck: { under: "t", gain: -20, attack: 0.1, release: 0.1 }, clips: [{ id: "b", source: "bed.wav", at: 0 }] },
    ] }, 12, () => 500);
    const bed = (from: number) => toneDb(mix.subarray(from * 48000, (from + 0.1) * 48000), 200);
    expect(bed(8.9)).toBeCloseTo(-32, 0);
    expect(bed(11.5)).toBeCloseTo(-12, 0);
  }), 60_000);

  it("a bed made of forty clips, ducked at its end as at its start", onTestedFfmpeg(async () => {
    tone(dir, "line.wav", 500, 1);
    tone(dir, "piece.wav", 200, 0.5);
    const mix = await whole({ output: {}, tracks: [
      { id: "t", clips: clips(5, (k) => ({ source: "line.wav", at: 1 + k * 4 })) },
      { id: "bed", duck: { under: "t", gain: -20, attack: 0.1, release: 0.1 }, clips: clips(40, (k) => ({ source: "piece.wav", at: k * 0.5 })).map((c) => ({ ...c, id: `b${c.id}` })) },
    ] }, 20, () => 500);
    const bed = (from: number) => toneDb(mix.subarray(from * 48000, (from + 0.1) * 48000), 200);
    for (const line of [1, 9, 17]) expect(bed(line + 0.6), `under the line at ${line} s`).toBeCloseTo(-32, 0);
    for (const between of [3.1, 11.1, 19.1]) expect(bed(between), `at ${between} s`).toBeCloseTo(-12, 0);
  }), 60_000);

  it("leaves the file there was as it was, when a track comes out short under a longer one", onTestedFfmpeg(async () => {
    tone(dir, "line.wav", 500, 1);
    tone(dir, "bed.wav", 200, 20);
    // Half of an mp3 whose header says the whole: four seconds, and two of sound.
    execFileSync("ffmpeg", ["-v", "error", "-i", quickTone(dir, "four.wav", 500, 4), "-c:a", "libmp3lame", "-b:a", "128k", join(dir, "half.mp3")]);
    truncateSync(join(dir, "half.mp3"), Math.floor(statSync(join(dir, "half.mp3")).size / 2));
    writeFileSync(join(dir, "out.wav"), "the edit there was");
    const recipe: Recipe = { output: {}, tracks: [
      { id: "voice", clips: [{ id: "a", source: "line.wav", at: 0 }, { id: "b", source: "half.mp3", at: 5 }] },
      { id: "bed", clips: [{ id: "c", source: "bed.wav", at: 0 }] },
    ] };
    const refused = await render(recipe).catch((error: unknown) => error);
    expect(readFileSync(join(dir, "out.wav")).subarray(0, 40).toString("latin1")).toBe("the edit there was");
    expect(refused).toMatchObject({ code: "short-render", message: expect.stringMatching(/^the track voice came out .* nothing was written/) });
    expect(readdirSync(dir).filter((name) => name.includes("partial"))).toEqual([]);
    // Said where its sound ends, it is made.
    recipe.tracks[0]!.clips[1]!.out = 1.5;
    expect((await render(recipe)).durationSeconds).toBeCloseTo(20, 2);
  }));

  it("allows a render half an hour and four times as long as its recipe, unless it is told", async () => {
    tone(dir, "a.wav", 500, 3);
    const recipe: Recipe = { output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 7 }] }] };
    const timers = vi.spyOn(globalThis, "setTimeout");
    const allowed = async (options: { timeoutMs?: number }) => {
      timers.mockClear();
      await renderRecipe(recipe, { root: dir, output: join(dir, "out.wav"), ...options }).catch(() => undefined);
      return timers.mock.calls.map(([, ms]) => ms ?? 0).filter((ms) => ms >= 20_000);
    };
    try {
      // Before the recipe's length is known, and once it is: ten seconds.
      expect(await allowed({})).toEqual([30 * 60_000, 30 * 60_000 + 4 * 10_000]);
      expect(await allowed({ timeoutMs: 40_000 })).toEqual([40_000]);
    } finally {
      timers.mockRestore();
    }
  });

  it("refuses a time that is none, or longer than a timer can count, and says so", async () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31]) {
      await expect(renderRecipe({ output: {}, tracks: [] }, { root: dir, output: join(dir, "out.wav"), timeoutMs }), String(timeoutMs))
        .rejects.toMatchObject({ code: "bad-recipe", message: `timeoutMs: ${timeoutMs} is not a time a render can be given: more than 0 ms, and at most 2147483647 (24.8 days)` });
    }
  });

  it.skipIf(process.platform === "win32")("ends the FFmpeg it reads as it goes, when the render ends: a scan's, and a join's", async () => {
    tone(dir, "a.wav", 500, 2);
    const still = join(dir, "ffmpeg-stuck");
    const said = join(dir, "pid");
    writeFileSync(still, `#!/bin/sh\necho $$ > "${said}.part"\nmv "${said}.part" "${said}"\nexec sleep 600\n`);
    chmodSync(still, 0o755);
    const until20ms = () => new Promise((resolve) => setTimeout(resolve, 20));
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const placed = (id: string, start: number) => ({ track: "t", clip: id, source: "a.wav", in: 0, out: 1, start, end: start + 1, fadeIn: 0, fadeOut: 0 });
    const before = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = still;
    try {
      for (const [what, read] of [["scan", () => scan(join(dir, "a.wav"))], ["join", () => joinReport(join(dir, "a.wav"), [placed("a", 0), placed("b", 1)], 48000)]] as const) {
        rmSync(said, { force: true });
        const render = new AbortController();
        const reading = until.run(render.signal, read).then(() => "read", () => "refused");
        for (let i = 0; i < 500 && !existsSync(said); i++) await until20ms();
        const pid = Number(readFileSync(said, "utf8"));
        try {
          expect(alive(pid), what).toBe(true);
          render.abort();
          for (let i = 0; i < 250 && alive(pid); i++) await until20ms();
          expect(alive(pid), what).toBe(false);
          expect(await reading, what).toBe("refused");
        } finally {
          if (alive(pid)) process.kill(pid, "SIGKILL");
        }
      }
    } finally {
      if (before === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = before;
    }
  });

  it.skipIf(process.platform === "win32")("ends an FFmpeg that is stuck, and says so", async () => {
    tone(dir, "a.wav", 500, 1);
    const still = join(dir, "ffmpeg-stuck");
    writeFileSync(still, `#!/bin/sh\necho $$ > "${join(dir, "pid")}"\nexec sleep 600\n`);
    chmodSync(still, 0o755);
    const before = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = still;
    try {
      await expect(renderRecipe({ output: {}, tracks: [{ id: "t", clips: [{ id: "a", source: "a.wav", at: 0 }] }] }, { root: dir, output: join(dir, "out.wav"), timeoutMs: 1000 }))
        .rejects.toMatchObject({ code: "ffmpeg-failed", message: expect.stringMatching(/did not end in \d+ s and was stopped: nothing was written\. Run it again; if the machine was busy or the edit is very long, allow it more time/) });
    } finally {
      if (before === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = before;
    }
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    const running = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 50 && running(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(running()).toBe(false);
    expect(existsSync(join(dir, "out.wav"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("is refused, and nothing written, where FFmpeg ends well having made less", onTestedFfmpeg(async () => {
    tone(dir, "a.wav", 500, 3);
    const recipe: Recipe = { output: {}, tracks: [{ id: "t", clips: clips(1, () => ({ source: "a.wav", at: 0 })) }] };
    // FFmpeg, made to stop after a second: of the mix, or of the file made from it.
    const real = spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8", ...BOUND }).stdout.trim();
    const before = process.env.FFMPEG_PATH;
    try {
      for (const [at, said] of [["mix.wav", /^the mix came out 1\.00 s long, and the recipe is 3\.00 s/], ["partial.wav", /^the wav file came out 1\.00 s long/]] as const) {
        const cut = join(dir, "ffmpeg-cut");
        writeFileSync(cut, `#!/bin/sh\nfor last; do :; done\ncase "$last" in *${at}) n=$#; i=1; for a; do shift; [ $i = $n ] && set -- "$@" -t 1; set -- "$@" "$a"; i=$((i+1)); done;; esac\nexec "${real}" "$@"\n`);
        chmodSync(cut, 0o755);
        process.env.FFMPEG_PATH = cut;
        await expect(render(recipe, `${at}.out.wav`)).rejects.toMatchObject({ code: "short-render", message: expect.stringMatching(said) });
        expect(existsSync(join(dir, `${at}.out.wav`))).toBe(false);
        expect(readdirSync(dir).filter((name) => name.includes("partial")), "what was begun is taken away").toEqual([]);
      }
    } finally {
      if (before === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = before;
    }
  }));
});

// A render is audited before it becomes the unit's: the file must be what the
// cut promised. Real renders of tiny cuts, and one renderer that hands back a
// file that is not what it says.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilmError, createFilm, createScene, createShot, editCut, filmUnit, readPointer, renderUnit, shotUnit } from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

/** What is done to the file after the renderer made it, before it answers. */
let spoil: ((output: string) => void) | null = null;

vi.mock("@av/video-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/video-composer")>();
  return {
    ...actual,
    renderCut: async (...args: Parameters<typeof actual.renderCut>) => {
      const result = await actual.renderCut(...args);
      spoil?.(result.output);
      return result;
    },
  };
});

/** The same file, re-encoded through `args`. */
function reencoded(output: string, ...args: string[]): void {
  const other = `${output}.other.mp4`;
  ffmpeg("-i", output, ...args, other);
  renameSync(other, output);
}
const halved = (output: string) => reencoded(output, "-t", "0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac");
const quieter = (output: string) => reencoded(output, "-c:v", "copy", "-af", "volume=-12dB", "-c:a", "aac", "-ar", "48000");

describe.skipIf(!hasFfmpeg)("a render is audited before it becomes the unit's", () => {
  let root: string;
  const film = filmUnit("tide");
  const sky = shotUnit("tide", "010-shore", "010-sky");
  const dark = shotUnit("tide", "010-shore", "020-dark");
  const voice = shotUnit("tide", "010-shore", "030-voice");
  const report = (reportPath: string) => JSON.parse(readFileSync(join(root, reportPath), "utf-8"));
  const failure = async (run: Promise<unknown>) => {
    const error = await run.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FilmError);
    return error as FilmError;
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "film-render-audit-"));
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24, loudness: { integrated: -18, truePeak: -1 } } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    for (const [slug, color] of [["010-sky", "#203050"], ["020-dark", "#000000"]] as const) {
      createShot(root, { film: "tide", scene: "010-shore", slug, title: slug, source: "generated" });
      editCut(root, shotUnit("tide", "010-shore", slug), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color }, duration: 24 } }], { expectedRevision: 0 });
    }
    createShot(root, { film: "tide", scene: "010-shore", slug: "030-voice", title: "A voice", source: "footage" });
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", join(root, "tide/scenes/010-shore/shots/030-voice/assets/video/voice.mp4"));
    editCut(root, voice, [{ op: "add-clip", track: "v1", clip: { id: "take", source: { path: "assets/video/voice.mp4" }, duration: 48 } }], { expectedRevision: 0 });
    // The film here is cut from its own material: what is audited is its render, not what is below it.
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=110:sample_rate=48000:duration=4", join(root, "tide/music/theme.wav"));
    editCut(root, film, [
      { op: "add-clip", track: "v1", clip: { id: "plate", source: { color: "#203050" }, duration: 48 } },
      { op: "add-track", track: { id: "score", kind: "audio", role: "music" } },
      { op: "add-clip", track: "score", clip: { id: "theme", source: { project: "music/theme.wav" }, duration: 48 } },
    ], { expectedRevision: 0 });
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => { spoil = null; });

  it("writes a passed audit in the report of a render that is what its cut promised", async () => {
    const render = await renderUnit(root, sky);
    expect(render.current).toBe(true);
    expect(report(render.reportPath)).toMatchObject({
      audit: { passed: true, checks: ["decode", "streams", "duration"] },
      defects: { measured: true, findings: [] },
    });
    expect(render.warnings).toEqual([]);
  }, 60_000);

  it("holds an episode's cut to the loudness of its series, as a film to its own: one that is not there is not its render", async () => {
    const ref = { channel: "lessons", series: "physics", episode: "tides" };
    const dir = join(root, "lessons/series/physics/episodes/tides");
    for (const folder of ["artifacts", "assets"]) mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, "artifacts/edit-timeline.json"), JSON.stringify({ kind: "EditTimeline", fps: 24, resolution: { width: 160, height: 90 }, profile: { id: "small-160x90", loudness: { integrated: -20, truePeak: -2, range: 11 } } }));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=2", join(dir, "assets/tone.wav"));
    editCut(root, ref, [{ op: "add-clip", track: "v1", clip: { id: "plate", source: { color: "#203050" }, duration: 48 } }, { op: "add-clip", track: "a1", clip: { id: "tone", source: { path: "assets/tone.wav" }, duration: 48 } }]);
    spoil = quieter;
    const error = await failure(renderUnit(root, ref));
    expect([error.code, error.problems.map((p) => p.code)]).toEqual(["render-audit", ["loudness-off"]]);
    expect(readPointer(root, ref, "final")).toBeNull();
    spoil = null;
    expect((await renderUnit(root, ref, { force: true })).current).toBe(true);
  }, 60_000);

  it("reports a defect and still makes the render the unit's", async () => {
    const render = await renderUnit(root, dark);
    expect(render.current).toBe(true);
    expect(readPointer(root, dark, "final")!.renderId).toBe(render.renderId);
    expect(report(render.reportPath).defects.findings).toMatchObject([{ code: "black", start: 0 }]);
    expect(render.warnings.map((w) => [w.code, w.severity])).toEqual([["defect-black", "warning"]]);
  }, 60_000);

  it("ends the audit on the render's signal, keeps nothing of the render and leaves the unit's render where it was", async () => {
    const before = await renderUnit(root, dark);
    const output = join(root, "tide/scenes/010-shore/shots/020-dark/output");
    const kept = readdirSync(output).sort();
    const controller = new AbortController();
    // Cancelled once the file is made: the audit reading it back is what the signal ends.
    spoil = () => controller.abort();
    const error = await failure(renderUnit(root, dark, { force: true, signal: controller.signal }));
    expect(error.code).toBe("cancelled");
    expect(readdirSync(output).sort()).toEqual(kept);
    expect(readPointer(root, dark, "final")!.renderId).toBe(before.renderId);
  });

  it("keeps a render that is not what its cut promised, says why, and leaves the unit's render where it was", async () => {
    const before = readPointer(root, sky, "final")!.renderId;
    spoil = halved;
    const error = await failure(renderUnit(root, sky, { force: true }));
    expect(error.code).toBe("render-audit");
    expect(error.problems.map((p) => p.code)).toEqual(["wrong-duration"]);
    expect(error.message).toMatch(/^the render (final-\d+-[a-f0-9]{8}) of tide\/010-shore\/010-sky failed its audit \(1 finding\) and is not the unit's render: the video lasts 12 frames, not 24 \(± 1\)$/);
    const renderId = /^the render (\S+)/.exec(error.message)![1]!;
    expect(error.problems[0]!.path).toBe(`output/${renderId}.mp4`);
    const output = join(root, "tide/scenes/010-shore/shots/010-sky/output");
    expect(existsSync(join(output, `${renderId}.mp4`))).toBe(true);
    expect(JSON.parse(readFileSync(join(output, `${renderId}.report.json`), "utf-8")).audit).toMatchObject({ passed: false, findings: [{ code: "wrong-duration" }] });
    expect(readPointer(root, sky, "final")!.renderId).toBe(before);
  }, 60_000);

  it("holds a film to its delivery loudness", async () => {
    const render = await renderUnit(root, film);
    expect(render.current).toBe(true);
    expect(report(render.reportPath).audit).toMatchObject({ passed: true, checks: ["decode", "streams", "duration", "loudness"] });

    spoil = quieter;
    const error = await failure(renderUnit(root, film, { force: true }));
    expect(error.code).toBe("render-audit");
    expect(error.problems.map((p) => p.code)).toEqual(["loudness-off"]);
    expect(readPointer(root, film, "final")!.renderId).toBe(render.renderId);
  }, 120_000);

  it("renders a look at three frames of a film with sound, and holds it to no loudness", async () => {
    const before = readPointer(root, film, "final")!.renderId;
    const render = await renderUnit(root, film, { range: { from: 10, to: 13 } });
    expect(render.current).toBe(false);
    expect(report(render.reportPath).audit).toEqual({ passed: true, checks: ["decode", "streams", "duration"] });
    expect(readPointer(root, film, "final")!.renderId).toBe(before);
  }, 60_000);

  it("holds a shot to no loudness: it keeps the level it was mixed at", async () => {
    spoil = quieter;
    const render = await renderUnit(root, voice);
    expect(render.current).toBe(true);
    expect(report(render.reportPath).audit).toEqual({ passed: true, checks: ["decode", "streams", "duration"] });
  }, 60_000);

  it("does not render what is above a unit whose render failed its audit", async () => {
    editCut(root, sky, [{ op: "set-clip", clip: "c", set: { duration: 36 } }]);
    editCut(root, film, [{ op: "add-clip", track: "v1", clip: { id: "sky", source: { unit: "010-shore" }, duration: 12 }, after: "plate" }]);
    const scene = { channel: "tide", series: "010-shore", episode: "_" };
    editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "010-sky", source: { unit: "010-sky" }, duration: 36 } }], { expectedRevision: 0 });
    spoil = halved;
    const before = readPointer(root, film, "final")!.renderId;
    const error = await failure(renderUnit(root, film));
    expect(error.code).toBe("render-audit");
    expect(error.message).toMatch(/of tide\/010-shore\/010-sky failed its audit/);
    expect(readPointer(root, film, "final")!.renderId).toBe(before);
  }, 120_000);
});

import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderEpisode, RenderAuditError } from "../src/episode-render.js";
import { sha256, specEpisode } from "../src/testing.js";

/**
 * A render's defects (black, a held picture, a hole in the sound, clipping)
 * are measured from the file and written in its report. They are reported:
 * no defect, and no failure to measure, keeps a render from becoming current.
 * The render and the audit are faked; the measuring is real, on a file FFmpeg
 * makes here.
 */

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

let deliver: string | null = null;
let findings: { code: string; message: string }[] = [];
/** Ended once the file is made, as a cancel that comes while it is read back. */
let cancelAfterRender: AbortController | null = null;

vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return {
    ...actual,
    renderTimeline: async (options: { timeline: any; outputPath: string }) => {
      mkdirSync(dirname(options.outputPath), { recursive: true });
      if (deliver) copyFileSync(deliver, options.outputPath);
      else writeFileSync(options.outputPath, "fake mp4");
      cancelAfterRender?.abort();
      return {
        path: options.outputPath,
        durationSeconds: options.timeline.durationInFrames / options.timeline.fps,
        sizeBytes: 8,
        hash: sha256("fake mp4"),
        kits: [],
        profile: options.timeline.profile.id,
        loudness: null,
      };
    },
    auditRender: async () => ({ passed: findings.length === 0, checks: ["decode", "streams", "duration"], findings }),
  };
});

vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let clips: string;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
const at = (relative: string) => join(dir(), relative);

/** Two seconds of moving picture, one of black, two more moving; a tone with a two-second hole in it. */
function flawed(file: string): string {
  const picture = (source: string, seconds: number) => ["-f", "lavfi", "-i", `${source}${source.includes("=") ? ":" : "="}s=320x180:r=30:d=${seconds}`];
  const made = spawnSync("ffmpeg", [
    "-v", "error", "-y",
    ...picture("testsrc2", 2), ...picture("color=c=black", 1), ...picture("testsrc2", 2),
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=2",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
    "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0[v];[3][4][5]concat=n=3:v=0:a=1[a]",
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", file,
  ], { encoding: "utf-8" });
  if (made.status !== 0) throw new Error(made.stderr);
  return file;
}

beforeAll(() => { clips = mkdtempSync(join(tmpdir(), "render-defects-clips-")); });
afterAll(() => rmSync(clips, { recursive: true, force: true }));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "render-defects-"));
  specEpisode(dir(), REF);
  deliver = null;
  findings = [];
  cancelAfterRender = null;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("a render drawn elsewhere, on a machine that may be paid for, is kept when it is cancelled as it is read back, and the error says where", async () => {
  const stop = new AbortController();
  const render = async (options: { timeline: any; outputPath: string }) => {
    writeFileSync(options.outputPath, "an hour of a machine");
    stop.abort();
    return { path: options.outputPath, durationSeconds: 1, sizeBytes: 8, hash: sha256("x"), kits: [], profile: options.timeline.profile.id, loudness: null };
  };
  const error = await renderEpisode(dir(), { episodeRef: REF, render: render as never, signal: stop.signal }).then(() => null, (e: Error) => e);
  const kept = /output\/\S+\.mp4 is kept at (\S+)/.exec(error!.message)?.[1];
  expect(readFileSync(kept!, "utf-8")).toBe("an hour of a machine");
  expect(existsSync(at("output"))).toBe(false);
});

describe("renderEpisode reports the defects of the file it rendered", () => {
  it.skipIf(!hasFfmpeg)("writes them in the report with their times, and the render still becomes current", async () => {
    deliver = flawed(join(clips, "flawed.mp4"));
    const render = await renderEpisode(dir(), { episodeRef: REF });
    const report = JSON.parse(readFileSync(render.reportPath, "utf-8"));
    expect(report.audit).toEqual({ passed: true, checks: ["decode", "streams", "duration"] });
    expect(report.defects.measured).toBe(true);
    const of = (code: string) => report.defects.findings.filter((f: { code: string }) => f.code === code);
    expect(of("black")).toHaveLength(1);
    expect(of("black")[0].start).toBeCloseTo(2, 1);
    expect(of("black")[0].message).toMatch(/^the picture is black for 1(\.\d+)? s from 0:02\.0$/);
    expect(of("silence")).toHaveLength(1);
    expect(of("silence")[0].start).toBeCloseTo(1.5, 1);
    expect(of("silence")[0].end).toBeCloseTo(3.5, 1);
    expect(render.defects).toEqual(report.defects);
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(render.renderId);
  });

  it("says so when they could not be measured, and the render still becomes current", async () => {
    const render = await renderEpisode(dir(), { episodeRef: REF });
    const report = JSON.parse(readFileSync(render.reportPath, "utf-8"));
    expect(report.defects.measured).toBe(false);
    expect(typeof report.defects.error).toBe("string");
    expect(report.defects.error.length).toBeGreaterThan(0);
    expect(render.audit.passed).toBe(true);
    expect(render.defects).toEqual(report.defects);
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(render.renderId);
  });

  it.skipIf(!hasFfmpeg)("keeps them in the report of a render that failed its audit, and adds nothing to why it failed", async () => {
    deliver = flawed(join(clips, "flawed-again.mp4"));
    findings = [{ code: "loudness-off", message: "the loudness is -30 LUFS, not -14" }];
    const error = (await renderEpisode(dir(), { episodeRef: REF }).catch((e: unknown) => e)) as RenderAuditError;
    expect(error).toBeInstanceOf(RenderAuditError);
    expect(error.problems.map((p) => p.code)).toEqual(["loudness-off"]);
    const report = JSON.parse(readFileSync(at(`output/${error.renderId}.report.json`), "utf-8"));
    expect(report.defects.measured).toBe(true);
    expect(report.defects.findings.map((f: { code: string }) => f.code)).toContain("black");
  });

  it.skipIf(!hasFfmpeg)("ends its measures on the render's signal, keeps nothing and moves nothing", async () => {
    deliver = flawed(join(clips, "flawed-cancelled.mp4"));
    cancelAfterRender = new AbortController();
    const error = (await renderEpisode(dir(), { episodeRef: REF, signal: cancelAfterRender.signal }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/cancelled/);
    expect(existsSync(at("output"))).toBe(false);
  });
});

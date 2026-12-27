import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RENDER_CACHE_KINDS } from "@studio/contracts/src/engine-records.mjs";
import { renderEpisode, RenderAuditError } from "../src/episode-render.js";
import { sha256, specEpisode } from "../src/testing.js";

/**
 * Only an audited render becomes current (avg-3th.3). The render and the
 * audit are faked; @av/remotion-composer audits real files in its own tests.
 */

let findings: { code: string; message: string }[] = [];
let expectation: unknown = null;
let auditCrash: Error | null = null;
let rendered = 0;

vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return {
    ...actual,
    renderTimeline: async (options: { timeline: any; outputPath: string }) => {
      rendered++;
      mkdirSync(dirname(options.outputPath), { recursive: true });
      writeFileSync(options.outputPath, "fake mp4");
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
    auditRender: async (_file: string, expect: unknown) => {
      expectation = expect;
      if (auditCrash) throw auditCrash;
      return { passed: findings.length === 0, checks: ["decode", "streams", "duration"], findings };
    },
  };
});

// The sheet-review gate has its own tests (sheet-review.test.ts).
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
const at = (relative: string) => join(dir(), relative);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "render-audit-"));
  specEpisode(dir(), REF);
  findings = [];
  expectation = null;
  auditCrash = null;
  rendered = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("renderEpisode audits the file before it becomes current", () => {
  it("records a passed audit in the report and moves current.json", async () => {
    const render = await renderEpisode(dir(), { episodeRef: REF });
    expect(render.audit.passed).toBe(true);
    const report = JSON.parse(readFileSync(render.reportPath, "utf-8"));
    expect(report.audit).toEqual({ passed: true, checks: ["decode", "streams", "duration"] });
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(render.renderId);
  });

  it("audits against what the timeline promised", async () => {
    await renderEpisode(dir(), { episodeRef: REF });
    const timeline = JSON.parse(readFileSync(at("artifacts/edit-timeline.json"), "utf-8"));
    expect(expectation).toMatchObject({
      width: timeline.resolution.width,
      height: timeline.resolution.height,
      fps: timeline.fps,
      durationInFrames: timeline.durationInFrames,
      loop: false,
    });
  });

  it("keeps a failed render to be looked at, leaves current.json where it was, and says why", async () => {
    const first = await renderEpisode(dir(), { episodeRef: REF });
    findings = [{ code: "loudness-off", message: "the loudness is -30 LUFS, not -14" }];
    const error = await renderEpisode(dir(), { episodeRef: REF, label: "second" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenderAuditError);
    const audit = error as RenderAuditError;
    expect(audit.code).toBe("render-audit");
    expect(audit.problems).toEqual([{ code: "loudness-off", message: "the loudness is -30 LUFS, not -14", path: `output/${audit.renderId}.mp4` }]);
    expect(existsSync(at(`output/${audit.renderId}.mp4`))).toBe(true);
    expect(existsSync(at(`output/${audit.renderId}.timeline.json`))).toBe(true);
    const report = JSON.parse(readFileSync(at(`output/${audit.renderId}.report.json`), "utf-8"));
    expect(report.audit).toEqual({ passed: false, checks: ["decode", "streams", "duration"], findings });
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(first.renderId);
    expect(audit.message).toBe(`the render ${audit.renderId} failed its audit (1 finding), so it did not become current`);
  });

  it("keeps the render and says so when the audit cannot run, and never makes it current", async () => {
    const first = await renderEpisode(dir(), { episodeRef: REF });
    auditCrash = new Error("spawn ffmpeg ENOENT");
    const error = (await renderEpisode(dir(), { episodeRef: REF, label: "second" }).catch((e: unknown) => e)) as RenderAuditError;
    expect(error).toBeInstanceOf(RenderAuditError);
    expect(error.problems).toEqual([{ code: "audit-unavailable", message: "the audit could not run: spawn ffmpeg ENOENT", path: `output/${error.renderId}.mp4` }]);
    const report = JSON.parse(readFileSync(at(`output/${error.renderId}.report.json`), "utf-8"));
    expect(report.audit).toEqual({ passed: false, error: "spawn ffmpeg ENOENT" });
    expect(existsSync(at(`output/${error.renderId}.timeline.json`))).toBe(true);
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(first.renderId);
  });
});

describe("renderEpisode renders through the renderer it is given", () => {
  it("hands it what renderTimeline would get and keeps naming, report and audit here", async () => {
    const seen: any[] = [];
    const render = await renderEpisode(dir(), {
      episodeRef: REF,
      render: async (options) => {
        seen.push(options);
        writeFileSync(options.outputPath, "remote mp4");
        options.onProgress?.(0.5);
        const timeline = options.timeline as any;
        return {
          path: "/elsewhere/out.mp4",
          durationSeconds: timeline.durationInFrames / timeline.fps,
          sizeBytes: 10,
          hash: sha256("remote mp4"),
          kits: [],
          profile: timeline.profile.id,
          loudness: null,
        };
      },
      onProgress: () => undefined,
    });
    expect(rendered).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0].assetRoot).toBe(dir());
    // In the episode's .making/, gone once the render is in place.
    expect(seen[0].outputPath).toMatch(new RegExp(`^${dir()}/\\.making/[^/]+/${render.renderId}\\.mp4$`));
    expect(existsSync(dirname(seen[0].outputPath))).toBe(false);
    expect(seen[0].cacheDir).toBe(join(dir(), ".cache", "remotion"));
    expect(Array.isArray(seen[0].kits)).toBe(true);
    expect(render.result.path).toBe(render.outputPath);
    expect(readFileSync(render.outputPath, "utf-8")).toBe("remote mp4");
    expect(JSON.parse(readFileSync(render.reportPath, "utf-8")).render.path).toBe(`${render.renderId}.mp4`);
    expect(JSON.parse(readFileSync(at("output/current.json"), "utf-8")).renderId).toBe(render.renderId);
  });
});

it("draws nothing into a render cache that is a link, wherever it leads, and says so before it is asked to draw", async () => {
  const outside = `${dir()}-outside`;
  try {
    for (const names of [[".cache"], [".cache", "remotion"], ...["segments", "video", "audio", "loudness", "stills"].map((kind) => [".cache", "remotion", kind])]) {
      rmSync(at(".cache"), { recursive: true, force: true });
      mkdirSync(outside, { recursive: true });
      mkdirSync(at(join(...names.slice(0, -1), ".")), { recursive: true });
      symlinkSync(outside, at(join(...names)), "junction");
      const drawn: unknown[] = [];
      for (const work of [
        () => renderEpisode(dir(), { episodeRef: REF }),
        () => renderEpisode(dir(), { episodeRef: REF, render: async (options) => { drawn.push(options); throw new Error("drawn"); } }),
      ]) {
        const refused = await work().then(() => null, (error: Error & { code?: string }) => error);
        expect([refused?.code, refused?.message], names.join("/")).toEqual(["ENGINE_FOLDER", expect.stringMatching(new RegExp(`^${names.join("/")} is not a folder of its own`))]);
      }
      expect([drawn, rendered, readdirSync(outside), existsSync(at("output"))]).toEqual([[], 0, [], false]);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

it("puts nothing in place when a folder of the cache became a link while it was drawn, and says which", async () => {
  const outside = `${dir()}-outside`;
  mkdirSync(outside, { recursive: true });
  try {
    for (const place of [".cache", ".cache/remotion", ".cache/remotion/video"]) {
      const refused = await renderEpisode(dir(), {
        episodeRef: REF,
        render: async (options) => {
          writeFileSync(options.outputPath, "drawn");
          rmSync(at(".cache"), { recursive: true, force: true });
          mkdirSync(at(join(place, "..")), { recursive: true });
          symlinkSync(outside, at(place), "junction");
          return { path: options.outputPath, durationSeconds: 1, sizeBytes: 5, hash: sha256("drawn"), kits: [], profile: "x", loudness: null };
        },
      }).then(() => null, (error: Error & { code?: string }) => error);
      expect([refused?.code, refused?.message]).toEqual(["ENGINE_FOLDER", expect.stringMatching(new RegExp(`^${place} became a link, or a file, while it was drawn`))]);
      expect(existsSync(at("output"))).toBe(false);
      // It may have been drawn on a machine that is paid for: it is kept aside, and where is said.
      expect(readFileSync(/ is kept at (.+)$/.exec(refused!.message)![1]!, "utf-8")).toBe("drawn");
      rmSync(at(".cache"), { recursive: true, force: true });
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

it("the engine's record of what is kept of a render names every folder the composer keeps something in", () => {
  const composer = join(import.meta.dirname, "..", "..", "..", "packages", "remotion-composer", "src");
  const kept = readdirSync(composer).filter((name) => name.endsWith(".ts")).flatMap((name) => [...readFileSync(join(composer, name), "utf-8").matchAll(/\b(?:options\.)?cacheDir!?, '([a-z-]+)'/g)].map(([, kind]) => kind));
  expect([...new Set(kept)].sort()).toEqual([...RENDER_CACHE_KINDS].sort());
});

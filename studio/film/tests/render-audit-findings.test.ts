// What a render's audit holds it to and what it only says, decided from what
// was measured. The measuring is faked here; render-audit.test.ts audits real
// renders.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderCutResult } from "@av/video-composer";
import { auditCutRender } from "../src/render-audit.js";

let delivery: { checks: string[]; findings: { code: string; message: string; part?: string }[]; loudness: { integrated: number | null; truePeak: number | null } | null } | Error;
let defects: Record<string, unknown> | Error;
let expected: any = null;
let signals: { audit?: AbortSignal; defects?: AbortSignal } = {};

vi.mock("@av/media-measure", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/media-measure")>();
  return {
    ...actual,
    auditDelivery: async (_file: string, expect: unknown, options: { signal?: AbortSignal } = {}) => {
      expected = expect;
      signals.audit = options.signal;
      if (delivery instanceof Error) throw delivery;
      return { passed: delivery.findings.length === 0, frames: 48, ...delivery };
    },
    measureDefects: async (_file: string, options: { signal?: AbortSignal } = {}) => {
      signals.defects = options.signal;
      if (defects instanceof Error) throw defects;
      return defects;
    },
  };
});

const CLEAN = { measured: { duration: 2, video: true, audio: true }, thresholds: {}, black: [], frozen: [], silence: [], clipping: { samples: 0, runs: [], truncated: false } };
const rendered = (over: Partial<RenderCutResult> = {}): RenderCutResult => ({
  output: "/out.mp4", mix: null, quality: "final", width: 160, height: 90, fps: 24, frames: 48, durationSeconds: 2, size: 1, sha256: "x",
  hasAudio: true,
  loudness: { target: { integrated: -18, truePeak: -1 }, before: null, after: null, gainDb: 0, limited: false },
  work: { pictureChunks: 1, pictureReused: 0, soundChunks: 1, soundReused: 0 }, inputs: [], warnings: [], elapsedMs: 1,
  ...over,
});

beforeEach(() => {
  delivery = { checks: ["decode", "streams", "duration", "loudness"], findings: [], loudness: { integrated: -18, truePeak: -3 } };
  defects = CLEAN;
  expected = null;
  signals = {};
});

describe("auditCutRender", () => {
  it("holds every render to its size, frame rate, frames and streams, and only a film to a loudness", async () => {
    await auditCutRender("/out.mp4", rendered(), "film");
    expect(expected).toEqual({ width: 160, height: 90, fps: 24, frames: 48, audio: {}, loudness: { integrated: -18, truePeak: -1 } });
    await auditCutRender("/out.mp4", rendered(), "shot");
    expect(expected).toEqual({ width: 160, height: 90, fps: 24, frames: 48, audio: {} });
    await auditCutRender("/out.mp4", rendered(), "scene");
    expect(expected.loudness).toBeUndefined();
    await auditCutRender("/out.mp4", rendered({ hasAudio: false, loudness: null }), "film");
    expect(expected).toEqual({ width: 160, height: 90, fps: 24, frames: 48, audio: false });
    await auditCutRender("/out.mp4", rendered({ loudness: { target: null, before: null, after: null, gainDb: 0, limited: false } }), "film");
    expect(expected.loudness).toBeUndefined();
  });

  it("holds a look at part of a film, and a film too short to have a level, to no loudness", async () => {
    // A range is a look at an edit: it may be three frames, or a stretch where nothing sounds.
    const range = await auditCutRender("/out.mp4", rendered({ frames: 3, durationSeconds: 0.125 }), "film", { range: true });
    expect(expected).toEqual({ width: 160, height: 90, fps: 24, frames: 3, audio: {} });
    expect(range.warnings).toEqual([]);
    // Integrated loudness is measured over blocks of 400 ms: a film shorter than one has none, and is not called silent.
    const short = await auditCutRender("/out.mp4", rendered({ frames: 9, durationSeconds: 0.375 }), "film");
    expect(expected).toEqual({ width: 160, height: 90, fps: 24, frames: 9, audio: {} });
    expect(short.blocking).toEqual([]);
    expect(short.warnings).toEqual([{ code: "loudness-not-held", path: "$", severity: "warning",
      message: "the film lasts 0.375 s, under the 0.4 s a loudness is measured over: it is held to no level" }]);
    // At 400 ms it is held again.
    await auditCutRender("/out.mp4", rendered({ frames: 10, durationSeconds: 10 / 24 }), "film");
    expect(expected.loudness).toEqual({ integrated: -18, truePeak: -1 });
  });

  it("passes a render with nothing found, and says nothing", async () => {
    const audited = await auditCutRender("/out.mp4", rendered(), "film");
    expect(audited.audit).toEqual({ passed: true, checks: ["decode", "streams", "duration", "loudness"] });
    expect(audited.defects).toEqual({ measured: true, findings: [] });
    expect(audited.blocking).toEqual([]);
    expect(audited.warnings).toEqual([]);
  });

  it("blocks on a file that is not what was promised", async () => {
    for (const code of ["decode-errors", "wrong-video", "wrong-audio", "wrong-duration"]) {
      (delivery as any).findings = [{ code, message: `${code} it is` }];
      const audited = await auditCutRender("/out.mp4", rendered(), "shot");
      expect(audited.blocking, code).toEqual([{ code, message: `${code} it is` }]);
      expect(audited.audit, code).toMatchObject({ passed: false, findings: [{ code, message: `${code} it is` }] });
    }
  });

  it("blocks a film on a level off its target or on silence, and only reports a true peak over its ceiling", async () => {
    for (const part of ["integrated", "integrated-and-true-peak", "silent"]) {
      (delivery as any).findings = [{ code: "loudness-off", part, message: "the loudness is off" }];
      const audited = await auditCutRender("/out.mp4", rendered(), "film");
      expect(audited.blocking.map((f) => f.code), part).toEqual(["loudness-off"]);
      expect(audited.audit.passed, part).toBe(false);
    }
    delivery = { checks: ["decode", "streams", "duration", "loudness"], findings: [{ code: "loudness-off", part: "true-peak", message: "the loudness is -18 LUFS with a true peak of 0.4 dBTP" }], loudness: { integrated: -18, truePeak: 0.4 } };
    const audited = await auditCutRender("/out.mp4", rendered(), "film");
    expect(audited.blocking).toEqual([]);
    expect(audited.audit).toMatchObject({ passed: true, reported: [{ code: "loudness-off", part: "true-peak" }] });
    expect(audited.warnings).toEqual([{
      code: "true-peak-over", path: "$", severity: "warning",
      message: "the true peak is 0.4 dBTP, over the ceiling of -1 dBTP; the level, -18 LUFS, is on its target",
    }]);
  });

  it("says a true peak over its ceiling once: as the renderer said it, with why", async () => {
    delivery = { checks: ["decode", "streams", "duration", "loudness"], findings: [{ code: "loudness-off", part: "true-peak", message: "the loudness is -18 LUFS with a true peak of 0.4 dBTP" }], loudness: { integrated: -18, truePeak: 0.4 } };
    const said = { code: "true-peak-over", path: "$", severity: "warning" as const, message: "the renderer's own, with why" };
    const audited = await auditCutRender("/out.mp4", rendered({ warnings: [said] }), "film");
    expect(audited.warnings).toEqual([]);
    expect(audited.audit).toMatchObject({ passed: true, reported: [{ code: "loudness-off", part: "true-peak" }] });
  });

  it("does not say the limiter held the peaks of a film that is off its level and over its ceiling", async () => {
    (delivery as any).findings = [{ code: "loudness-off", part: "integrated-and-true-peak", message: "the loudness is -20 LUFS with a true peak of 0 dBTP" }];
    const limited = rendered({ loudness: { target: { integrated: -18, truePeak: -1 }, before: null, after: null, gainDb: 6, limited: true } });
    expect((await auditCutRender("/out.mp4", limited, "film")).blocking[0]!.message)
      .toBe("the loudness is -20 LUFS with a true peak of 0 dBTP: the mix's peaks do not let it reach this level under this ceiling, so tame the peaks in the mix or lower the film's loudness");
  });

  it("says the same of an episode's cut: its peak once, with why, and its level by its own name", async () => {
    const over = { code: "loudness-off", part: "true-peak", message: "the loudness is -18 LUFS with a true peak of 0.4 dBTP" };
    delivery = { checks: ["decode", "streams", "duration", "loudness"], findings: [over], loudness: { integrated: -18, truePeak: 0.4 } };
    const said = { code: "true-peak-over", path: "$", severity: "warning" as const, message: "the renderer's own, with why" };
    const passed = await auditCutRender("/out.mp4", rendered({ warnings: [said] }), "episode");
    expect(passed).toMatchObject({ blocking: [], warnings: [], audit: { passed: true, reported: [{ part: "true-peak" }] } });
    const limited = rendered({ loudness: { target: { integrated: -18, truePeak: -1 }, before: null, after: null, gainDb: 6, limited: true } });
    for (const [part, why] of [
      ["integrated-and-true-peak", "the mix's peaks do not let it reach this level under this ceiling, so tame the peaks in the mix or lower the episode's loudness"],
      ["integrated", "the limiter held the mix's peaks under the ceiling and the level came down with them, so tame the peaks in the mix or lower the episode's loudness"],
    ]) {
      (delivery as any).findings = [{ code: "loudness-off", part, message: "off" }];
      expect((await auditCutRender("/out.mp4", limited, "episode")).blocking, part).toEqual([{ code: "loudness-off", message: `off: ${why}` }]);
    }
  });

  it("says what to do when the limiter is why the level is off", async () => {
    (delivery as any).findings = [{ code: "loudness-off", part: "integrated", message: "the loudness is -20 LUFS with a true peak of -1.2 dBTP, not -18 ± 1 LUFS under -1 dBTP" }];
    const limited = rendered({ loudness: { target: { integrated: -18, truePeak: -1 }, before: null, after: null, gainDb: 6, limited: true } });
    const audited = await auditCutRender("/out.mp4", limited, "film");
    expect(audited.blocking).toEqual([{
      code: "loudness-off",
      message: "the loudness is -20 LUFS with a true peak of -1.2 dBTP, not -18 ± 1 LUFS under -1 dBTP: the limiter held the mix's peaks under the ceiling and the level came down with them, so tame the peaks in the mix or lower the film's loudness",
    }]);
    // The report keeps the finding as it was measured.
    expect((audited.audit as { findings: { message: string }[] }).findings[0]!.message).toBe("the loudness is -20 LUFS with a true peak of -1.2 dBTP, not -18 ± 1 LUFS under -1 dBTP");
  });

  it("hands the render's signal to both measures, so a cancelled render ends their FFmpeg", async () => {
    const controller = new AbortController();
    await auditCutRender("/out.mp4", rendered(), "film", { signal: controller.signal });
    expect(signals.audit).toBe(controller.signal);
    expect(signals.defects).toBe(controller.signal);
  });

  it("blocks when the audit cannot run, and says why", async () => {
    delivery = new Error("spawn ffmpeg ENOENT");
    const audited = await auditCutRender("/out.mp4", rendered(), "shot");
    expect(audited.audit).toEqual({ passed: false, error: "spawn ffmpeg ENOENT" });
    expect(audited.blocking).toEqual([{ code: "audit-unavailable", message: "the audit could not run: spawn ffmpeg ENOENT" }]);
  });

  it("reports defects, and not being able to measure them, without blocking", async () => {
    defects = { ...CLEAN, black: [{ start: 0, end: 1, duration: 1 }], silence: [{ start: 3, end: 5, duration: 2 }] };
    const found = await auditCutRender("/out.mp4", rendered(), "shot");
    expect(found.blocking).toEqual([]);
    expect(found.audit.passed).toBe(true);
    expect(found.defects).toMatchObject({ measured: true, findings: [{ code: "black", start: 0, end: 1 }, { code: "silence", start: 3, end: 5 }] });
    expect(found.warnings).toEqual([
      { code: "defect-black", path: "$", severity: "warning", message: "the picture is black for 1 s from 0:00.0" },
      { code: "defect-silence", path: "$", severity: "warning", message: "the sound is silent for 2 s from 0:03.0" },
    ]);

    defects = new Error("ffmpeg could not read /out.mp4");
    const unmeasured = await auditCutRender("/out.mp4", rendered(), "shot");
    expect(unmeasured.blocking).toEqual([]);
    expect(unmeasured.defects).toEqual({ measured: false, error: "ffmpeg could not read /out.mp4" });
    expect(unmeasured.warnings).toEqual([{ code: "defects-not-measured", path: "$", severity: "warning", message: "the render's defects could not be measured: ffmpeg could not read /out.mp4" }]);
  });

  it("says the first defects and how many more the report holds", async () => {
    defects = { ...CLEAN, black: Array.from({ length: 12 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, duration: 1 })) };
    const audited = await auditCutRender("/out.mp4", rendered(), "shot");
    expect((audited.defects as { findings: unknown[] }).findings).toHaveLength(12);
    expect(audited.warnings).toHaveLength(9);
    expect(audited.warnings[8]).toEqual({ code: "defects-more", path: "$", severity: "warning", message: "4 more defects are in the render's report" });
  });
});

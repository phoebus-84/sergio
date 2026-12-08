import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderEpisode } from "../src/episode-render.js";
import { ProvenanceError, provenanceBeforeRender } from "../src/render-provenance.js";
import { sha256, specEpisode } from "../src/testing.js";

/**
 * A render is held to its archive media's records, by the operator's mode.
 * The render and the audit are faked, as in render-audit.test.ts.
 */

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
        path: options.outputPath, durationSeconds: options.timeline.durationInFrames / options.timeline.fps, sizeBytes: 8,
        hash: sha256("fake mp4"), kits: [], profile: options.timeline.profile.id, loudness: null,
      };
    },
    auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }),
  };
});
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
/** A record no archive wrote: what is left when a file's record is edited or replaced by hand. */
const breakRecord = () => {
  mkdirSync(join(dir(), "assets", "images"), { recursive: true });
  writeFileSync(join(dir(), "assets", "images", "wave.source.json"), "{}");
};
const free = () => writeFileSync(join(root, REF.channel, "series", REF.series, "settings.yaml"), "agent:\n  mode: free\n");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "render-provenance-"));
  specEpisode(dir(), REF);
  rendered = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("provenanceBeforeRender", () => {
  it("says nothing of an episode whose records hold, or that has none", () => {
    expect(provenanceBeforeRender(dir())).toEqual([]);
  });
  it("refuses in guarded mode, naming the file", () => {
    breakRecord();
    expect(() => provenanceBeforeRender(dir())).toThrow(ProvenanceError);
    expect(() => provenanceBeforeRender(dir())).toThrow(/assets\/images\/wave\.source\.json/);
  });
  it("reports in free mode", () => {
    breakRecord();
    free();
    expect(provenanceBeforeRender(dir())).toEqual([expect.stringMatching(/^archive media: assets\/images\/wave\.source\.json: /)]);
  });
});

describe("renderEpisode", () => {
  it("does not render an episode whose archive media no longer match their records", async () => {
    breakRecord();
    await expect(renderEpisode(dir(), { episodeRef: REF })).rejects.toThrow(ProvenanceError);
    expect(rendered).toBe(0);
    expect(existsSync(join(dir(), "output", "current.json"))).toBe(false);
  });

  it("renders it in free mode, with the problem in the warnings and in the report", async () => {
    breakRecord();
    free();
    const render = await renderEpisode(dir(), { episodeRef: REF });
    expect(rendered).toBe(1);
    expect(render.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^archive media: assets\/images\/wave\.source\.json/)]));
    const report = JSON.parse(readFileSync(render.reportPath, "utf-8"));
    expect(report.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^archive media: /)]));
  });

  it("renders an episode whose records hold as before", async () => {
    const render = await renderEpisode(dir(), { episodeRef: REF });
    expect(render.warnings.filter((w) => w.startsWith("archive media"))).toEqual([]);
  });
});

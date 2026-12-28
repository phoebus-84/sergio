import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CACHE_MARK_PATH, isCacheMarked, MARKED_FOLDERS } from "@studio/contracts/src/cache-mark.mjs";
import { validateEpisodeSections } from "@studio/contracts/src/episode-sections.mjs";
import { makeLayoutSheet } from "../src/layout-sheet.js";
import { renderEpisode, writeEditTimeline } from "../src/episode-render.js";
import { readSections, renderSections } from "../src/sections.js";
import { sha256 } from "../src/testing.js";
import { fakeSegments, filesBelow } from "./fake-segments.js";
import { dirOf, REF, sectioned } from "./sectioned.js";

/**
 * What an engine that did not keep others out of these folders has left there
 * is not believed (ADR-0117): a library as such a one leaves it has the
 * folders, a `.locks/`, and no mark. The composer is faked, and says what it
 * finds; that it would take it is in sections.e2e.test.ts.
 */

vi.setConfig({ testTimeout: 60_000 });
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

/** What was in the folder of the cache as the composer was asked, each time; then it keeps something of its own there. */
const found: string[][] = [];
const drawnInto = (cacheDir: string) => {
  found.push(Object.keys(filesBelow(cacheDir)).sort());
  mkdirSync(join(cacheDir, "video"), { recursive: true });
  writeFileSync(join(cacheDir, "video", `drawn-${found.length}.mp4`), "drawn");
};
vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return {
    ...actual,
    auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }),
    renderTimeline: async (options: any) => {
      drawnInto(options.cacheDir);
      writeFileSync(options.outputPath, "fake mp4");
      return { path: options.outputPath, durationSeconds: 1, sizeBytes: 8, hash: sha256("fake mp4"), kits: [], profile: options.timeline.profile.id, loudness: null };
    },
    renderLayoutSheet: async (options: any) => {
      drawnInto(options.cacheDir);
      mkdirSync(options.outDir, { recursive: true });
      writeFileSync(join(options.outDir, "sheet.jpg"), "sheet");
      return { frames: [], sheet: { path: join(options.outDir, "sheet.jpg"), hash: sha256("sheet"), columns: 1, rows: 1, width: 1, height: 1 }, kits: actual.timelineKits(options.timeline)! };
    },
  };
});

let root: string;
const at = (...names: string[]) => join(dirOf(root), ...names);
const CACHES = MARKED_FOLDERS.filter((folder) => folder.startsWith(".cache/"));
/** An entry of each kind in each cache, whole and with the record of its bytes, as nothing tells it from the engine's. */
const plant = () => {
  for (const folder of CACHES) {
    mkdirSync(at(folder), { recursive: true });
    writeFileSync(at(folder, `${"a".repeat(64)}.mp4`), "planted");
    writeFileSync(at(folder, `${"a".repeat(64)}.json`), JSON.stringify({ hash: sha256("planted") }));
  }
  mkdirSync(at(".locks"), { recursive: true });
};
/** All of the unit but the locks, with its bytes. */
const all = () => Object.fromEntries(Object.entries(filesBelow(at())).filter(([name]) => !name.startsWith(".locks")));

beforeEach(async () => {
  found.length = 0;
  root = await sectioned();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("in an episode with no mark", () => {
  it("a render takes nothing that is kept there, of any kind, and the next takes what that one kept", async () => {
    plant();
    await renderEpisode(dirOf(root), { episodeRef: REF });
    expect(found).toEqual([[]]);
    expect(CACHES.map((folder) => (existsSync(at(folder)) ? readdirSync(at(folder)) : []).filter((name) => name.startsWith("aaaa")))).toEqual(CACHES.map(() => []));
    expect(await isCacheMarked(dirOf(root))).toBe(true);
    await renderEpisode(dirOf(root), { episodeRef: REF });
    expect(found[1]).toEqual(["video/drawn-1.mp4"]);
  });

  it("nor does a layout sheet", async () => {
    plant();
    await makeLayoutSheet(dirOf(root), { episodeRef: REF });
    await renderEpisode(dirOf(root), { episodeRef: REF });
    expect(found).toEqual([[], ["video/drawn-1.mp4"]]);
  });

  it("two renders at once empty it once: what the first kept is not taken from it", async () => {
    plant();
    writeEditTimeline(dirOf(root), { episodeRef: REF });
    await Promise.all([renderEpisode(dirOf(root), { episodeRef: REF, label: "one" }), renderEpisode(dirOf(root), { episodeRef: REF, label: "two" })]);
    expect(found.flat().filter((name) => name.includes("aaaa"))).toEqual([]);
    expect(readdirSync(at(".cache", "remotion", "video")).sort()).toEqual(["drawn-1.mp4", "drawn-2.mp4"]);
  });

  it("no section is told by its record: it is not known what its file was made from, and reading takes nothing away; they are drawn again, once", async () => {
    const drawer = fakeSegments();
    const draw = () => renderSections(dirOf(root), { episodeRef: REF, env: {}, open: drawer.open });
    await draw();
    const states = async () => {
      const read = await readSections(dirOf(root), { episodeRef: REF });
      expect(validateEpisodeSections("EpisodeSections", read)).toEqual([]);
      return read.sections.map(({ state, reasons }) => [state, reasons.map(({ code }) => code)]);
    };
    expect(await states()).toEqual([["current", []], ["current", []], ["current", []]]);
    rmSync(at(CACHE_MARK_PATH));
    plant();
    const before = all();
    expect(await states()).toEqual([["stale", ["record"]], ["stale", ["record"]], ["stale", ["record"]]]);
    rmSync(at("output", "sections", "cup.mp4"));
    expect((await states())[1]).toEqual(["missing", ["not-rendered"]]);
    delete before["output/sections/cup.mp4"];
    expect(all()).toEqual(before);
    let seen: string[] | null = null;
    const again = fakeSegments(({ cacheDir }) => { seen ??= Object.keys(filesBelow(cacheDir)).filter((name) => name.includes("aaaa")); });
    expect((await renderSections(dirOf(root), { episodeRef: REF, env: {}, open: again.open })).rendered.map(({ id }) => id)).toEqual(["opening", "cup", "cat"]);
    expect(seen).toEqual([]);
    expect(await states()).toEqual([["current", []], ["current", []], ["current", []]]);
    expect((await draw()).kept).toEqual(["opening", "cup", "cat"]);
  });

  it.each([".cache/remotion-sections", ".cut/sections"])("a render does not vouch for %s while it is a link: put back, what is there is not taken", async (place) => {
    await renderSections(dirOf(root), { episodeRef: REF, env: {}, open: fakeSegments().open });
    rmSync(at(CACHE_MARK_PATH));
    plant();
    const aside = join(root, "aside");
    renameSync(at(place), aside);
    symlinkSync(aside, at(place), "junction");
    await expect(renderEpisode(dirOf(root), { episodeRef: REF })).rejects.toMatchObject({ code: "ENGINE_FOLDER", message: expect.stringMatching(new RegExp(`^${place} is not a folder of its own.*on the disk`)) });
    expect([found, await isCacheMarked(dirOf(root))]).toEqual([[], false]);
    rmSync(at(place));
    renameSync(aside, at(place));
    expect((await readSections(dirOf(root), { episodeRef: REF })).sections.map(({ state }) => state)).toEqual(["stale", "stale", "stale"]);
    let seen: string[] | null = null;
    const again = fakeSegments(({ cacheDir }) => { seen ??= Object.keys(filesBelow(cacheDir)).filter((name) => name.includes("aaaa")); });
    expect((await renderSections(dirOf(root), { episodeRef: REF, env: {}, open: again.open })).rendered).toHaveLength(3);
    expect(seen).toEqual([]);
  });

  it("a section never rendered, whose record is there with its file, is not said to be current by them", async () => {
    // Rendered in a library of its own, and brought in with what was recorded of it.
    const other = await sectioned();
    try {
      await renderSections(dirOf(other), { episodeRef: REF, env: {}, open: fakeSegments().open });
      for (const folder of [".cut/sections", "output/sections"]) {
        mkdirSync(dirname(at(folder)), { recursive: true });
        cpSync(join(dirOf(other), folder), at(folder), { recursive: true });
      }
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
    const { sections } = await readSections(dirOf(root), { episodeRef: REF });
    expect(sections.map(({ state, file }) => [state, file!.madeAt, file!.by, file!.frames])).toEqual([["stale", null, null, null], ["stale", null, null, null], ["stale", null, null, null]]);
  });
});

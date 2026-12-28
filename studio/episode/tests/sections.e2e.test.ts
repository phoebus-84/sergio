import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_MARK_PATH, MARKED_FOLDERS } from "@studio/contracts/src/cache-mark.mjs";
import { renderEpisode, writeEditTimeline } from "../src/episode-render.js";
import { readSections, renderSections } from "../src/sections.js";
import { timesOf } from "./fake-segments.js";
import { dirOf, REF, sectioned } from "./sectioned.js";

/**
 * The sections of an episode and the episode, both drawn by Remotion, compared
 * frame by frame (ADR-0117). Slow, and needs headless Chrome and ffmpeg: only
 * with REMOTION_E2E=1, against @av/remotion-composer's dist/ (build it first).
 */

vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const enabled = process.env.REMOTION_E2E === "1";
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 1024 * 1024 * 1024 });
const [width, height] = [320, 180];
let root: string;

describe.skipIf(!enabled)("the sections of an episode, rendered", () => {
  beforeAll(async () => {
    let hue = 0;
    root = await sectioned({
      size: [width, height],
      image: (path) => ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360", "-vf", `hue=h=${(hue += 80)}`, "-frames:v", "1", path),
      audio: (path, _take, seconds) => ffmpeg("-f", "lavfi", "-i", `sine=frequency=220:duration=${seconds}`, "-ar", "48000", "-ac", "1", path),
    });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("laid end to end, are the episode's frames, its crossfades, captions and a bar over the whole of it included", async () => {
    const dir = dirOf(root);
    // A strip of film over the whole episode, on which a bar fills it as the episode goes.
    writeEditTimeline(dir, { episodeRef: REF });
    const [path, bar] = [join(dir, "artifacts", "edit-timeline.json"), join(dir, "assets", "bar.mp4")];
    const doc = JSON.parse(readFileSync(path, "utf-8"));
    const total: number = doc.durationInFrames;
    ffmpeg("-f", "lavfi", "-i", `color=black:s=${width}x16:r=30:d=${total / 30}`, "-vf", `geq=lum='if(lt(X,W*N/${total}),235,16)':cb=128:cr=128`, "-frames:v", String(total), "-pix_fmt", "yuv420p", "-crf", "5", bar);
    doc.assets.bar = { path: "assets/bar.mp4", hash: `sha256:${createHash("sha256").update(readFileSync(bar)).digest("hex")}`, kind: "video" };
    doc.tracks.push({ id: "bar", type: "visual", z: 20, items: [{ id: "bar", from: 0, duration: total, kit: { name: "clip", version: "1.0.0" }, props: { src: { $asset: "bar" }, fit: "contain" } }] });
    writeFileSync(path, JSON.stringify(doc));
    const whole = await renderEpisode(dir, { episodeRef: REF });
    const cache = () => readdirSync(join(dir, ".cache", "remotion", "segments")).sort();
    const kept = cache();
    expect(await renderSections(dir, { episodeRef: REF })).toMatchObject({ rendered: [{ id: "opening" }, { id: "cup" }, { id: "cat" }], failed: [] });
    expect(cache()).toEqual(kept);
    const { sections, durationInFrames } = await readSections(dir, { episodeRef: REF });
    expect(sections.map(({ state }) => state)).toEqual(["current", "current", "current"]);
    for (const section of sections) expect(timesOf(join(dir, section.file!.path), 30)).toEqual(Array.from({ length: section.duration! }, (_, frame) => frame));

    const size = width * height * 3;
    const pixels = (file: string) => ffmpeg("-i", file, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-");
    const episode = pixels(whole.outputPath);
    const joined = Buffer.concat(sections.map((section) => pixels(join(dir, section.file!.path))));
    expect([episode.length / size, joined.length / size]).toEqual([durationInFrames, durationInFrames]);
    // Encoded apart, so within the noise of the encoder: another frame is far above it.
    const apart = (a: number, b: number) => {
      let error = 0;
      for (let i = 0; i < size; i += 1) error += Math.abs(episode[a * size + i]! - joined[b * size + i]!);
      return error / size;
    };
    expect(Array.from({ length: durationInFrames! }, (_, frame) => ({ frame, error: apart(frame, frame) })).filter(({ error }) => error >= 3)).toEqual([]);
    // The bar is as far in each section as the episode is there: it starts again in none.
    const filled = (frame: number) => Array.from({ length: width }, (_, x) => joined[frame * size + ((height / 2) * width + x) * 3]! > 128).filter(Boolean).length;
    expect(Array.from({ length: total }, (_, frame) => ({ frame, filled: filled(frame) })).filter((one) => Math.abs(one.filled - (width * one.frame) / total) > 2)).toEqual([]);
    // In the crossfades over the joins every frame is another: each is its own, and not the one before or after it.
    for (const { from } of sections.slice(1)) {
      for (let frame = from! - 4; frame < from! + 4; frame += 1) {
        expect(apart(frame, frame)).toBeLessThan(Math.min(apart(frame, frame - 1), apart(frame, frame + 1)));
      }
    }
    expect(readFileSync(join(dir, "output", "current.json"), "utf-8")).toContain(whole.renderId);
    // The episode rendered again, from its segments: none is drawn, and it is the same video.
    const drawn = () => Object.fromEntries(cache().map((name) => [name, statSync(join(dir, ".cache", "remotion", "segments", name)).mtimeMs]));
    const before = drawn();
    rmSync(join(dir, ".cache", "remotion", "video"), { recursive: true });
    const again = await renderEpisode(dir, { episodeRef: REF });
    expect(drawn()).toEqual(before);
    const video = (file: string) => createHash("sha256").update(ffmpeg("-i", file, "-map", "0:v:0", "-c", "copy", "-f", "h264", "-")).digest("hex");
    expect(video(again.outputPath)).toBe(video(whole.outputPath));
  }, 300_000);

  it("draws again what was kept before the engine marked the episode, whichever kind it is, and takes what it marked", async () => {
    const dir = dirOf(root);
    await renderEpisode(dir, { episodeRef: REF });
    await renderSections(dir, { episodeRef: REF, force: true });
    const shown = async () => [(await renderEpisode(dir, { episodeRef: REF })).outputPath, ...(await readSections(dir, { episodeRef: REF })).sections.map(({ file }) => join(dir, file!.path))]
      .map((file) => ffmpeg("-i", file, "-map", "0:v:0", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "gray", "-"));
    const clear = await shown();
    /** How far each is from what it was, of 255: encoded apart, a picture is within a few of itself, and its negative is not. */
    const off = (now: Buffer[]) => now.map((picture, i) => (picture.length !== clear[i]!.length ? Infinity : picture.reduce((sum, value, at) => sum + Math.abs(value - clear[i]![at]!), 0) / picture.length));
    /** Each thing kept, changed, with the record of the bytes it has now: as whole as what the engine keeps. */
    const change = () => {
      let changed = 0;
      for (const folder of MARKED_FOLDERS.filter((place) => place.startsWith(".cache/"))) {
        for (const name of existsSync(join(dir, folder)) ? readdirSync(join(dir, folder)) : []) {
          const [file, record] = [join(dir, folder, name), join(dir, folder, name.replace(/\.[^.]+$/, ".json"))];
          if (!/\.(mp4|mov|mkv)$/.test(name) || !existsSync(record)) continue;
          const other = join(root, `other-${changed += 1}${name.slice(name.lastIndexOf("."))}`);
          const sound = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=index", "-of", "csv=p=0", file], { encoding: "utf-8" }).trim() === "";
          if (sound) continue;
          ffmpeg("-i", file, "-vf", "negate", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "copy", "-video_track_timescale", "15360", other);
          renameSync(other, file);
          writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf-8")), hash: `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}` }));
        }
      }
      expect(changed).toBeGreaterThan(0);
    };
    // Marked, it is the engine's, and is taken: so this would show in the render.
    change();
    await renderSections(dir, { episodeRef: REF, force: true });
    for (const far of off(await shown())) expect(far).toBeGreaterThan(20);
    // With no mark, none of it is.
    rmSync(join(dir, CACHE_MARK_PATH));
    expect((await readSections(dir, { episodeRef: REF })).sections.map(({ state, reasons }) => [state, reasons[0]?.code])).toEqual([["stale", "record"], ["stale", "record"], ["stale", "record"]]);
    await renderSections(dir, { episodeRef: REF });
    for (const far of off(await shown())) expect(far).toBeLessThan(3);
  }, 300_000);
});

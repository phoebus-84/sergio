/**
 * Footage is written inside its unit, a film's or an episode's, wherever a link
 * leads, and a clip whose measurements were stopped is completed by bringing
 * its file in again (ADR-0104).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Called as each measurement starts, so that a stop comes in the middle of a known one.
const starting = vi.hoisted(() => ({ hook: (_what: string): void => {} }));
vi.mock("@av/video-composer", async (importOriginal) => {
  const real = await importOriginal<typeof import("@av/video-composer")>();
  const telling = <A extends unknown[], R>(what: string, work: (...args: A) => R) => (...args: A): R => {
    const made = work(...args);
    starting.hook(what);
    return made;
  };
  return {
    ...real, contactSheet: telling("sheet", real.contactSheet), detectSegments: telling("segments", real.detectSegments),
    makeProxy: telling("proxy", real.makeProxy), measureLoudness: telling("loudness", real.measureLoudness),
  };
});

import { annotateFootage, createFilm, ingestFootage, readFootage, type FootageOwner } from "../src/index.js";

let camera: string, clip: string, scratch: string, root: string, outside: string;

beforeAll(() => {
  camera = mkdtempSync(join(tmpdir(), "footage-camera-"));
  clip = join(camera, "a.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=12:duration=1", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip]);
  return () => rmSync(camera, { recursive: true, force: true });
}, 60_000);
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "footage-place-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(root);
  mkdirSync(outside);
  starting.hook = () => {};
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const film = (): { owner: FootageOwner; dir: string } => {
  createFilm(root, { slug: "tide", title: "Tide" });
  return { owner: "tide", dir: join(root, "tide") };
};
const episode = (): { owner: FootageOwner; dir: string } => {
  const dir = join(root, "channel/series/essays/episodes/one");
  mkdirSync(dir, { recursive: true });
  return { owner: { channel: "channel", series: "essays", episode: "one" }, dir };
};

describe.each([["a film", film], ["an episode", episode]] as const)("the footage of %s", (_name, make) => {
  it.each(["footage", "footage/media", "footage/sheets", "footage/proxies"])("writes nothing where %s leads, when it is a link out", async (folder) => {
    const { owner, dir } = make();
    rmSync(join(dir, folder), { recursive: true, force: true });
    mkdirSync(dirname(join(dir, folder)), { recursive: true });
    symlinkSync(outside, join(dir, folder), "dir");
    await expect(ingestFootage(root, owner, clip)).rejects.toMatchObject({ name: "FilmError", code: "bad-input", message: expect.stringMatching(/symbolic link/) });
    expect(readdirSync(outside)).toEqual([]);
    expect(readFootage(root, owner)).toEqual([]);
  });

  it("writes no log where a link leads, for a clip brought in or a note", async () => {
    const { owner, dir } = make();
    await ingestFootage(root, owner, clip, { sheet: false, segments: false, proxy: false });
    const log = readFileSync(join(dir, "footage/catalog.json"), "utf-8");
    writeFileSync(join(outside, "catalog.json"), log);
    unlinkSync(join(dir, "footage/catalog.json"));
    symlinkSync(join(outside, "catalog.json"), join(dir, "footage/catalog.json"));
    expect(() => annotateFootage(root, owner, readFootage(root, owner)[0]!.id, { notes: "said" })).toThrow(/symbolic link/);
    const other = join(camera, "b.wav");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=0.5", other]);
    await expect(ingestFootage(root, owner, other)).rejects.toThrow(/symbolic link/);
    expect(readFileSync(join(outside, "catalog.json"), "utf-8")).toBe(log);
  });

  it("completes a clip stopped half-way when its file is brought in again, and says what it made", async () => {
    const { owner, dir } = make();
    const stop = new AbortController();
    starting.hook = (what) => { if (what === "sheet") stop.abort(); };
    const first = await ingestFootage(root, owner, clip, { tags: ["sea"], signal: stop.signal });
    expect(first.missing).toEqual(["its contact sheet", "its segments", "its proxy", "its loudness"]);
    // What a person said of it meanwhile stays, and so does when it came in.
    annotateFootage(root, owner, first.clip.id, { notes: "keep" });
    starting.hook = () => {};

    const again = await ingestFootage(root, owner, clip, { tags: ["other"] });
    expect(again).toMatchObject({ added: false, made: first.missing });
    expect(again).not.toHaveProperty("missing");
    expect(again.clip).toMatchObject({ id: first.clip.id, tags: ["sea"], notes: "keep", ingestedAt: first.clip.ingestedAt, segments: [{ start: 0, end: 1 }] });
    expect(again.clip.loudness!.integrated).toBeLessThan(0);
    for (const path of [again.clip.sheet!, again.clip.proxy!]) expect(existsSync(join(dir, path)), path).toBe(true);
    expect(readFootage(root, owner)).toEqual([again.clip]);

    // Whole, it is found and nothing is made or written.
    const at = statSync(join(dir, "footage/catalog.json")).mtimeMs;
    const whole = await ingestFootage(root, owner, clip);
    expect(whole).toEqual({ clip: again.clip, added: false, warnings: again.warnings });
    expect(statSync(join(dir, "footage/catalog.json")).mtimeMs).toBe(at);
  }, 60_000);

  it("says what is still missing when it is stopped again, and keeps what it had made", async () => {
    const { owner } = make();
    const stopAt = (at: string) => { const stop = new AbortController(); starting.hook = (what) => { if (what === at) stop.abort(); }; return stop.signal; };
    await ingestFootage(root, owner, clip, { signal: stopAt("sheet") });
    const second = await ingestFootage(root, owner, clip, { signal: stopAt("proxy") });
    expect(second).toMatchObject({ added: false, made: ["its contact sheet", "its segments"], missing: ["its proxy", "its loudness"] });
    expect(readFootage(root, owner)).toEqual([second.clip]);
    starting.hook = () => {};
    expect(await ingestFootage(root, owner, clip)).toMatchObject({ made: ["its proxy", "its loudness"] });
  }, 60_000);

  it("is written where the unit is, when its owner keeps the whole of it elsewhere through a link (ADR-0097)", async () => {
    const { owner, dir } = make();
    renameSync(dir, join(outside, "kept"));
    symlinkSync(join(outside, "kept"), dir, "dir");
    const { clip: brought } = await ingestFootage(root, owner, clip, { sheet: false, segments: false, proxy: false });
    expect(existsSync(join(outside, "kept", brought.path))).toBe(true);
    expect(annotateFootage(root, owner, brought.id, { notes: "said" }).notes).toBe("said");
  });

  it("makes only what is asked for of a clip that lacks it, linked or copied", async () => {
    const { owner, dir } = make();
    const linked = await ingestFootage(root, owner, clip, { link: true, sheet: false, segments: false, proxy: false });
    expect(lstatSync(join(dir, linked.clip.path)).isSymbolicLink()).toBe(true);
    expect(await ingestFootage(root, owner, clip, { proxy: false })).toMatchObject({ made: ["its contact sheet", "its segments"], clip: { linked: true } });
  }, 60_000);
});

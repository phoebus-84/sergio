/**
 * A stop asked while footage is brought in: what is in stays logged, and what
 * was not made is said apart from what failed.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
    ...real,
    probeFile: telling("probe", real.probeFile),
    detectSegments: telling("segments", real.detectSegments),
    makeProxy: telling("proxy", real.makeProxy),
    measureLoudness: telling("loudness", real.measureLoudness),
  };
});

import { createFilm, ingestFootage, readFootage } from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

describe.skipIf(!hasFfmpeg)("a stop while footage is brought in", () => {
  let root: string;
  let clip: string;
  let outside: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "film-stop-"));
    outside = mkdtempSync(join(tmpdir(), "film-stop-camera-"));
    clip = join(outside, "a.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=330:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip]);
  }, 60_000);
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const stopAt = (what: string): AbortSignal => {
    const controller = new AbortController();
    starting.hook = (started) => { if (started === what) controller.abort(); };
    return controller.signal;
  };

  it.each([
    ["segments", ["its segments", "its proxy", "its loudness"]],
    ["proxy", ["its proxy", "its loudness"]],
    ["loudness", ["its loudness"]],
  ])("logs the clip and says what is missing, stopped at its %s", async (what, missing) => {
    const film = `tide-${what}`;
    createFilm(root, { slug: film, title: "Tide" });
    const result = await ingestFootage(root, film, clip, { signal: stopAt(what) });
    expect(result).toMatchObject({ added: true, warnings: [], missing });
    expect(readFootage(root, film)).toEqual([result.clip]);
    expect(existsSync(join(root, film, result.clip.path))).toBe(true);
    expect(existsSync(join(root, film, result.clip.sheet!))).toBe(true);
    // A proxy half made is not left to be taken for one.
    const proxies = join(root, film, "footage/proxies");
    expect(existsSync(proxies) ? readdirSync(proxies) : []).toHaveLength(result.clip.proxy ? 1 : 0);
  }, 60_000);

  it("brings nothing in when the stop comes before the file is copied", async () => {
    createFilm(root, { slug: "tide", title: "Tide" });
    await expect(ingestFootage(root, "tide", clip, { signal: stopAt("probe") })).rejects.toMatchObject({ code: "cancelled" });
    expect(readFootage(root, "tide")).toEqual([]);
    expect(existsSync(join(root, "tide/footage/media")) ? readdirSync(join(root, "tide/footage/media")) : []).toEqual([]);
  }, 60_000);

  it("says nothing is missing when it was not stopped", async () => {
    createFilm(root, { slug: "calm", title: "Calm" });
    starting.hook = () => {};
    expect(await ingestFootage(root, "calm", clip, { signal: new AbortController().signal })).not.toHaveProperty("missing");
  }, 60_000);
});

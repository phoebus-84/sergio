/**
 * A tool reads and writes inside its unit, and opens only what it was given
 * (ADR-0104): on a series' episode and on a film's shot, with a folder outside
 * both that stays as it was.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { measure } from "../src/avatar-tools.js";
import { buildFaceTimeline } from "../src/face-tools.js";
import { speechTrack } from "../src/face-shots.js";
import { composeMultitrackVideo } from "../src/multitrack-compose.js";
import { NotAFileError } from "@av/media-input";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/capability-tools.js"); }, 60_000);

let scratch: string, root: string, outside: string;
const saved = { root: process.env.AVG_LIBRARY_ROOT, path: process.env.PATH, probe: process.env.FFPROBE_PATH };
const EPISODE = { channel: "sample", series: "stories", episode: "one" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
const dirOf = (unit: typeof EPISODE) => (unit === EPISODE ? join(root, "sample/series/stories/episodes/one") : join(root, "tide/scenes/010-shore/shots/010-sky"));

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "pva-inside-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(outside);
  mkdirSync(dirOf(EPISODE), { recursive: true });
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
  process.env.AVG_LIBRARY_ROOT = root;
});
afterEach(() => {
  for (const [name, value] of [["AVG_LIBRARY_ROOT", saved.root], ["PATH", saved.path], ["FFPROBE_PATH", saved.probe]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
});

async function run(name: string, params: Record<string, unknown>, signal?: AbortSignal) {
  const { registerCapabilityTools } = await import("../src/capability-tools.js");
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
  registerCapabilityTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
  const result = await tools.get(name)!.execute("call-1", params, signal, undefined, undefined);
  return { ...result, text: result.content[0].text as string };
}
const tone = (file: string, ...args: string[]) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", ...args, file]);
const playlist = (names: string) => `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${names}\n#EXT-X-ENDLIST\n`;

describe.each([["an episode", EPISODE], ["a film's shot", SHOT]])("pva_probe_media on %s", (_what, unit) => {
  it("says what a file of the unit is, whatever characters its name has", async () => {
    const names = ["line.wav", "a \"quoted\" name.wav", "$(touch made).wav", "`touch made`.wav", "take..2.wav", "take%02d.wav", "take*.wav", "-i.wav", "it's; here & there.wav"];
    for (const name of names) {
      tone(join(dirOf(unit), name));
      const { details, isError } = await run("pva_probe_media", { ...unit, assetPath: name });
      expect([name, isError, details.probe]).toMatchObject([name, undefined, { exists: true, format: "wav", streams: [{ type: "audio", channels: 1 }] }]);
      expect(Number(details.probe.duration)).toBeCloseTo(1, 1);
    }
    expect(existsSync(join(process.cwd(), "made"))).toBe(false);
    expect(readdirSync(dirOf(unit)).filter((name) => name.startsWith("made"))).toEqual([]);
  });

  it("reads no file outside it, by its path or through a link", async () => {
    tone(join(outside, "theirs.wav"));
    symlinkSync(join(outside, "theirs.wav"), join(dirOf(unit), "linked.wav"));
    symlinkSync(outside, join(dirOf(unit), "away"), "dir");
    for (const assetPath of ["linked.wav", "away/theirs.wav", "../../../../../../elsewhere/theirs.wav", join(outside, "theirs.wav")]) {
      const { isError, text, details } = await run("pva_probe_media", { ...unit, assetPath });
      expect([assetPath, isError, details]).toEqual([assetPath, true, {}]);
      expect(text).toMatch(/escapes|suspicious/);
    }
  });

  it("does not follow a playlist, and says that it is one", async () => {
    tone(join(outside, "theirs.ts"), "-c:a", "aac");
    writeFileSync(join(dirOf(unit), "list.m3u8"), playlist(join(outside, "theirs.ts")));
    const { isError, text } = await run("pva_probe_media", { ...unit, assetPath: "list.m3u8" });
    expect([isError, text]).toEqual([true, expect.stringMatching(/"hls", a playlist/)]);
    await expect(measure(join(dirOf(unit), "list.m3u8"))).rejects.toThrow(/"hls", a playlist/);
  });
});

describe.each([["an episode", EPISODE], ["a film's shot", SHOT]])("a picture's name on %s", (_what, unit) => {
  it("stands for that picture alone", async () => {
    const picture = (file: string, size: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=s=${size}`, "-frames:v", "1", "-update", "1", file]);
    picture(join(outside, "a01.png"), "32x32");
    symlinkSync(outside, join(dirOf(unit), "away"), "dir");
    picture(join(dirOf(unit), "b01.png"), "32x32");
    for (const assetPath of ["away/a%02d.png", "b%02d.png", "b*.png"]) expect((await run("pva_probe_media", { ...unit, assetPath })).isError, assetPath).toBe(true);
    picture(join(scratch, "own.png"), "48x48");
    for (const assetPath of ["b%02d.png", "b*.png", "b..1.png"]) {
      copyFileSync(join(scratch, "own.png"), join(dirOf(unit), assetPath));
      expect((await run("pva_probe_media", { ...unit, assetPath })).details.probe, assetPath).toMatchObject({ streams: [{ width: 48 }] });
    }
  });
});

describe("clips and sounds joined by a tool", () => {
  /** Lists FFmpeg follows by itself: a script of a file reached beside it through a linked folder, and playlists. */
  const lists = (file: string) => ({ script: "ffconcat version 1.0\nfile away/theirs.ts\n", "named-in-full": `ffconcat version 1.0\nfile '${file}'\n`, playlist: playlist(file) });

  it("are the clips named, never what a list under a clip's name lists", async () => {
    const dir = dirOf(EPISODE);
    const clip = (file: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=0.5:s=64x64:r=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
    clip(join(outside, "theirs.ts"));
    symlinkSync(outside, join(dir, "away"), "dir");
    for (const [name, text] of Object.entries(lists(join(outside, "theirs.ts")))) {
      writeFileSync(join(dir, `${name}.mp4`), text);
      const { isError, text: said } = await run("pva_stitch_video_clips", { ...EPISODE, clipPaths: [`${name}.mp4`] });
      expect([name, isError, said]).toEqual([name, true, expect.stringMatching(/FFmpeg clip assembly failed/)]);
    }
    expect(existsSync(join(dir, "assets/animation/visuals.mp4"))).toBe(false);
    for (const name of ["one.mp4", "it's..2 50%02d.mp4"]) clip(join(dir, name));
    const made = await run("pva_stitch_video_clips", { ...EPISODE, clipPaths: ["one.mp4", "it's..2 50%02d.mp4"] });
    expect(made.isError, made.text).toBeUndefined();
    expect((await measure(join(dir, "assets/animation/visuals.mp4"))).durationSeconds).toBeCloseTo(1, 1);
  }, 60_000);

  it("are the takes named, on a shot's track and under a clip", async () => {
    const dir = dirOf(EPISODE);
    tone(join(outside, "theirs.ts"), "-c:a", "aac");
    symlinkSync(outside, join(dir, "away"), "dir");
    writeFileSync(join(dir, "followed.wav"), lists("").script);
    expect(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", join(dir, "followed.wav")], { encoding: "utf8" }).trim(), "a bare input follows it").toBe("concat");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:d=1", join(dir, "a.mp4")]);
    for (const [name, text] of Object.entries(lists(join(outside, "theirs.ts")))) {
      writeFileSync(join(dir, `${name}.wav`), text);
      await expect(speechTrack([{ audio: join(dir, `${name}.wav`), at: 0 }], 1, join(scratch, "track.wav")), name).rejects.toThrow();
      const cueSheet = { version: 1, episode: "one", fps: 24, cues: [{ id: "a", kind: "foley", startFrame: 0, durationFrames: 12, gain: 1, purpose: "a sound", assetPath: `${name}.wav` }] };
      await expect(composeMultitrackVideo({ episodeDir: dir, videoPath: join(dir, "a.mp4"), cueSheet: cueSheet as never }), name).rejects.toThrow(/ffmpeg exited/);
    }
    await expect(speechTrack([{ audio: dir, at: 0 }], 1, join(scratch, "track.wav"))).rejects.toThrow(NotAFileError);
  }, 60_000);
});

it("a pipe is no file of the unit: the probe and a measure refuse it, and wait on nothing", async () => {
  execFileSync("mkfifo", [join(dirOf(EPISODE), "pipe.wav")]);
  expect(await run("pva_probe_media", { ...EPISODE, assetPath: "pipe.wav" })).toMatchObject({ isError: true, text: expect.stringMatching(/is not a file/) });
  await expect(measure(join(dirOf(EPISODE), "pipe.wav"))).rejects.toThrow(NotAFileError);
});

it("a measure, and a probe, end when they are stopped", async () => {
  // One that never answers, in FFprobe's place.
  const slow = join(scratch, "ffprobe");
  writeFileSync(slow, "#!/bin/sh\nexec sleep 25\n", { mode: 0o755 });
  process.env.FFPROBE_PATH = slow;
  writeFileSync(join(dirOf(EPISODE), "a.wav"), "x");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  await expect(measure(join(dirOf(EPISODE), "a.wav"), stop.signal)).rejects.toMatchObject({ name: "AbortError" });
  const again = new AbortController();
  setTimeout(() => again.abort(), 50);
  expect(await run("pva_probe_media", { ...EPISODE, assetPath: "a.wav" }, again.signal)).toMatchObject({ isError: true, text: expect.stringMatching(/aborted/) });
}, 20_000);

describe("what a tool is given a name for", () => {
  it("a terminal's tape and recording are in the episode, before a folder is made", async () => {
    writeFileSync(join(outside, "theirs.tape"), "Type hello\n");
    symlinkSync(outside, join(dirOf(EPISODE), "away"), "dir");
    for (const params of [{ sceneId: "s1", tapePath: "../../../../../../elsewhere/theirs.tape" }, { sceneId: "s1", tapePath: "away/theirs.tape" }, { sceneId: "../../../../../../../../elsewhere/s1", tapeContent: "Type hello\n" }]) {
      expect(await run("pva_render_terminal", { ...EPISODE, ...params })).toMatchObject({ isError: true, text: expect.stringMatching(/escapes|suspicious/) });
    }
    symlinkSync(outside, join(dirOf(EPISODE), "assets"), "dir");
    expect((await run("pva_render_terminal", { ...EPISODE, sceneId: "s1", tapeContent: "Type hello\n" })).text).toMatch(/symbolic link/);
    expect(readdirSync(outside)).toEqual(["theirs.tape"]);
  });

  it("a cue's sound is the episode's", async () => {
    const dir = dirOf(EPISODE);
    tone(join(outside, "theirs.wav"));
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:d=1", join(dir, "a.mp4")]);
    symlinkSync(join(outside, "theirs.wav"), join(dir, "linked.wav"));
    const cueSheet = { version: 1, episode: "one", fps: 24, cues: [{ id: "a", kind: "foley", startFrame: 0, durationFrames: 12, gain: 1, purpose: "a sound", assetPath: "linked.wav" }] };
    await expect(composeMultitrackVideo({ episodeDir: dir, videoPath: join(dir, "a.mp4"), cueSheet: cueSheet as never })).rejects.toThrow(/Cue a: .*symbolic link/);
  });

  it("a face's timing is read in the episode, and its folder is not made before it is held", () => {
    const dir = dirOf(EPISODE);
    mkdirSync(join(dir, "artifacts/narration"), { recursive: true });
    writeFileSync(join(outside, "timing.json"), "{}");
    writeFileSync(join(dir, "artifacts/narration/takes.json"), JSON.stringify({ takes: [{ id: "a", audio: { path: "a.wav" }, timing: { path: "../../../../../../elsewhere/timing.json" } }] }));
    expect(() => buildFaceTimeline(dir, "a")).toThrow(/escapes/);
    expect(existsSync(join(dir, "artifacts/face"))).toBe(false);
  });
});

/**
 * pva_extend_episode writes a soundtrack, its record, a work folder and the
 * long version with its plan and report. None of those places went through
 * the guard (#280): a link out of the episode at assets/audio/soundtracks,
 * work or output made the tool write outside the library. Each file is now
 * guarded as a file path right before it is written. ffmpeg makes the media;
 * nothing leaves the machine.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerLongExtendTools } from "../src/long-extend-tools.js";

const CHANNEL = "chan";
const SERIES = "ser";
const EPISODE = "ep";

let scratch: string;
let root: string;
let dir: string;
let outside: string;
const previous = process.env.AVG_LIBRARY_ROOT;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "pva-extend-links-")));
  root = join(scratch, "library");
  outside = join(scratch, "outside");
  dir = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
  mkdirSync(join(dir, "assets", "music"), { recursive: true });
  mkdirSync(outside);
  for (const [name, hz] of [["a", 220], ["b", 330]] as const) {
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=20`, "-ar", "48000", "-ac", "2", join(dir, "assets", "music", `${name}.wav`)]);
  }
  process.env.AVG_LIBRARY_ROOT = root;
});
afterEach(() => {
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = previous;
  rmSync(scratch, { recursive: true, force: true });
});

function extend(params: Record<string, unknown>): Promise<{ isError?: boolean; content: { text: string }[] }> {
  let tool: { execute: (id: string, params: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }> } | undefined;
  registerLongExtendTools({ registerTool: (t: never) => { tool = t; } } as never);
  return tool!.execute("call", { channel: CHANNEL, series: SERIES, episode: EPISODE, durationSeconds: 60, ...params });
}

describe("pva_extend_episode writes only inside the episode", () => {
  it("refuses a soundtrack folder that is a link out", { timeout: 60_000 }, async () => {
    mkdirSync(join(dir, "assets", "audio"), { recursive: true });
    symlinkSync(outside, join(dir, "assets", "audio", "soundtracks"), "dir");
    const made = await extend({ soundtrackOnly: true });
    expect(made.isError, made.content[0]!.text).toBe(true);
    expect(made.content[0]!.text).toMatch(/symbolic link/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses a work folder that is a link out", { timeout: 60_000 }, async () => {
    symlinkSync(outside, join(dir, "work"), "dir");
    const made = await extend({ soundtrackOnly: true });
    expect(made.isError, made.content[0]!.text).toBe(true);
    expect(made.content[0]!.text).toMatch(/symbolic link/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses an output folder that is a link out", { timeout: 120_000 }, async () => {
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10:duration=2", "-pix_fmt", "yuv420p", join(dir, "master.mp4")]);
    symlinkSync(outside, join(dir, "output"), "dir");
    const made = await extend({ master: "master.mp4" });
    expect(made.isError, made.content[0]!.text).toBe(true);
    expect(made.content[0]!.text).toMatch(/symbolic link/);
    expect(readdirSync(outside)).toEqual([]);
  });
});

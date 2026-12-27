import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needsFfmpeg } from "../src/media-programs.js";

/** Whether FFmpeg runs, asked before anything is paid (issue 410), of stand-ins that count how often they are. */

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "media-programs-")); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const standIn = (name: string, code: number) => { writeFileSync(join(root, name), `#!/bin/sh\necho "$1" >> "${root}/${name}.asked"\nexit ${code}\n`, { mode: 0o755 }); return join(root, name); };
const asked = (name: string) => existsSync(join(root, `${name}.asked`)) ? readFileSync(join(root, `${name}.asked`), "utf-8").trim().split("\n").length : 0;

it.skipIf(process.platform === "win32")("one that runs is asked once in a process, and still passes once it is gone; one that does not is asked again, and passes once it is mended", async () => {
  vi.stubEnv("FFMPEG_PATH", standIn("runs", 0));
  for (let i = 0; i < 3; i += 1) await needsFfmpeg("it is made");
  expect(asked("runs")).toBe(1);
  rmSync(join(root, "runs"));
  await needsFfmpeg("it is made");

  vi.stubEnv("FFMPEG_PATH", standIn("broken", 1));
  for (let i = 0; i < 2; i += 1) await expect(needsFfmpeg("it is made")).rejects.toThrow(/^it is made with FFmpeg, and it was not found, or does not run \(.*broken\): .* FFMPEG_PATH\. Nothing was reserved or spent$/);
  expect(asked("broken")).toBe(2);
  standIn("broken", 0);
  await needsFfmpeg("it is made");
});

it.skipIf(process.platform === "win32")("asks for the ones that are needed alone, and refuses a relative path in the same words, with nothing spent", async () => {
  vi.stubEnv("FFMPEG_PATH", standIn("no-ffmpeg", 1));
  vi.stubEnv("FFPROBE_PATH", standIn("probe", 0));
  await needsFfmpeg("it is checked", { mpeg: false, probe: true });
  expect([asked("no-ffmpeg"), asked("probe")]).toEqual([0, 1]);
  vi.stubEnv("FFPROBE_PATH", "./probe");
  await expect(needsFfmpeg("it is checked", { mpeg: false, probe: true })).rejects.toThrow(/^FFPROBE_PATH is "\.\/probe", a path that begins at .*\. Nothing was reserved or spent$/);
});

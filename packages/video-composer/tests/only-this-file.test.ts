/** A file is opened alone, and never through a shell: by the probes, the measures and the QA. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contactSheet, measureLoudness, probeFile, probeMedia, runQa } from "../src/index.js";

let dir: string;
const names = ["plain.mp4", "a \"quoted\" one.mp4", "$(touch made).mp4", "it's `touch made`.mp4"];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "only-this-file-"));
  mkdirSync(join(dir, "elsewhere"));
  const make = (file: string, codec = "libx264") => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=1:s=64x64:r=24", "-f", "lavfi", "-i", "sine=d=1", "-c:v", codec, "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
  for (const name of names) make(join(dir, name));
  make(join(dir, "elsewhere/one.ts"));
  writeFileSync(join(dir, "list.m3u8"), `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${join(dir, "elsewhere/one.ts")}\n#EXT-X-ENDLIST\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the delivery QA", () => {
  it("reads a file whatever characters its name has, and says the same of each", () => {
    const said = names.map((name) => runQa(join(dir, name)).checks.map(({ id, status, actual }) => [id, status, actual]));
    for (const one of said) expect(one).toEqual(said[0]);
    expect(Object.fromEntries(said[0]!.map(([id, status]) => [id, status]))).toMatchObject({ "file-exists": "pass", "blank-frames": "pass" });
    expect(said[0]!.map(([id]) => id)).toContain("loudness");
    expect(readdirSync(dir).sort()).toEqual([...names, "elsewhere", "list.m3u8"].sort());
  });

  it("does not follow a playlist", () => {
    let checks: string[] = [];
    try { checks = runQa(join(dir, "list.m3u8")).checks.filter((one) => one.status === "pass").map((one) => one.id); } catch { /* it cannot be read */ }
    expect(checks).not.toContain("loudness");
    expect(checks).not.toContain("blank-frames");
  });
});

it("a playlist is no media: it is said to be one, and what it names is not opened", async () => {
  const list = join(dir, "list.m3u8");
  await expect(probeFile(list)).rejects.toMatchObject({ code: "unreadable-media", message: expect.stringMatching(/"hls", a playlist/) });
  expect(await probeMedia(list, 1)).toMatchObject({ type: "unknown" });
  await expect(contactSheet(list, join(dir, "elsewhere/sheet.jpg"), { duration: 1 })).rejects.toThrow();
  await expect(measureLoudness(list)).rejects.toThrow();
  expect(await probeFile(join(dir, "plain.mp4"))).toMatchObject({ kind: "video", hasAudio: true });
});

// Each part of the engine starts the FFmpeg and the FFprobe the environment
// names, with none on the PATH; by the older names too; and an empty name is
// none (issue 410). One call site of each, in a process of its own, with
// stand-ins that write down that they were started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const BOTH = ["ffmpeg", "ffprobe"], MPEG = ["ffmpeg"], PROBE = ["ffprobe"];
/** What each call starts. */
const STARTS = {
  "media-measure": PROBE, "audio-edit": PROBE, "video-composer": PROBE, "video-composer, checking a render": BOTH, "video-composer, its discovery": MPEG,
  "remotion-composer": PROBE, "blender": MPEG, "render-worker": MPEG, "episode": BOTH, "episode, what it derives": BOTH, "adapters": BOTH,
  "agent, a multitrack mix": BOTH, "agent, a face's speech": MPEG, "integrations": MPEG, "agent, an avatar": PROBE,
};

test("each part of the engine starts the FFmpeg and the FFprobe that are named", { skip: process.platform === "win32" }, async (t) => {
  const run = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "tools", "test", "fixtures", "ffmpeg-groups.ts")], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const said = JSON.parse(run.stdout.trim().split("\n").at(-1));
  assert.deepEqual(Object.keys(said).sort(), Object.keys(STARTS).sort());
  for (const [group, programs] of Object.entries(STARTS)) {
    await t.test(group, () => {
      const named = programs.map((name) => `my-${name}`);
      assert.deepEqual(said[group], {
        "FFMPEG_PATH and FFPROBE_PATH": named, "FFMPEG_BIN and FFPROBE_BIN": named, "QA_FFMPEG and QA_FFPROBE": named, "empty names, and the PATH": programs,
      });
    });
  }
});

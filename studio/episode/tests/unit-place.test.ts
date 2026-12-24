/**
 * What an episode's makers write, they write where the episode really is
 * (ADR-0104): each asks the studio's one guard before it makes a folder or
 * reads what it needs, and a folder that leads out stays as it was.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { editAudio, resolveEdit, type EditRecipe } from "../src/audio-edit.js";
import { fetchIntoWorkspace, probeMedia } from "../src/archive-media.js";
import { alignTake } from "../src/take-align.js";
import { registerTake } from "../src/take-register.js";
import { verifyTake } from "../src/take-verify.js";
import { measureProducedMedia } from "../src/media-process.js";
import { measureSilences } from "../src/speech-align.js";

let scratch: string, ws: string, outside: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "episode-place-"));
  ws = join(scratch, "episode");
  outside = join(scratch, "elsewhere");
  mkdirSync(join(ws, "artifacts/narration"), { recursive: true });
  mkdirSync(outside);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-ac", "1", join(ws, "artifacts/narration/line.wav")]);
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const sha = (b: Buffer | string) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const linkOut = (path: string) => {
  mkdirSync(dirname(join(ws, path)), { recursive: true });
  symlinkSync(outside, join(ws, path), "dir");
};
const recipe = (path: string): EditRecipe => ({ output: { path }, tracks: [{ id: "t", clips: [{ id: "a", source: { path: "artifacts/narration/line.wav" }, at: 0 }] }] });

describe("an audio edit", () => {
  it.each([
    ["its folder", "assets/sounds", "assets/sounds/mix.wav"], ["a folder on the way", "assets", "assets/sounds/mix.wav"], ["a folder of artifacts", "artifacts/audio", "artifacts/audio/mix.wav"],
  ])("writes and renders nothing when %s leads out", async (_what, link, output) => {
    linkOut(link);
    await expect(resolveEdit(ws, recipe(output))).rejects.toMatchObject({ code: "bad-recipe", path: "$.output.path", message: expect.stringMatching(/symbolic link/) });
    await expect(editAudio(ws, recipe(output))).rejects.toMatchObject({ code: "bad-recipe" });
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(ws, ".making"))).toBe(false);
  });

  it.each(["", ".edit.json", ".peaks.json"])("nor when the file mix.wav%s is itself a link out", async (suffix) => {
    mkdirSync(join(ws, "assets/sounds"), { recursive: true });
    writeFileSync(join(outside, "theirs"), "theirs");
    symlinkSync(join(outside, "theirs"), join(ws, `assets/sounds/mix.wav${suffix}`));
    await expect(editAudio(ws, recipe("assets/sounds/mix.wav"))).rejects.toMatchObject({ code: "bad-recipe" });
    expect(readFileSync(join(outside, "theirs"), "utf-8")).toBe("theirs");
  });

  it("goes, as before, in a folder that leads to another of the episode's", async () => {
    mkdirSync(join(ws, "assets/kept"), { recursive: true });
    symlinkSync("kept", join(ws, "assets/sounds"), "dir");
    expect(Object.keys((await resolveEdit(ws, recipe("assets/sounds/mix.wav"))).inputs)).toEqual(["artifacts/narration/line.wav"]);
  });
});

describe("a take", () => {
  const take = (id: string) => ({ take: id, audio: "artifacts/narration/line.wav", text: "A line.", language: "en", voice: { provider: "test" } });

  it("is registered under an id that is a name, before any file of its own is made", async () => {
    for (const id of ["../../out", "a/b", "", ".hidden"]) await expect(registerTake(ws, take(id)), id).rejects.toMatchObject({ code: "bad-take" });
    expect(existsSync(join(ws, "assets"))).toBe(false);
    expect(readdirSync(scratch).sort()).toEqual(["elsewhere", "episode"]);
  });

  it("may have two dots in its id, as a file may in its name", async () => {
    const { audioPath } = await registerTake(ws, take("a..b"));
    expect(existsSync(join(ws, audioPath))).toBe(true);
    expect((await registerTake(ws, take("a..b"))).audioPath).toBe(audioPath);
    expect(Object.keys((await resolveEdit(ws, recipe("assets/sounds/mix..2.wav"))).inputs)).toHaveLength(1);
  });

  it("makes no folder and no file where a link leads out", async () => {
    linkOut("assets");
    await expect(registerTake(ws, take("one"))).rejects.toThrow(/leads out/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("is kept where a folder is really, when its link stays in the episode", async () => {
    mkdirSync(join(ws, "kept"));
    mkdirSync(join(ws, "assets"), { recursive: true });
    symlinkSync("../kept", join(ws, "assets/takes"), "dir");
    const { audioPath } = await registerTake(ws, take("one"));
    expect([audioPath.startsWith("assets/takes/one."), readdirSync(join(ws, "kept"))]).toEqual([true, [audioPath.split("/").at(-1)]]);
  });

  describe("registered again, for the audio it replaces", () => {
    const again = async (old: string) => {
      await registerTake(ws, take("one"));
      const file = join(ws, "artifacts/narration/takes.json");
      const doc = JSON.parse(readFileSync(file, "utf-8"));
      doc.takes[0].audio.path = old;
      writeFileSync(file, JSON.stringify(doc));
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=700:duration=1", "-ac", "1", join(ws, "artifacts/narration/line.wav")]);
      const made = await registerTake(ws, take("one"));
      expect(existsSync(join(ws, made.audioPath))).toBe(true);
    };

    it("removes an ordinary one of the episode's", async () => {
      mkdirSync(join(ws, "assets/takes/old"), { recursive: true });
      writeFileSync(join(ws, "assets/takes/old/one.wav"), "mine");
      await again("assets/takes/old/one.wav");
      expect(readdirSync(join(ws, "assets/takes/old"))).toEqual([]);
    });

    it("keeps one that is really elsewhere, through a folder or by its path, and registers the take", async () => {
      writeFileSync(join(outside, "one.wav"), "theirs");
      linkOut("assets/takes/away");
      await again("assets/takes/away/one.wav");
      await again("assets/takes/../../../elsewhere/one.wav");
      expect(readFileSync(join(outside, "one.wav"), "utf-8")).toBe("theirs");
    });

    it("removes the link alone, when the file is one", async () => {
      writeFileSync(join(outside, "one.wav"), "theirs");
      mkdirSync(join(ws, "assets/takes"), { recursive: true });
      symlinkSync(join(outside, "one.wav"), join(ws, "assets/takes/link.wav"));
      await again("assets/takes/link.wav");
      expect(readdirSync(join(ws, "assets/takes")).filter((name) => name === "link.wav")).toEqual([]);
      expect(readFileSync(join(outside, "one.wav"), "utf-8")).toBe("theirs");
    });
  });

  it("is verified, and aligned, only where its record can be written", async () => {
    await registerTake(ws, take("one"));
    linkOut("artifacts/takes");
    let heard = 0;
    await expect(verifyTake(ws, "one", { transcribe: async () => { heard += 1; return { model: "m", words: [] } as never; } })).rejects.toThrow(/symbolic link/);
    expect(heard).toBe(0);
    const text = readFileSync(join(ws, "artifacts/narration/takes.json"));
    rmSync(join(ws, "artifacts/narration/takes.json"));
    writeFileSync(join(outside, "takes.json"), text);
    symlinkSync(join(outside, "takes.json"), join(ws, "artifacts/narration/takes.json"));
    await expect(alignTake(ws, { take: "one" })).rejects.toThrow(/symbolic link/);
    expect(readdirSync(outside)).toEqual(["takes.json"]);
    expect(sha(readFileSync(join(outside, "takes.json")))).toBe(sha(text));
  });
});

it("an archive is not asked for a file that has no place in the workspace", async () => {
  linkOut("assets/images");
  let asked = 0;
  const archive = { item: async () => ({ mediaType: "image" }), fetch: async () => { asked += 1; throw new Error("asked"); }, providers: () => [] };
  await expect(fetchIntoWorkspace(ws, { archive: archive as never, provider: "met", id: "1", name: "a" })).rejects.toThrow(/symbolic link/);
  expect([asked, readdirSync(outside)]).toEqual([0, []]);
});

it("a playlist is measured by nothing: what it names is not opened", async () => {
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac", join(outside, "a.ts")]);
  const list = join(ws, "list.m3u8");
  writeFileSync(list, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${join(outside, "a.ts")}\n#EXT-X-ENDLIST\n`);
  expect(probeMedia(list)).toBeNull();
  await expect(measureProducedMedia(list)).rejects.toThrow();
  await expect(measureSilences(list)).rejects.toMatchObject({ code: "bad-audio" });
  expect(probeMedia(join(ws, "artifacts/narration/line.wav"))).toMatchObject({ durationSeconds: 1 });
});

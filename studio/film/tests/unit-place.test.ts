/**
 * What makes and cuts a film writes inside its units, and reads there what a
 * cut names (ADR-0104): a link that leads out is refused before anything is
 * made, and a link that stays inside is followed as before.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assembleCut, checkUnitCut, createFilm, createScene, createShot, editCut, ingestFootage, readCut, renderUnit, renderUnitFrame, resolveCut, settleRenderJournal, shotUnit, writeCut,
} from "../src/index.js";

let media: string, scratch: string, root: string, outside: string;
const sky = shotUnit("tide", "010-shore", "010-sky");
const skyDir = () => join(root, "tide/scenes/010-shore/shots/010-sky");
const LUT = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";

beforeAll(() => {
  media = mkdtempSync(join(tmpdir(), "unit-place-media-"));
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(media, "a.mp4")]);
  return () => rmSync(media, { recursive: true, force: true });
});
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "unit-place-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(root);
  mkdirSync(outside);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated", durationSeconds: 1 });
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const linkOut = (path: string) => {
  rmSync(path, { recursive: true, force: true });
  symlinkSync(outside, path, "dir");
};

describe("a unit is made inside the library and its film", () => {
  it("makes no scene and no shot where a link leads out, and no film", () => {
    linkOut(join(root, "tide/scenes/010-shore/shots"));
    expect(() => createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "Sea", source: "stock" })).toThrow(/symbolic link/);
    linkOut(join(root, "tide/scenes"));
    expect(() => createScene(root, { film: "tide", slug: "020-lamp", title: "Lamp" })).toThrow(/symbolic link/);
    symlinkSync(join(outside, "not-there"), join(root, "ebb"), "dir");
    expect(() => createFilm(root, { slug: "ebb", title: "Ebb" })).toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  it("finds, and works in, a scene its owner keeps on another disk through a link", () => {
    const scene = join(root, "tide/scenes/010-shore");
    renameSync(scene, join(outside, "kept"));
    symlinkSync(join(outside, "kept"), scene, "dir");
    expect(createScene(root, { film: "tide", slug: "010-shore", title: "The shore" }).createdFiles).toEqual([]);
    expect(createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "Sea", source: "stock" }).createdFiles).not.toEqual([]);
    expect(editCut(root, sky, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } }]).cut.revision).toBe(1);
  });
});

describe("a unit's cut", () => {
  it("is not written, nor its lock, where a link leads out", () => {
    linkOut(join(skyDir(), "artifacts"));
    expect(() => editCut(root, sky, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } }])).toThrow(/symbolic link/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("is assembled from media of the shot or of the film, and from no other place", async () => {
    copyFileSync(join(media, "a.mp4"), join(outside, "a.mp4"));
    symlinkSync(join(outside, "a.mp4"), join(skyDir(), "assets/video/linked.mp4"));
    copyFileSync(join(media, "a.mp4"), join(skyDir(), "assets/video/own.mp4"));
    symlinkSync("own.mp4", join(skyDir(), "assets/video/same.mp4"));
    for (const asked of ["assets/video/linked.mp4", "../../../../../../elsewhere/a.mp4", "project:../../elsewhere/a.mp4"]) {
      await expect(assembleCut(root, sky, { media: asked }), asked).rejects.toMatchObject({ code: "bad-input", message: expect.stringMatching(/outside the (shot|film)/) });
    }
    expect((await assembleCut(root, sky, { media: "assets/video/same.mp4" })).frames).toBe(24);
  });

  it("does not read a source or an effect's file that leads out, and says which", async () => {
    copyFileSync(join(media, "a.mp4"), join(outside, "a.mp4"));
    writeFileSync(join(outside, "look.cube"), LUT);
    symlinkSync(join(outside, "a.mp4"), join(skyDir(), "assets/video/linked.mp4"));
    copyFileSync(join(media, "a.mp4"), join(skyDir(), "assets/video/own.mp4"));
    const { cut } = await assembleCut(root, sky, { media: "assets/video/own.mp4" });
    const clip = cut.tracks[0]!.clips[0]!;
    writeCut(root, sky, { ...cut, tracks: [{ ...cut.tracks[0]!, clips: [{ ...clip, source: { path: "assets/video/linked.mp4" } }] }] });
    expect(resolveCut(root, sky, readCut(root, sky).cut!, { quality: "final" }).problems).toEqual([expect.objectContaining({ code: "outside", severity: "error", path: "$.tracks[0].clips[0].source" })]);

    for (const file of ["../../../../../../elsewhere/look.cube", "../../elsewhere/look.cube"]) {
      writeCut(root, sky, { ...cut, tracks: [{ ...cut.tracks[0]!, clips: [{ ...clip, effects: [{ type: "lut", params: { file } }] }] }] });
      const problems = await checkUnitCut(root, sky);
      expect(problems.filter((p) => p.severity === "error"), file).toEqual([expect.objectContaining({ code: "outside", path: "$.tracks[0].clips[0].effects[0].params.file" })]);
      await expect(renderUnitFrame(root, sky, 0), file).rejects.toThrow(/outside/);
    }
    // One of the shot's own is used as before.
    writeFileSync(join(skyDir(), "assets/look.cube"), LUT);
    writeCut(root, sky, { ...cut, tracks: [{ ...cut.tracks[0]!, clips: [{ ...clip, effects: [{ type: "lut", params: { file: "assets/look.cube" } }] }] }] });
    expect((await checkUnitCut(root, sky)).filter((p) => p.severity === "error")).toEqual([]);
  }, 60_000);

  it("reads a clip the footage's log says is a link, while the file there is the size it was", async () => {
    const original = join(outside, "a.mp4");
    copyFileSync(join(media, "a.mp4"), original);
    const { clip } = await ingestFootage(root, "tide", original, { link: true, sheet: false, segments: false, proxy: false });
    const { cut } = await assembleCut(root, sky, { media: `project:${clip.path}` });
    expect(resolveCut(root, sky, cut, { quality: "final" }).problems).toEqual([]);
    writeFileSync(original, "another file");
    expect(resolveCut(root, sky, cut, { quality: "final" }).problems).toEqual([expect.objectContaining({ code: "outside" })]);
  });
});

it("a render's line that waits to be written is not taken from a folder that leads out", async () => {
  const line = { type: "deliverable-current-changed", actor: "pi", episode: sky, data: { renderId: "r" } };
  writeFileSync(join(outside, "r.journal-pending.json"), JSON.stringify(line));
  linkOut(join(skyDir(), "output"));
  expect(await settleRenderJournal(skyDir())).toEqual([]);
  expect(readdirSync(outside)).toEqual(["r.journal-pending.json"]);
});

describe("a clip's name", () => {
  it.each(["take..2.mp4", "take%02d.mp4", "take *.mp4"])("is a name: %s is cut, looked at and rendered", async (name) => {
    copyFileSync(join(media, "a.mp4"), join(skyDir(), "assets/video", name));
    await assembleCut(root, sky, { media: `assets/video/${name}` });
    expect((await checkUnitCut(root, sky)).filter((p) => p.severity === "error")).toEqual([]);
    expect((await renderUnitFrame(root, sky, 0)).frame).toBe(0);
    expect((await renderUnit(root, sky)).frames).toBe(24);
  }, 60_000);

  it("stands for no other picture: one that is not there is not there, and one that is is the one shown", async () => {
    const picture = (file: string, colour: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${colour}:s=160x90`, "-frames:v", "1", "-update", "1", file]);
    picture(join(outside, "a01.png"), "red");
    symlinkSync(outside, join(skyDir(), "assets/images/away"), "dir");
    await expect(assembleCut(root, sky, { media: "assets/images/away/a%02d.png" })).rejects.toMatchObject({ code: "bad-input" });
    picture(join(skyDir(), "assets/images/a01.png"), "red");
    await expect(assembleCut(root, sky, { media: "assets/images/a%02d.png" })).rejects.toMatchObject({ code: "missing-file" });
    picture(join(media, "own.png"), "blue");
    copyFileSync(join(media, "own.png"), join(skyDir(), "assets/images/a%02d.png"));
    await assembleCut(root, sky, { media: "assets/images/a%02d.png" });
    const shown = join(root, (await renderUnitFrame(root, sky, 0)).path);
    const [red, , blue] = execFileSync("ffmpeg", ["-loglevel", "error", "-i", shown, "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "-"]);
    expect([red! < 60, blue! > 200]).toEqual([true, true]);
  });
});

describe("a film whose footage/ is a link to where its owner keeps it", () => {
  it("has its cut checked, looked at, previewed and rendered from the clips of its log, and nothing written there", async () => {
    const { clip } = await ingestFootage(root, "tide", join(media, "a.mp4"));
    await assembleCut(root, sky, { media: `project:${clip.path}` });
    const kept = join(outside, "footage");
    renameSync(join(root, "tide/footage"), kept);
    symlinkSync(kept, join(root, "tide/footage"), "dir");
    const listed = readdirSync(kept, { recursive: true }).map(String).sort();

    expect((await checkUnitCut(root, sky)).filter((p) => p.severity === "error")).toEqual([]);
    await renderUnitFrame(root, sky, 0);
    for (const quality of ["preview", "final"] as const) expect((await renderUnit(root, sky, { quality })).frames).toBe(24);
    expect((await assembleCut(root, sky, { media: `project:${clip.path}`, replace: true })).frames).toBe(24);

    const other = join(media, "b.mp4");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=0.5", other]);
    for (const link of [false, true]) await expect(ingestFootage(root, "tide", other, { link })).rejects.toMatchObject({ code: "bad-input", message: expect.stringMatching(/Make footage\/ a folder inside the film, and bring an original too large to keep twice in with "link"/) });
    expect(readdirSync(kept, { recursive: true }).map(String).sort()).toEqual(listed);

    // Only as the log has it: another file at that path, one the log does not hold, and one that leads out again are not read.
    copyFileSync(join(media, "a.mp4"), join(kept, "media/unlogged.mp4"));
    await expect(assembleCut(root, sky, { media: "project:footage/media/unlogged.mp4", replace: true })).rejects.toMatchObject({ code: "bad-input" });
    const at = join(root, "tide", clip.path);
    rmSync(at);
    copyFileSync(join(media, "a.mp4"), join(outside, "same.mp4"));
    symlinkSync(join(outside, "same.mp4"), at);
    expect((await checkUnitCut(root, sky)).map((p) => p.code)).toContain("outside");
    rmSync(at);
    writeFileSync(at, "another");
    expect((await checkUnitCut(root, sky)).map((p) => p.code)).toContain("outside");
    expect(existsSync(at)).toBe(true);
  }, 90_000);
});

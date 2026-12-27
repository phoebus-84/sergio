/**
 * What makes and cuts a film writes inside its units, and reads there what a
 * cut names (ADR-0104): a link that leads out is refused before anything is
 * made, and a link that stays inside is followed as before.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assembleCut, checkUnitCut, createFilm, createScene, createShot, editCut, ingestFootage, readCut, readFootage, renderUnit, renderUnitFrame, resolveCut, settleRenderJournal, shotUnit, writeCut,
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
    expect(() => createFilm(root, { slug: "ebb", title: "Ebb" })).toThrow(/symbolic link is there, and leads to nothing/);
    rmSync(join(root, "tide/scenes"));
    mkdirSync(join(root, "tide/scenes/010-shore/shots"), { recursive: true });
    writeFileSync(join(root, "tide/scenes/010-shore/scene.yaml"), "title: The shore\n");
    symlinkSync(join(outside, "not-there"), join(root, "tide/scenes/030-ebb"), "dir");
    symlinkSync(join(outside, "not-there"), join(root, "tide/scenes/010-shore/shots/030-ebb"), "dir");
    expect(() => createScene(root, { film: "tide", slug: "030-ebb", title: "Ebb" })).toThrow(/leads to nothing/);
    expect(() => createShot(root, { film: "tide", scene: "010-shore", slug: "030-ebb", title: "Ebb", source: "stock" })).toThrow(/leads to nothing/);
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
  const line = { renderId: "final-1-0a1b2c3d", frames: 12, cutRevision: 1, actor: "pi", correlationId: "step" };
  for (const folder of ["journal", "."]) {
    mkdirSync(join(outside, folder), { recursive: true });
    writeFileSync(join(outside, folder, "final-1-0a1b2c3d.json"), JSON.stringify(line));
  }
  const waiting = join(skyDir(), ".cut/journal");
  rmSync(join(skyDir(), ".cut"), { recursive: true, force: true });
  mkdirSync(join(skyDir(), ".cut"));
  linkOut(waiting);
  expect(await settleRenderJournal(skyDir())).toEqual([]);
  rmSync(join(skyDir(), ".cut"), { recursive: true });
  linkOut(join(skyDir(), ".cut"));
  expect(await settleRenderJournal(skyDir())).toEqual([]);
  expect(readdirSync(outside).sort()).toEqual(["final-1-0a1b2c3d.json", "journal"]);
  expect(readdirSync(join(outside, "journal"))).toEqual(["final-1-0a1b2c3d.json"]);
});

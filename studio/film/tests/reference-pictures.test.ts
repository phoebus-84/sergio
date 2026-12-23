// A picture kept as a reference only never becomes material of a film
// (ADR-0095): each door it could come in by refuses it, in a plain sentence.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { referenceRecordPath, validateResearch } from "@studio/contracts/src/research.mjs";
import {
  assembleCut, checkUnitCut, createFilm, createScene, createShot, cutPath, cutStatus, editCut, filmUnit, ingestFootage, readCut, readFootage, renderUnit,
  sceneUnit, shotUnit, writeCut, type CutTimeline,
} from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
/** A 2×2 PNG FFmpeg reads. */
const STILL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64");
const SENTENCE = /is kept as a reference only: it is a frame of «A made-up film» \(D\. Rector, 1975\)\. It is there to be looked at, and never becomes part of a production/;

let root: string;
const shot = shotUnit("tide", "010-shore", "010-sky");
const film = () => join(root, "tide");
const shotDir = () => join(film(), "scenes", "010-shore", "shots", "010-sky");

/** A still kept in a level's references/, with its record. */
function keep(level: string, id = "ferry", use: "reference-only" | "free" = "reference-only", provided = {}): string {
  const picture = join(level, "references", `${id}.png`);
  mkdirSync(dirname(picture), { recursive: true });
  writeFileSync(picture, STILL);
  writeFileSync(join(level, referenceRecordPath(id)), JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id, use, useSetBy: "human",
    file: { path: `references/${id}.png`, hash: `sha256:${createHash("sha256").update(STILL).digest("hex")}`, bytes: STILL.length, mime: "image/png", width: 2, height: 2 },
    from: { kind: "film", title: "A made-up film", director: "D. Rector", year: 1975 }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human", ...provided,
  }));
  return picture;
}
const cutOf = (source: { path: string } | { project: string }): CutTimeline => ({
  apiVersion: "studio.video/v1alpha1", kind: "CutTimeline", unit: shot, revision: 0, format: { id: "hd-24", width: 1920, height: 1080, fps: 24 },
  tracks: [{ id: "v1", kind: "video", role: "picture", clips: [{ id: "take", source, at: 0, duration: 24 }] }],
}) as unknown as CutTimeline;
const copyTo = (from: string, to: string): string => {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  return to;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "film-references-"));
  createFilm(root, { slug: "tide", title: "Tide", format: "hd-24" });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a picture kept as a reference only", () => {
  it("does not come in as footage, from where it is kept or as a copy on the machine, and leaves nothing", async () => {
    const picture = keep(film());
    const copy = copyTo(picture, join(root, "elsewhere", "holiday.png"));
    for (const file of [picture, copy]) {
      for (const link of [false, true]) await expect(ingestFootage(root, "tide", file, { link, origin: "camera" })).rejects.toMatchObject({ code: "reference-only", message: expect.stringMatching(SENTENCE) });
    }
    expect(readFootage(root, "tide")).toEqual([]);
    expect(existsSync(join(film(), "footage", "media"))).toBe(false);
  });

  it("is not what a shot's cut is assembled from, named or found in its assets", async () => {
    const picture = keep(film());
    await expect(assembleCut(root, shot, { media: "project:references/ferry.png" })).rejects.toMatchObject({ code: "reference-only", message: expect.stringMatching(SENTENCE) });
    copyTo(picture, join(shotDir(), "assets", "images", "take.png"));
    await expect(assembleCut(root, shot, { media: "assets/images/take.png" })).rejects.toThrow(SENTENCE);
    await expect(assembleCut(root, shot)).rejects.toThrow(/^assets\/images\/take\.png is kept as a reference only/);
    expect(readCut(root, shot).exists).toBe(false);
  });

  it.skipIf(!hasFfmpeg)("is passed over for the newest picture that may be used", async () => {
    const own = join(shotDir(), "assets", "images", "own.png");
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, Buffer.concat([STILL, Buffer.from("mine")]));
    utimesSync(own, 1, 1);
    copyTo(keep(film()), join(shotDir(), "assets", "images", "take.png"));
    expect((await assembleCut(root, shot)).cut.tracks[0]!.clips[0]!.source).toEqual({ path: "assets/images/own.png" });
  });

  it("is not put in a cut by an edit or a write, whoever writes", () => {
    keep(shotDir());
    const clip = { id: "still", source: { path: "references/ferry.png" }, duration: 24 };
    for (const editor of ["agent", "person"] as const) {
      expect(() => editCut(root, shot, [{ op: "add-clip", track: "v1", clip }], { editor })).toThrow(SENTENCE);
      expect(() => writeCut(root, shot, cutOf({ path: "references/ferry.png" }), { by: editor })).toThrow(SENTENCE);
    }
    expect(readCut(root, shot).exists).toBe(false);
  });

  it("stops the check, the status and the render of a cut written outside the tools, which can still be edited to take it out", async () => {
    keep(film());
    mkdirSync(dirname(cutPath(root, shot)), { recursive: true });
    writeFileSync(cutPath(root, shot), JSON.stringify({ ...cutOf({ project: "references/ferry.png" }), revision: 1 }));
    expect(await checkUnitCut(root, shot)).toContainEqual(expect.objectContaining({ code: "reference-only", severity: "error", path: "$.tracks[0].clips[0].source", message: expect.stringMatching(SENTENCE) }));
    expect(cutStatus(root, shot)).toMatchObject({ state: "blocked", reason: expect.stringMatching(SENTENCE) });
    await expect(renderUnit(root, shot)).rejects.toThrow(SENTENCE);
    editCut(root, shot, [{ op: "set-marker", marker: { id: "m", at: 1, label: "here" } as never }], { editor: "agent" });
    editCut(root, shot, [{ op: "remove-clip", clip: "take" }], { editor: "agent" });
    expect((await checkUnitCut(root, shot)).filter((p) => p.code === "reference-only")).toEqual([]);
  });

  it("is in no preview either, by an older render of a shot made before the record was", async () => {
    // A render that was there: its video, its pointer and the cut it was made of.
    const output = join(shotDir(), "output");
    mkdirSync(output, { recursive: true });
    const picture = copyTo(keep(film()), join(shotDir(), "assets", "images", "take.png"));
    rmSync(join(film(), referenceRecordPath("ferry")));
    writeCut(root, shot, cutOf({ path: "assets/images/take.png" }));
    writeFileSync(join(output, "final-1.mp4"), "an older render");
    writeFileSync(join(output, "final-1.cut.json"), JSON.stringify(readCut(root, shot).cut));
    writeFileSync(join(output, "current.json"), JSON.stringify({ renderId: "final-1", path: "final-1.mp4", fingerprint: "older", frames: 24, durationSeconds: 1, createdAt: "2026-01-01T00:00:00Z" }));
    const scene = sceneUnit("tide", "010-shore");
    writeCut(root, scene, { ...cutOf({ path: "x" }), unit: scene, tracks: [{ id: "v1", kind: "video", role: "picture", clips: [{ id: "sky", source: { unit: "010-sky" }, at: 0, duration: 24 }] }] } as unknown as CutTimeline);
    expect((await checkUnitCut(root, scene, "preview")).filter((p) => p.severity === "error" && p.code === "reference-only")).toEqual([]);
    keep(film());
    const refused = expect.objectContaining({ code: "reference-only", severity: "error", message: expect.stringMatching(SENTENCE) });
    expect(await checkUnitCut(root, scene, "preview")).toContainEqual(refused);
    await expect(renderUnit(root, scene, { quality: "preview", cascade: false })).rejects.toThrow(SENTENCE);
    // Taken out of the shot's cut since, it is in that render still.
    writeFileSync(picture, "another picture");
    expect(await checkUnitCut(root, scene, "preview")).not.toContainEqual(refused);
    copyTo(join(film(), "references", "ferry.png"), join(shotDir(), "assets", "images", "old.png"));
    writeFileSync(join(output, "final-1.cut.json"), JSON.stringify(cutOf({ path: "assets/images/old.png" })));
    expect(await checkUnitCut(root, scene, "preview")).toContainEqual(refused);
  });

  it("is refused by the same doors when film-grab gave it, as footage, in a cut that is assembled, edited or written, and in a render", async () => {
    const picture = keep(shotDir(), "ferry", "reference-only", {
      useSetBy: "engine", terms: "the site does not own it",
      from: { kind: "film", title: "A made-up film", director: "D. Rector", year: 1975, provider: "film-grab", itemId: "6-111750", pageUrl: "https://film-grab.com/a-made-up-film/" },
    });
    expect(validateResearch("ReferencePicture", JSON.parse(readFileSync(join(shotDir(), referenceRecordPath("ferry")), "utf-8")))).toEqual([]);
    copyTo(picture, join(shotDir(), "assets", "images", "take.png"));
    await expect(ingestFootage(root, "tide", picture, { origin: "camera" })).rejects.toThrow(SENTENCE);
    await expect(assembleCut(root, shot)).rejects.toThrow(SENTENCE);
    const source = { path: "assets/images/take.png" };
    expect(() => editCut(root, shot, [{ op: "add-clip", track: "v1", clip: { id: "still", source, duration: 24 } }], { editor: "person" })).toThrow(SENTENCE);
    expect(() => writeCut(root, shot, cutOf(source), { by: "person" })).toThrow(SENTENCE);
    mkdirSync(dirname(cutPath(root, shot)), { recursive: true });
    writeFileSync(cutPath(root, shot), JSON.stringify({ ...cutOf(source), revision: 1 }));
    await expect(renderUnit(root, shot)).rejects.toThrow(SENTENCE);
  });

  it("is refused at every level of the film, wherever in it the record is", () => {
    copyTo(keep(shotDir()), join(film(), "assets", "images", "a.png"));
    copyTo(keep(shotDir()), join(film(), "scenes", "010-shore", "assets", "images", "a.png"));
    for (const unit of [filmUnit("tide"), sceneUnit("tide", "010-shore")]) expect(() => writeCut(root, unit, { ...cutOf({ path: "assets/images/a.png" }), unit })).toThrow(SENTENCE);
  });
});

it("a picture of one's own said to be free is used as any other; so is one whose record is gone", () => {
  keep(film(), "mine", "free");
  expect(writeCut(root, shot, cutOf({ project: "references/mine.png" })).revision).toBe(1);
  keep(film(), "ferry");
  expect(() => writeCut(root, shot, cutOf({ project: "references/ferry.png" }))).toThrow(SENTENCE);
  unlinkSync(join(film(), referenceRecordPath("ferry")));
  expect(writeCut(root, shot, cutOf({ project: "references/ferry.png" })).revision).toBe(2);
});

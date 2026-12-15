// The revision a stored cut is named by (#249, #250): a whole number from 1
// that can still be counted on by one, else 0, as for no cut. A revision at
// Number.MAX_SAFE_INTEGER or past it cannot guard a write: there, one more is
// the same number, and two writers that read it would both pass.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilmError, createFilm, createScene, cutPath, cutStatus, editCut, readCut, revisionOf, sceneUnit, writeCut } from "../src/index.js";

describe("a stored cut's revision", () => {
  let root: string;
  const scene = sceneUnit("tide", "010");
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "film-revision-"));
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010", title: "Shore" });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("is its own only when a whole number from 1 that one more still counts", () => {
    const cut = { revision: 3 } as never;
    expect(revisionOf(cut)).toBe(3);
    for (const revision of [0, -2, 1.5, "two", null, undefined, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
      expect(revisionOf({ revision } as never), String(revision)).toBe(0);
    }
    expect(revisionOf(null)).toBe(0);
  });

  it("guards a cut stored at the largest safe revision as one with none", () => {
    const cut = editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#101010" }, duration: 24 } }]).cut;
    writeFileSync(cutPath(root, scene), JSON.stringify({ ...cut, revision: Number.MAX_SAFE_INTEGER }));
    expect(cutStatus(root, scene).cut.revision).toBeNull();
    expect(() => writeCut(root, scene, cut, { expectedRevision: Number.MAX_SAFE_INTEGER })).toThrow(FilmError);
    expect(writeCut(root, scene, cut, { expectedRevision: 0 }).revision).toBe(1);
    expect(readCut(root, scene).cut?.revision).toBe(1);
  });
});

// What of files somebody named is not a stage's (doors.mjs `heldFiles`): it asks
// nothing of a project the files are not in, whose disk may not answer.

import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { heldFiles } from "../src/doors.mjs";

test("a manifest's link is followed in the project asked, and in no other", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "held-files-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const film of ["near", "far"]) {
    const scenes = path.join(root, film, "scenes");
    for (const scene of ["one", "two"]) fs.mkdirSync(path.join(scenes, scene, "artifacts"), { recursive: true });
    fs.writeFileSync(path.join(root, film, "film.yaml"), "title: F\n");
    fs.writeFileSync(path.join(scenes, "one/artifacts/really.yaml"), "title: S\n");
    fs.symlinkSync(path.join(scenes, "one/artifacts/really.yaml"), path.join(scenes, "two/scene.yaml"));
  }
  const followed = [];
  const { realpath } = fs.promises;
  t.mock.method(fs.promises, "realpath", (at, ...rest) => { followed.push(String(at)); return realpath(at, ...rest); });
  // Of another scene of the film too: its manifest is this file.
  assert.deepEqual(await heldFiles(root, [path.join(root, "near/scenes/one/artifacts/really.yaml"), path.join(root, "near/scenes/one/artifacts/other.yaml")]), ["unit-manifest", null]);
  assert.ok(followed.includes(path.join(root, "near/scenes/two/scene.yaml")));
  assert.deepEqual(followed.filter((at) => at.startsWith(path.join(root, "far"))), []);
});

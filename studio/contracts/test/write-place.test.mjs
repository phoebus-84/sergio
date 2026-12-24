// Where a file of a unit is written, links followed: the async form and the
// sync one answer and refuse alike (ADR-0104). The guard's own cases are the
// agent's to test (trust-guards-links.test.ts), whose tools hand them on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { climbs } from "../src/path-guard.mjs";
import { PathRefused, writePlace, writePlaceSync } from "../src/write-place.mjs";

test("a file about to be written has its real place in the unit, or a refusal, in both forms", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "write-place-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = path.join(root, "library"), unit = path.join(library, "lessons"), outside = path.join(root, "elsewhere");
  for (const dir of [path.join(unit, "kept"), outside]) await mkdir(dir, { recursive: true });
  await symlink("kept", path.join(unit, "same"), "dir");
  await symlink(outside, path.join(unit, "away"), "dir");
  await symlink(path.join(outside, "not-there"), path.join(unit, "dangling"));
  await symlink(outside, path.join(library, "moved"), "dir");
  const ask = async (dir, target) => {
    const one = await writePlace(library, dir, path.join(dir, target)).catch((error) => error);
    let other;
    try { other = writePlaceSync(library, dir, path.join(dir, target)); } catch (error) { other = error; }
    if (one instanceof Error) assert.deepEqual([other.name, other.code], [one.name, one.code]);
    else assert.equal(other, one);
    return one;
  };
  assert.equal(await ask(unit, "new/a.png"), path.join(unit, "new", "a.png"));
  assert.equal(await ask(unit, "same/a.png"), path.join(unit, "kept", "a.png"));
  // Two dots in a name are a name; a part of the path that is `..` climbs, even where it would come back.
  for (const name of ["take..2.mp4", "a..b/..c", "same/x..y.wav"]) assert.equal(typeof await ask(unit, name), "string", name);
  assert.deepEqual(["take..2.mp4", "..a/b..", "a/../b", "a\\..\\b", ".."].map(climbs), [false, false, true, true, true]);
  for (const [dir, target, code] of [[unit, "away/a.png", "PATH_LINK_ESCAPE"], [unit, "dangling", "PATH_LINK_ESCAPE"], [unit, "../a.png", "PATH_TRAVERSAL"], [path.join(library, "moved"), "a.png", "PATH_LINK_ESCAPE"]]) {
    const refused = await ask(dir, target);
    assert.ok(refused instanceof PathRefused, target);
    assert.equal(refused.code, code, target);
  }
});

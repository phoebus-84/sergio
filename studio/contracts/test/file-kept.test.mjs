// What a change replaces is kept as bytes of its own, which nothing changes
// after, and what a unit's kept versions take can be asked (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { deleteFile, restoreFile, writeFiles } from "../src/file-history.mjs";
import { keptVersions } from "../src/file-revisions.mjs";

async function film(t) {
  const root = await mkdtemp(path.join(tmpdir(), "file-kept-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "tide");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "film.yaml"), "title: Tide\n");
  const history = { root, unit: { channel: "tide", series: "_", episode: "_" }, origin: "agent" };
  const store = (name) => path.join(dir, ".revisions", name);
  const ids = async (name) => (await readdir(store(name)).catch(() => [])).filter((id) => !id.endsWith(".meta.json")).sort();
  return { root, dir, history, store, ids, write: (name, text) => writeFiles(history, [{ path: name, content: Buffer.from(text) }]) };
}

/** Take reflinks away, as a file system without them does. */
function withoutReflinks(t) {
  const real = fsp.copyFile;
  fsp.copyFile = async (from, to, mode = 0) => {
    if (mode & fsp.constants.COPYFILE_FICLONE_FORCE) throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" });
    return real(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.copyFile = real; syncBuiltinESMExports(); });
}

for (const [change, how] of [["replaced", (at) => at.write("clip.txt", "new")], ["deleted", (at) => deleteFile(at.history, { path: "clip.txt" })]]) {
  test(`a file ${change} while a program has it open, or another name for it: what is kept is not what they write`, async (t) => {
    const at = await film(t);
    withoutReflinks(t);
    const clip = path.join(at.dir, "clip.txt");
    await writeFile(clip, "one");
    const { ino } = await stat(clip);
    const program = await open(clip, "a");
    await how(at);
    await program.appendFile(" and more");
    await program.close();
    const [id] = await at.ids("clip.txt");
    const kept = path.join(at.store("clip.txt"), id);
    assert.equal(await readFile(kept, "utf-8"), "one");
    assert.notEqual((await stat(kept)).ino, ino);
    assert.equal((await stat(kept)).nlink, 1);
  });
}

test("a file someone else has another name for is kept apart: what they write through it changes nothing kept", async (t) => {
  const at = await film(t);
  withoutReflinks(t);
  const theirs = path.join(at.root, "theirs.md");
  await writeFile(theirs, "one");
  await link(theirs, path.join(at.dir, "a.md"));
  await at.write("a.md", "two");
  await writeFile(theirs, "written since");
  const [id] = await at.ids("a.md");
  assert.equal(await readFile(path.join(at.store("a.md"), id), "utf-8"), "one");
});

test("a kept version whose bytes are not those its id says is not put back, and says so; kept again, it is mended", async (t) => {
  const at = await film(t);
  await at.write("a.md", "one");
  const { mtime } = await stat(path.join(at.dir, "a.md"));
  await at.write("a.md", "two");
  const [id] = await at.ids("a.md");
  const kept = path.join(at.store("a.md"), id);
  await writeFile(kept, "scribbled over");
  assert.deepEqual(await restoreFile(at.history, { path: "a.md", id }), { outcome: "damaged", path: "a.md", id });
  assert.equal(await readFile(path.join(at.dir, "a.md"), "utf-8"), "two");
  assert.deepEqual(await at.ids("a.md"), [id]);
  // The same content, of the same time, replaced once more: the store has it whole again.
  await writeFile(path.join(at.dir, "a.md"), "one");
  await utimes(path.join(at.dir, "a.md"), mtime, mtime);
  await at.write("a.md", "three");
  assert.equal(await readFile(kept, "utf-8"), "one");
  assert.equal((await restoreFile(at.history, { path: "a.md", id })).outcome, "restored");
});

test("what a unit's kept versions take is said for all and for each file, largest first, and nothing is removed", async (t) => {
  const at = await film(t);
  assert.deepEqual(await keptVersions(at.dir), { count: 0, bytes: 0, files: [] });
  for (const text of ["1", "22", "333"]) await at.write("a.md", text);
  await at.write("assets/images/s1.png", "x".repeat(100));
  await deleteFile(at.history, { path: "assets/images/s1.png" });
  const all = await keptVersions(at.dir);
  assert.deepEqual([all.count, all.bytes], [3, 103]);
  assert.deepEqual(all.files.map(({ path: name, count, bytes }) => ({ name, count, bytes })), [
    { name: "assets/images/s1.png", count: 1, bytes: 100 }, { name: "a.md", count: 2, bytes: 3 },
  ]);
  for (const file of all.files) assert.ok(file.oldest <= file.newest && !Number.isNaN(Date.parse(file.oldest)));
  assert.equal((await at.ids("a.md")).length, 2);
});

test("a store that is a link, or holds one, leads nowhere: another unit's versions are not this one's", async (t) => {
  const at = await film(t);
  await at.write("a.md", "one");
  await at.write("a.md", "two");
  const other = path.join(at.root, "other");
  await mkdir(other);
  await symlink(path.join(at.dir, ".revisions"), path.join(other, ".revisions"));
  assert.deepEqual(await keptVersions(other), { count: 0, bytes: 0, files: [] });
  await rm(path.join(other, ".revisions"));
  await mkdir(path.join(other, ".revisions"));
  await symlink(at.store("a.md"), path.join(other, ".revisions", "a.md"));
  assert.deepEqual(await keptVersions(other), { count: 0, bytes: 0, files: [] });
});

// What a change replaces is kept without being copied where it can be, and
// what a unit's kept versions take can be asked (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { deleteFile, revisionOf, writeFiles } from "../src/file-history.mjs";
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

/** Refuse a reflink, as a file system without them does, and count the copies made; the rest as it is. */
function withoutReflinks(t, { links = true } = {}) {
  const real = { copyFile: fsp.copyFile, link: fsp.link };
  const copies = [];
  fsp.copyFile = async (from, to, mode = 0) => {
    if (mode & fsp.constants.COPYFILE_FICLONE_FORCE) throw Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" });
    copies.push(String(from));
    return real.copyFile(from, to);
  };
  if (!links) fsp.link = async () => { throw Object.assign(new Error("EPERM"), { code: "EPERM", syscall: "link" }); };
  syncBuiltinESMExports();
  t.after(() => { Object.assign(fsp, real); syncBuiltinESMExports(); });
  return copies;
}

test("a large file replaced or deleted is kept as it is, under another name, and none of it is copied", async (t) => {
  const { dir, history, store, ids } = await film(t);
  const copies = withoutReflinks(t);
  const clip = path.join(dir, "clip.mp4");
  const made = async (at, size) => { const file = await open(at, "w"); await file.truncate(size); await file.close(); };
  await made(clip, 64 * 1024 ** 2);
  const { ino } = await stat(clip);
  await made(path.join(dir, "new.tmp"), 32 * 1024 ** 2);
  assert.equal((await writeFiles(history, [{ path: "clip.mp4", temporary: path.join(dir, "new.tmp") }])).outcome, "written");
  const [kept] = await ids("clip.mp4");
  assert.equal((await stat(path.join(store("clip.mp4"), kept))).ino, ino);
  const after = (await stat(clip)).ino;
  assert.equal((await deleteFile(history, { path: "clip.mp4" })).outcome, "deleted");
  assert.ok((await Promise.all((await ids("clip.mp4")).map((id) => stat(path.join(store("clip.mp4"), id))))).some((one) => one.ino === after));
  assert.deepEqual(copies, []);
});

test("where no hard link can be made the previous content is copied, and kept all the same", async (t) => {
  const at = await film(t);
  await at.write("a.md", "one");
  const copies = withoutReflinks(t, { links: false });
  assert.equal((await at.write("a.md", "two")).outcome, "written");
  assert.deepEqual(copies, [path.join(at.dir, "a.md")]);
  const [id] = await at.ids("a.md");
  assert.equal(await readFile(path.join(at.store("a.md"), id), "utf-8"), "one");
});

test("a file someone else has another name for is copied: what they write through it changes nothing kept", async (t) => {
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

test("a change that kept the file and was refused, and the file written in place since: the store says only what it holds", async (t) => {
  const at = await film(t);
  withoutReflinks(t);
  await at.write("a.md", "one");
  // The change fails once the file is kept: it is one file by two names.
  const real = fsp.rename;
  fsp.rename = async (from, to) => {
    if (String(to).endsWith(`${path.sep}a.md`)) throw Object.assign(new Error("EIO"), { code: "EIO", syscall: "rename" });
    return real(from, to);
  };
  syncBuiltinESMExports();
  await assert.rejects(at.write("a.md", "two"));
  fsp.rename = real;
  syncBuiltinESMExports();
  await writeFile(path.join(at.dir, "a.md"), "edited in place");
  assert.equal((await at.write("a.md", "three")).outcome, "written");
  const kept = await at.ids("a.md");
  assert.deepEqual(kept.map((id) => id.split("__")[1]), [revisionOf("edited in place")]);
  assert.equal(await readFile(path.join(at.store("a.md"), kept[0]), "utf-8"), "edited in place");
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

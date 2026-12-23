// What a change replaces is kept as bytes of its own, which nothing changes
// after, and what a unit's kept versions take can be asked (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { deleteFile, restoreFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { listRevisions, noLongerKept, recordRevision, removeHalfKept, revisionFile } from "../src/file-revisions.mjs";
import { unitSpace } from "../src/unit-space.mjs";
import { temporaryFor } from "../src/write-temporary.mjs";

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

const keptOfFilm = async (at, slug = "tide") => (await unitSpace(at.root, { channel: slug, series: "_", episode: "_" })).keptVersions;

test("what a unit's kept versions take is said for all and for each file, largest first, and nothing is removed", async (t) => {
  const at = await film(t);
  assert.partialDeepStrictEqual(await keptOfFilm(at), { count: 0, bytes: 0, files: [], oldest: null });
  for (const text of ["1", "22", "333"]) await at.write("a.md", text);
  await at.write("assets/images/s1.png", "x".repeat(100));
  await deleteFile(at.history, { path: "assets/images/s1.png" });
  const all = await keptOfFilm(at);
  assert.deepEqual([all.count, all.bytes], [3, 103]);
  assert.deepEqual(all.files.map(({ path: name, count, bytes }) => ({ name, count, bytes })), [
    { name: "assets/images/s1.png", count: 1, bytes: 100 }, { name: "a.md", count: 2, bytes: 3 },
  ]);
  for (const file of all.files) assert.ok(file.oldest <= file.newest && !Number.isNaN(Date.parse(file.oldest)));
  assert.equal((await at.ids("a.md")).length, 2);
});

/** A folder that is not the unit's, with a kept version of a.md in it as a store has them. */
async function elsewhere(t, at) {
  const outside = `${at.root}-outside`;
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(path.join(outside, "a.md"), { recursive: true });
  const id = `2026-01-01T00-00-00-000Z__${revisionOf("theirs")}`;
  await writeFile(path.join(outside, "a.md", id), "theirs");
  await writeFile(path.join(outside, "a.md", `${id}.meta.json`), JSON.stringify({ id, createdAt: "2026-01-01T00:00:00.000Z", size: 6, revision: revisionOf("theirs"), contentAvailable: true, reason: "edit" }));
  await writeFile(path.join(outside, "a.md", path.basename(temporaryFor("keeping"))), "half");
  const holds = async () => (await readdir(outside, { recursive: true })).sort();
  return { outside, id, holds };
}

for (const [what, link] of [["a unit's .revisions", (dir, outside) => symlink(outside, path.join(dir, ".revisions"))], ["a file's folder in it", async (dir, outside) => {
  await mkdir(path.join(dir, ".revisions"));
  await symlink(path.join(outside, "a.md"), path.join(dir, ".revisions", "a.md"));
}]]) {
  test(`${what} that is a link is refused: nothing is kept, restored, listed or removed through it`, async (t) => {
    const at = await film(t);
    const { outside, id, holds } = await elsewhere(t, at);
    const before = await holds();
    await writeFile(path.join(at.dir, "a.md"), "mine");
    await link(at.dir, outside);
    const refused = { code: "ENGINE_FOLDER" };
    await assert.rejects(at.write("a.md", "new"), refused);
    await assert.rejects(deleteFile(at.history, { path: "a.md" }), refused);
    await assert.rejects(restoreFile(at.history, { path: "a.md", id }), refused);
    const places = [{ levelDir: at.dir, key: "a.md" }];
    await assert.rejects(recordRevision(places, path.join(at.dir, "a.md")), refused);
    await assert.rejects(removeHalfKept(places, async () => undefined), refused);
    await assert.rejects(listRevisions(places), refused);
    await assert.rejects(revisionFile(places, id), refused);
    assert.equal(await readFile(path.join(at.dir, "a.md"), "utf-8"), "mine");
    assert.deepEqual(await holds(), before);
  });
}

test("a kept version that is itself a link is none: nothing is read through it", async (t) => {
  const at = await film(t);
  const { outside, id } = await elsewhere(t, at);
  await at.write("a.md", "mine");
  await mkdir(at.store("a.md"), { recursive: true });
  for (const name of [id, `${id}.meta.json`]) await symlink(path.join(outside, "a.md", name), path.join(at.store("a.md"), name));
  assert.deepEqual(await restoreFile(at.history, { path: "a.md", id }), { outcome: "unknown", path: "a.md" });
  assert.deepEqual(await listRevisions([{ levelDir: at.dir, key: "a.md" }]), []);
  // Nor is a record written through one, to a file that is not there yet.
  const { mtime } = await stat(path.join(at.dir, "a.md"));
  const next = `${mtime.toISOString().replace(/[:.]/g, "-")}__${revisionOf("mine")}`;
  await symlink(path.join(outside, "made.json"), path.join(at.store("a.md"), `${next}.meta.json`));
  await at.write("a.md", "new");
  assert.equal((await readdir(outside)).includes("made.json"), false);
});

test("a store that is a link is not measured, and a link in one is not followed: another unit's versions are not this one's", async (t) => {
  const at = await film(t);
  await at.write("a.md", "one");
  await at.write("a.md", "two");
  const other = path.join(at.root, "other");
  await mkdir(other);
  await writeFile(path.join(other, "film.yaml"), "title: Other\n");
  await symlink(path.join(at.dir, ".revisions"), path.join(other, ".revisions"));
  await assert.rejects(keptOfFilm(at, "other"), { code: "ENGINE_FOLDER" });
  await rm(path.join(other, ".revisions"));
  await mkdir(path.join(other, ".revisions"));
  await symlink(at.store("a.md"), path.join(other, ".revisions", "a.md"));
  assert.partialDeepStrictEqual(await keptOfFilm(at, "other"), { count: 0, bytes: 0, files: [] });
});

test("a kept version whose bytes are gone is said to be no longer kept, by the list and by a restore, and not to be unknown", async (t) => {
  const at = await film(t);
  await at.write("a.md", "one");
  await at.write("a.md", "two");
  const [id] = await at.ids("a.md");
  const places = [{ levelDir: at.dir, key: "a.md" }];
  assert.equal(await noLongerKept(places, id), null);
  await rm(path.join(at.store("a.md"), id));
  assert.deepEqual(await noLongerKept(places, id), { droppedAt: null });
  assert.deepEqual((await listRevisions(places)).map((one) => [one.id, one.contentAvailable]), [[id, false]]);
  assert.deepEqual(await restoreFile(at.history, { path: "a.md", id }), { outcome: "not-kept", path: "a.md", id, droppedAt: null });
  assert.equal(await readFile(path.join(at.dir, "a.md"), "utf-8"), "two");
});

// A unit's file changed as history keeps it, called as a tool calls it: by
// the unit and the path in it, with no gateway (ADR-0084).

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changeTogether, deleteFile, makeFolder, moveFile, restoreFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { revisionOfFile } from "../src/file-revisions.mjs";
import { parseJournal } from "../src/journal.mjs";
import { isWriteTemporary } from "../src/write-temporary.mjs";
import { decidesBy } from "../src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

const UNIT = { channel: "lessons", series: "physics", episode: "tides" };

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "file-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "lessons", "series", "physics", "episodes", "tides");
  await mkdir(dir, { recursive: true });
  const lines = async () => parseJournal(await readFile(path.join(dir, "journal", "events.jsonl"), "utf-8").catch(() => ""), { strict: true });
  return { root, dir, lines, history: { root, unit: UNIT, origin: "agent", writer: "pi" }, text: (name) => readFile(path.join(dir, name), "utf-8") };
}

test("a file written in a unit keeps what it replaces, and the journal says it, by whom", async (t) => {
  const { dir, history, lines, text } = await library(t);
  const [first] = (await writeFiles(history, [{ path: "assets/a.png", content: Buffer.from("one") }])).files;
  assert.equal(first.previous, null);
  const result = await writeFiles(history, [{ path: "assets/a.png", content: Buffer.from("two"), expected: first.revision }]);
  assert.equal(result.outcome, "written");
  assert.equal(await text("assets/a.png"), "two");
  const { id } = result.files[0].previous;
  assert.equal(await readFile(path.join(dir, ".revisions", "assets", "a.png", id), "utf-8"), "one");
  const line = (await lines()).at(-1);
  assert.deepEqual([line.type, line.actor, line.episodeRef], ["file-changed", "pi", UNIT]);
  assert.deepEqual(line.data, { change: "written", path: "assets/a.png", kind: "file", revision: revisionOf("two"), previous: id, origin: "agent" });

  const back = await restoreFile(history, { path: "assets/a.png", id, expected: revisionOf("two") });
  assert.equal(back.outcome, "restored");
  assert.equal(await text("assets/a.png"), "one");
  assert.equal((await deleteFile(history, { path: "assets/a.png" })).outcome, "deleted");
  assert.deepEqual((await lines()).map((l) => l.data.change), ["written", "written", "restored", "deleted"]);
});

test("bytes already on disk are moved into place, with the mode of what they replace", async (t) => {
  const { root, dir, history, text } = await library(t);
  const made = path.join(root, "made.tmp");
  await writeFile(path.join(dir, "run.sh"), "one", { mode: 0o755 });
  await writeFile(made, "two", { mode: 0o600 });
  // Refused, the caller's file is still the caller's.
  const stale = await writeFiles(history, [{ path: "run.sh", temporary: made, expected: revisionOf("not it") }]);
  assert.equal(stale.outcome, "stale");
  assert.equal(await readFile(made, "utf-8"), "two");

  const result = await writeFiles(history, [{ path: "run.sh", temporary: made }]);
  assert.equal(result.files[0].revision, revisionOf("two"));
  assert.equal(await text("run.sh"), "two");
  assert.equal((await stat(path.join(dir, "run.sh"))).mode & 0o777, 0o755);
  await assert.rejects(stat(made));
  assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith(".sergio-write")), []);
});

test("a file whose name is as long as a name can be is written, moved and deleted, and its leftovers found", async (t) => {
  const { dir, history, text } = await library(t);
  const [name, to] = ["a", "b"].map((letter) => letter.repeat(252) + ".md");
  for (const content of ["one", "two"]) assert.equal((await writeFiles(history, [{ path: name, content: Buffer.from(content) }])).outcome, "written");
  // Stopped before it was certain: moved beside itself, and never put back.
  const back = withCalls(t, { rename: (call) => async (from, at) => {
    if (at.endsWith(".sergio-removed") || from.endsWith(".sergio-removing")) throw Object.assign(new Error("EIO"), { code: "EIO", syscall: "rename" });
    return call(from, at);
  }, link: failing("EIO", () => true) });
  await assert.rejects(deleteFile(history, { path: name }));
  back();
  const [hidden] = (await readdir(dir)).filter((entry) => entry.endsWith(".sergio-removing"));
  assert.ok(isWriteTemporary(hidden));
  // Another file's change leaves it, its own puts it back.
  assert.equal((await writeFiles(history, [{ path: to, content: Buffer.from("other") }])).outcome, "written");
  assert.ok((await readdir(dir)).includes(hidden));
  assert.equal((await deleteFile(history, { path: to })).outcome, "deleted");
  assert.equal((await moveFile(history, { from: name, to })).outcome, "moved");
  assert.equal(await text(to), "two");
  assert.equal((await deleteFile(history, { path: to })).outcome, "deleted");
  assert.deepEqual((await readdir(dir)).sort(), [".revisions", "journal"]);
});

test("the level's own folder is there already, and is no file", async (t) => {
  const { history } = await library(t);
  assert.equal((await makeFolder(history, { path: "." })).outcome, "exists");
  assert.equal((await writeFiles(history, [{ path: ".", content: Buffer.from("x") }])).outcome, "not-a-file");
  assert.equal((await writeFiles(history, [{ path: ".", content: Buffer.from("x"), create: true }])).outcome, "exists");
});

test("several files are decided before any is written", async (t) => {
  const { dir, history, lines } = await library(t);
  await mkdir(path.join(dir, "sub"));
  const refused = await writeFiles(history, [{ path: "a.md", content: Buffer.from("a") }, { path: "sub", content: Buffer.from("b") }]);
  assert.deepEqual(refused, { outcome: "not-a-file", path: "sub" });
  await assert.rejects(stat(path.join(dir, "a.md")));
  assert.deepEqual(await lines(), []);
});

test("a path out of the unit, an engine's record and a unit that is not there are refused", async (t) => {
  const { dir, history, lines } = await library(t);
  const content = Buffer.from("x");
  assert.equal((await writeFiles(history, [{ path: "../other/a.md", content }])).outcome, "outside");
  assert.equal((await writeFiles(history, [{ path: "journal/events.jsonl", content }])).outcome, "record");
  // The locks its writers hold: one removed would let two in.
  await mkdir(path.join(dir, ".locks"));
  await writeFile(path.join(dir, ".locks", "YnVkZ2V0.lock"), "{}");
  assert.deepEqual((await writeFiles(history, [{ path: ".locks/a.lock", content }])).hit, { path: ".locks/a.lock", record: "locks" });
  for (const name of [".locks/YnVkZ2V0.lock", ".locks"]) assert.equal((await deleteFile(history, { path: name, recursive: true })).outcome, "record");
  assert.equal((await restoreFile(history, { path: ".locks/YnVkZ2V0.lock", id: "x" })).outcome, "record");
  assert.equal(await readFile(path.join(dir, ".locks", "YnVkZ2V0.lock"), "utf-8"), "{}");
  assert.equal((await writeFiles({ ...history, unit: { ...UNIT, episode: "nobody" } }, [{ path: "a.md", content }])).outcome, "no-unit");
  assert.equal((await writeFiles({ ...history, unit: { ...UNIT, episode: ".." } }, [{ path: "a.md", content }])).outcome, "no-unit");
  assert.deepEqual(await lines(), []);
});

test("nothing is replaced nor deleted whose content cannot be kept", async (t) => {
  const { dir, history, lines, text } = await library(t);
  await writeFile(path.join(dir, "a.png"), "one");
  // The store's folder for the file cannot be made: a file is in its place.
  await mkdir(path.join(dir, ".revisions"));
  await writeFile(path.join(dir, ".revisions", "a.png"), "in the way");
  await assert.rejects(writeFiles(history, [{ path: "a.png", content: Buffer.from("two") }]));
  await assert.rejects(deleteFile(history, { path: "a.png" }));
  assert.equal(await text("a.png"), "one");
  assert.deepEqual(await lines(), []);
});

/** Replace calls of node:fs/promises, as every module sees them, while the test runs. */
function withCalls(t, calls) {
  const real = { ...fsp };
  Object.assign(fsp, Object.fromEntries(Object.entries(calls).map(([name, make]) => [name, make(real[name])])));
  syncBuiltinESMExports();
  const back = () => { Object.assign(fsp, real); syncBuiltinESMExports(); };
  t.after(back);
  return back;
}
const failing = (code, when) => (call) => async (...args) => {
  if (when(...args)) throw Object.assign(new Error(code), { code, syscall: "test" });
  return call(...args);
};

test("a change that fails leaves the caller's file where it was, as it was", async (t) => {
  const { root, dir, history, lines, text } = await library(t);
  const made = path.join(root, "made.tmp");
  await writeFile(path.join(dir, "run.sh"), "one", { mode: 0o755 });
  await writeFile(made, "two", { mode: 0o600 });
  const isFinal = (from, to) => to === path.join(dir, "run.sh") || to.endsWith("/run.sh");
  for (const calls of [
    { rename: failing("EIO", isFinal) },
    // From another file system: copied, not linked.
    { rename: failing("EIO", isFinal), link: failing("EXDEV", () => true) },
  ]) {
    const back = withCalls(t, calls);
    await assert.rejects(writeFiles(history, [{ path: "run.sh", temporary: made }]), { code: "EIO" });
    back();
    assert.deepEqual([await text("run.sh"), await readFile(made, "utf-8")], ["one", "two"]);
    assert.equal((await stat(made)).mode & 0o777, 0o600);
    assert.deepEqual((await readdir(dir)).filter((name) => /sergio-/.test(name)), []);
  }
  assert.deepEqual(await lines(), []);

  // Copied from another file system, it is removed once the change is made.
  const back = withCalls(t, { link: failing("EXDEV", () => true) });
  assert.equal((await writeFiles(history, [{ path: "run.sh", temporary: made }])).outcome, "written");
  back();
  assert.equal(await text("run.sh"), "two");
  await assert.rejects(stat(made), { code: "ENOENT" });
});

test("a caller's file that is a link, or no regular file, is refused before anything moves", async (t) => {
  const { root, dir, history, lines, text } = await library(t);
  await writeFile(path.join(dir, "a.png"), "one");
  await writeFile(path.join(root, "outside.png"), "outside");
  await symlink("outside.png", path.join(root, "link.tmp"));
  await mkdir(path.join(root, "folder.tmp"));
  for (const name of ["link.tmp", "folder.tmp"]) {
    const temporary = path.join(root, name);
    assert.deepEqual(await writeFiles(history, [{ path: "b.png", content: Buffer.from("b") }, { path: "a.png", temporary }]), { outcome: "not-a-file", path: "a.png", temporary });
    await lstat(temporary);
  }
  assert.equal(await text("a.png"), "one");
  await assert.rejects(stat(path.join(dir, "b.png")));
  assert.deepEqual(await lines(), []);
});

test("a file given as its own new content, by its name or a hard link, stays", async (t) => {
  const { root, dir, history, text } = await library(t);
  await writeFile(path.join(dir, "a.png"), "one");
  assert.equal((await writeFiles(history, [{ path: "a.png", temporary: path.join(dir, "a.png") }])).outcome, "written");
  assert.equal(await text("a.png"), "one");
  await link(path.join(dir, "a.png"), path.join(root, "same.tmp"));
  assert.equal((await writeFiles(history, [{ path: "a.png", temporary: path.join(root, "same.tmp") }])).outcome, "written");
  assert.equal(await text("a.png"), "one");
  await assert.rejects(stat(path.join(root, "same.tmp")));
  assert.deepEqual((await readdir(dir)).filter((name) => /sergio-/.test(name)), []);
});

test("a file is moved inside its unit, wherever a link leads, and a link is moved as it is (ADR-0104)", async (t) => {
  const { root, dir, history, lines, text } = await library(t);
  const outside = path.join(root, "elsewhere");
  await mkdir(path.join(outside, "in"), { recursive: true });
  await writeFile(path.join(outside, "theirs.md"), "theirs");
  await writeFile(path.join(dir, "mine.md"), "mine");
  await symlink(outside, path.join(dir, "away"), "dir");
  const listed = async () => (await readdir(outside, { recursive: true })).sort();
  for (const [from, to] of [["mine.md", "away/mine.md"], ["mine.md", "away/new/mine.md"], ["away/theirs.md", "theirs.md"], ["away/in", "in"]]) {
    assert.equal((await moveFile(history, { from, to })).outcome, "outside", `${from} → ${to}`);
  }
  assert.deepEqual(await listed(), ["in", "theirs.md"]);
  assert.equal(await text("mine.md"), "mine");
  assert.deepEqual(await lines(), []);

  assert.equal((await moveFile(history, { from: "away", to: "links/away" })).outcome, "moved");
  assert.equal((await lstat(path.join(dir, "links", "away"))).isSymbolicLink(), true);
  await mkdir(path.join(dir, "assets", "kept"), { recursive: true });
  await symlink("kept", path.join(dir, "assets", "same"), "dir");
  assert.equal((await moveFile(history, { from: "mine.md", to: "assets/same/mine.md" })).outcome, "moved");
  assert.equal(await text("assets/kept/mine.md"), "mine");
});

/** A pipe at `file`, with a process that gives `content` to whoever reads it: who waits on it is let go, and has read an ordinary file's content. */
async function fedPipe(t, file, content) {
  fs.rmSync(file, { force: true });
  execFileSync("mkfifo", [file]);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../scripts/lib/fed-pipe.mjs", import.meta.url)), file, Buffer.from(content).toString("base64")], { stdio: "ignore" });
  const over = new Promise((resolve) => { child.on("close", resolve); });
  const stop = () => { child.kill("SIGKILL"); return over; };
  t.after(stop);
  return stop;
}

test("what is no regular file has no revision, and is not waited on", { skip: process.platform === "win32" }, async (t) => {
  const { dir } = await library(t);
  const pipe = path.join(dir, "pipe");
  await fedPipe(t, pipe, "one");
  for (const at of [pipe, "/dev/zero"]) await assert.rejects(revisionOfFile(at), { code: "NOT_A_REGULAR_FILE" });
  await assert.rejects(revisionOfFile(dir), { code: "EISDIR" });
  await assert.rejects(revisionOfFile(path.join(dir, "none")), { code: "ENOENT" });
});

test("a change made against a revision is refused when what is looked at is no file, whatever is there after", { skip: process.platform === "win32" }, async (t) => {
  const { dir, history, text, lines } = await library(t);
  const [first] = (await writeFiles(history, [{ path: "a.md", content: Buffer.from("zero") }])).files;
  const { previous: { id } } = (await writeFiles(history, [{ path: "a.md", content: Buffer.from("one") }])).files[0];
  assert.equal(first.revision, revisionOf("zero"));
  const file = path.join(dir, "a.md");
  const expected = revisionOf("one");
  const changes = {
    write: [() => writeFiles(history, [{ path: "a.md", content: Buffer.from("two"), expected }]), "not-a-file"],
    restore: [() => restoreFile(history, { path: "a.md", id, expected }), "not-a-file"],
    delete: [() => deleteFile(history, { path: "a.md", expected }), "stale"],
    "a step": [() => changeTogether(history, [{ path: "a.md", put: { content: Buffer.from("two") }, expected }]), "not-a-file"],
  };
  const there = { "a folder": () => fs.mkdirSync(file), "a pipe": () => execFileSync("mkfifo", [file]) };
  const open = fs.open;
  t.after(() => { fs.open = open; syncBuiltinESMExports(); });
  for (const [what, make] of Object.entries(there)) for (const [name, [change, outcome]] of Object.entries(changes)) {
    await writeFile(file, "one");
    const count = (await lines()).length;
    let looks = 0;
    // There as the change looks at what it was made against; and by the time it writes, somebody's own work.
    fs.open = (at, flags, mode, done) => {
      if (String(at) !== fs.realpathSync(dir) + "/a.md" || ++looks > 1) return open(at, flags, mode, done);
      fs.rmSync(file);
      make();
      // Whoever waits on the pipe is let go, with nothing in it.
      const feed = what === "a pipe" ? fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NONBLOCK) : null;
      return open(at, flags, mode, (...answer) => {
        fs.rmSync(file, { recursive: true });
        fs.writeFileSync(file, "theirs");
        if (feed !== null) fs.closeSync(feed);
        done(...answer);
      });
    };
    const refused = await change();
    fs.open = open;
    assert.equal(looks > 0, true);
    assert.deepEqual([refused.outcome, refused.path, await text("a.md"), (await lines()).length], [outcome, "a.md", "theirs", count], `${name}, ${what}`);
  }
  // Asked that nothing be there, and something is: said so, whatever it is.
  fs.rmSync(file);
  execFileSync("mkfifo", [file]);
  const refused = await writeFiles(history, [{ path: "a.md", content: Buffer.from("two"), expected: null }]);
  assert.deepEqual([refused.outcome, refused.stale.currentRevision], ["stale", null]);
});

test("a file that becomes a pipe as it is looked at under the locks is refused, nothing is changed, and the locks are given back", { skip: process.platform === "win32" }, async (t) => {
  const { dir, history, text, lines } = await library(t);
  await writeFiles(history, [{ path: "a.md", content: Buffer.from("one") }, { path: "b.md", content: Buffer.from("one") }]);
  const changes = {
    "one a step counts on": () => changeTogether(history, [{ path: "a.md", put: { as: revisionOf("one") } }, { path: "b.md", put: { content: Buffer.from("two") } }]),
    "one a step changes": () => changeTogether(history, [{ path: "a.md", put: { content: Buffer.from("two") }, expected: revisionOf("one") }, { path: "b.md", put: { content: Buffer.from("two") } }]),
    "one written over": () => writeFiles(history, [{ path: "a.md", content: Buffer.from("two"), expected: revisionOf("one") }]),
  };
  const open = fs.open;
  t.after(() => { fs.open = open; syncBuiltinESMExports(); });
  for (const [what, change] of Object.entries(changes)) {
    const count = (await lines()).length;
    let stop;
    fs.open = (file, ...rest) => {
      if (path.basename(String(file)) === "a.md") stop ??= fedPipe(t, path.join(dir, "a.md"), "one");
      return open(file, ...rest);
    };
    const refused = await change();
    fs.open = open;
    assert.deepEqual([refused.outcome, refused.path], ["not-a-file", "a.md"], what);
    await (await stop)();
    await rm(path.join(dir, "a.md"));
    await writeFile(path.join(dir, "a.md"), "one");
    assert.deepEqual([await text("b.md"), (await lines()).length], ["one", count], what);
    // Waiting for no lock: they are free.
    assert.equal((await writeFiles({ ...history, waitMs: 0 }, [{ path: "a.md", content: Buffer.from("one"), expected: revisionOf("one") }])).outcome, "written");
    assert.equal((await changeTogether({ ...history, waitMs: 0 }, [{ path: "b.md", put: { as: revisionOf("one") } }])).outcome, "same");
  }
});

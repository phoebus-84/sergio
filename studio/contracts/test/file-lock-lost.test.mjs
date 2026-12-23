// A holder that lost its lock never writes, and what a crash leaves is
// cleaned (ADR-0084). The other process is a real one, stopped with SIGSTOP
// at a named step of its change: just before or after one call of
// `node:fs/promises`, which it wraps. Leases are injected short, a clock that
// jumped is injected, and nothing here sleeps for a real lease.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deleteFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { parseJournal } from "../src/journal.mjs";

const UNIT = { channel: "lessons", series: "physics", episode: "tides" };
const HISTORY = new URL("../src/file-history.mjs", import.meta.url).href;
const HOUR = 3_600_000;
/** Short enough to outlive in a test, long enough that a busy machine renews in it. */
const TTL = 1_000;

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "file-lock-lost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "lessons", "series", "physics", "episodes", "tides");
  await mkdir(dir, { recursive: true });
  const text = (name) => readFile(path.join(dir, name), "utf-8");
  const lines = async () => parseJournal(await text("journal/events.jsonl").catch(() => ""), { strict: true }).map((line) => line.data);
  /** Every content kept of a file. */
  const kept = async (name) => {
    const store = path.join(dir, ".revisions", name);
    const ids = (await readdir(store).catch(() => [])).filter((id) => !id.endsWith(".meta.json"));
    return (await Promise.all(ids.map((id) => readFile(path.join(store, id), "utf-8")))).sort();
  };
  /** Everything of the library that is no content: what a change must not leave. */
  const left = async () => (await readdir(root, { recursive: true })).filter((name) => /\.sergio-(write|removed)$|\.lock/.test(path.basename(name)) && name !== ".locks");
  return { root, dir, text, lines, kept, left, history: { root, unit: UNIT, origin: "agent" } };
}

/**
 * Another process that makes `change` and says how it ended. `wrap` is
 * source that sees `fsp` (node:fs/promises, whose calls it may replace),
 * `freeze()` (stop this process until it is continued) and `ms(n)`.
 */
function other(t, { root }, change, { wrap = "", clock = `{ ttlMs: ${TTL} }` } = {}) {
  const source = `
    import fsp from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const { writeFiles, deleteFile, restoreFile } = await import(${JSON.stringify(HISTORY)});
    const ms = (n) => new Promise((resolve) => setTimeout(resolve, n));
    const freeze = () => { process.stdout.write("frozen\\n"); process.kill(process.pid, "SIGSTOP"); };
    const real = { ...fsp };
    ${wrap}
    syncBuiltinESMExports();
    const history = { root: ${JSON.stringify(root)}, unit: ${JSON.stringify(UNIT)}, origin: "agent", lockClock: ${clock} };
    const result = await (${change}).catch((error) => ({ outcome: "threw " + error.message }));
    process.stdout.write("ended " + JSON.stringify(result) + "\\n");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  let said = "";
  child.stdout.on("data", (chunk) => (said += chunk));
  const closed = new Promise((resolve) => child.on("close", resolve));
  return {
    child,
    says: async (word) => {
      while (!said.includes(word)) {
        if (child.exitCode !== null) throw new Error(`the other process ended without saying ${word}: ${said}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    result: async () => {
      await closed;
      return JSON.parse(/^ended (.*)$/m.exec(said)[1]);
    },
  };
}

const WRITE = `writeFiles(history, [{ path: "a.md", content: Buffer.from("theirs") }])`;
/** Freeze once, before or after the call named, when \`when\` holds of its arguments. */
const freezing = (call, when, side = "before") => `
  let done = false;
  fsp.${call} = async (...args) => {
    const now = !done && (${when})(...args);
    if (now && "${side}" === "before") { done = true; freeze(); }
    const answer = await real.${call}(...args);
    if (now && "${side}" === "after") { done = true; freeze(); }
    return answer;
  };`;

// Each step of a write at which the process can stop, the last one after it
// asked whether it holds the lock.
for (const [step, wrap] of [
  ["as it keeps the earlier content", freezing("copyFile", "() => true", "after")],
  ["before it makes the new file", freezing("writeFile", "(file) => String(file).endsWith('.sergio-write')")],
  ["between asking the lock and the rename", freezing("rename", "(from, to) => to.endsWith('a.md')")],
]) {
  test(`a writer frozen ${step} never writes over the one that took its lock`, async (t) => {
    const at = await library(t);
    await writeFile(path.join(at.dir, "a.md"), "first");
    const frozen = other(t, at, WRITE, { wrap });
    await frozen.says("frozen");
    const mine = await writeFiles({ ...at.history, lockClock: { ttlMs: TTL } }, [{ path: "a.md", content: Buffer.from("mine") }]);
    assert.equal(mine.outcome, "written");
    frozen.child.kill("SIGCONT");
    assert.deepEqual(await frozen.result(), { outcome: "busy", path: "a.md" });
    assert.equal(await at.text("a.md"), "mine");
    assert.deepEqual(await at.kept("a.md"), ["first"]);
    const lines = await at.lines();
    assert.deepEqual(lines.map((line) => line.revision), [revisionOf("mine")]);
    assert.ok(lines[0].previous.endsWith(revisionOf("first")));
    assert.deepEqual(await at.left(), []);
  });
}

test("a writer frozen after its rename has made its change, and both lines name what they replaced", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.dir, "a.md"), "first");
  const frozen = other(t, at, WRITE, { wrap: freezing("rename", "(from, to) => to.endsWith('a.md')", "after") });
  await frozen.says("frozen");
  assert.equal((await writeFiles({ ...at.history, lockClock: { ttlMs: TTL } }, [{ path: "a.md", content: Buffer.from("mine") }])).outcome, "written");
  frozen.child.kill("SIGCONT");
  assert.equal((await frozen.result()).outcome, "written");
  assert.deepEqual(await at.kept("a.md"), ["first", "theirs"]);
  const replaced = Object.fromEntries((await at.lines()).map((line) => [line.revision, line.previous.split("__")[1]]));
  assert.deepEqual(replaced, { [revisionOf("theirs")]: revisionOf("first"), [revisionOf("mine")]: revisionOf("theirs") });
});

for (const [step, wrap] of [
  ["as it keeps the content", freezing("copyFile", "() => true", "after")],
  ["between asking the lock and taking the file away", freezing("rename", "(from) => from.endsWith('a.md')")],
]) {
  test(`a delete frozen ${step} never deletes what another wrote since`, async (t) => {
    const at = await library(t);
    await writeFile(path.join(at.dir, "a.md"), "first");
    const frozen = other(t, at, `deleteFile(history, { path: "a.md" })`, { wrap });
    await frozen.says("frozen");
    assert.equal((await writeFiles({ ...at.history, lockClock: { ttlMs: TTL } }, [{ path: "a.md", content: Buffer.from("mine") }])).outcome, "written");
    frozen.child.kill("SIGCONT");
    assert.deepEqual(await frozen.result(), { outcome: "busy", path: "a.md" });
    assert.equal(await at.text("a.md"), "mine");
    assert.deepEqual((await at.lines()).map((line) => line.change), ["written"]);
    assert.deepEqual(await at.left(), []);
  });
}

test("a restore and a folder's delete that lost their lock change nothing", async (t) => {
  const at = await library(t);
  const quick = { ...at.history, lockClock: { ttlMs: TTL } };
  await writeFile(path.join(at.dir, "a.md"), "first");
  const { files: [{ previous }] } = await writeFiles(quick, [{ path: "a.md", content: Buffer.from("second") }]);
  const restore = other(t, at, `restoreFile(history, { path: "a.md", id: ${JSON.stringify(previous.id)} })`, { wrap: freezing("rename", "(from, to) => to.endsWith('a.md')") });
  await restore.says("frozen");
  assert.equal((await writeFiles(quick, [{ path: "a.md", content: Buffer.from("mine") }])).outcome, "written");
  restore.child.kill("SIGCONT");
  assert.equal((await restore.result()).outcome, "busy");
  assert.equal(await at.text("a.md"), "mine");

  await mkdir(path.join(at.dir, "sub"));
  await writeFile(path.join(at.dir, "sub", "b.md"), "b");
  const folder = other(t, at, `deleteFile(history, { path: "sub", recursive: true })`, { wrap: freezing("readdir", "(dir, options) => String(dir).endsWith('sub') && !options", "after") });
  await folder.says("frozen");
  assert.equal((await writeFiles(quick, [{ path: "sub/b.md", content: Buffer.from("mine") }])).outcome, "written");
  folder.child.kill("SIGCONT");
  assert.equal((await folder.result()).outcome, "busy");
  assert.equal(await at.text("sub/b.md"), "mine");
});

test("of several files, a lock lost between two says which were written", async (t) => {
  const at = await library(t);
  for (const name of ["a.md", "b.md"]) await writeFile(path.join(at.dir, name), "first");
  const frozen = other(t, at, `writeFiles(history, ["a.md", "b.md"].map((path) => ({ path, content: Buffer.from("theirs") })))`,
    { wrap: freezing("rename", "(from, to) => to.endsWith('b.md')") });
  await frozen.says("frozen");
  assert.equal((await writeFiles({ ...at.history, lockClock: { ttlMs: TTL } }, [{ path: "b.md", content: Buffer.from("mine") }])).outcome, "written");
  frozen.child.kill("SIGCONT");
  const result = await frozen.result();
  assert.deepEqual([result.outcome, result.path, result.written.map((file) => file.path)], ["busy", "b.md", ["a.md"]]);
  assert.deepEqual([await at.text("a.md"), await at.text("b.md")], ["theirs", "mine"]);
  assert.deepEqual((await at.lines()).map((line) => line.path).sort(), ["a.md", "b.md"]);
});

test("a writer whose renewals stall stops when its lease runs out by its own clock, whoever has the lock", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.dir, "a.md"), "first");
  // The lock is opened to be renewed, and that never comes back in time; the
  // copy takes two leases. Nobody else wants the file.
  const stalled = other(t, at, WRITE, { clock: "{ ttlMs: 400 }", wrap: `
    fsp.open = async (...args) => { await ms(1_600); return real.open(...args); };
    fsp.copyFile = async (...args) => { await real.copyFile(...args); await ms(800); };` });
  assert.deepEqual(await stalled.result(), { outcome: "busy", path: "a.md" });
  assert.equal(await at.text("a.md"), "first");
  assert.deepEqual(await at.lines(), []);
});

test("a renewal the system refuses is tried again, and the change is made", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.dir, "a.md"), "first");
  const once = other(t, at, WRITE, { clock: "{ ttlMs: 2_400 }", wrap: `
    let failed = false;
    fsp.open = async (...args) => {
      if (failed) return real.open(...args);
      failed = true;
      throw Object.assign(new Error("EIO"), { code: "EIO", syscall: "open" });
    };
    fsp.copyFile = async (...args) => { await real.copyFile(...args); await ms(3_200); };` });
  assert.equal((await once.result()).outcome, "written");
  assert.equal(await at.text("a.md"), "theirs");
});

test("a clock that jumped an hour ahead: the lock is taken, and its first holder changes nothing", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.dir, "a.md"), "first");
  // The holder is not frozen, only slow, and its own lease has not run out: 30 s, the real one.
  const slow = other(t, at, WRITE, { clock: "{}", wrap: `
    fsp.copyFile = async (...args) => {
      await real.copyFile(...args);
      process.stdout.write("copied\\n");
      await new Promise((resolve) => process.stdin.once("data", resolve));
      process.stdin.destroy();
    };` });
  await slow.says("copied");
  const mine = await writeFiles({ ...at.history, waitMs: 2_000, lockClock: { now: () => Date.now() + HOUR } }, [{ path: "a.md", content: Buffer.from("mine") }]);
  assert.equal(mine.outcome, "written");
  slow.child.stdin.write("go\n");
  assert.deepEqual(await slow.result(), { outcome: "busy", path: "a.md" });
  assert.equal(await at.text("a.md"), "mine");
  assert.deepEqual(await at.kept("a.md"), ["first"]);
  assert.equal((await at.lines()).length, 1);
});

test("a clock set back an hour: a dead holder's lock is taken once it is seen unchanged for a lease", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.root, ".locks"));
  await writeFile(path.join(at.root, ".locks", "dead.lock"), JSON.stringify({ token: "dead", resource: at.dir, expiresAt: new Date(Date.now() + HOUR).toISOString() }));
  let mono = 0;
  const change = (waitMs) => writeFiles({ ...at.history, waitMs, lockClock: { monotonic: () => (mono += 1_000) } }, [{ path: "a.md", content: Buffer.from("x") }]);
  assert.equal((await change(5_000)).outcome, "busy");
  assert.equal((await change(undefined)).outcome, "written");
});

test("what killed changes left of a file is removed by its next change, and nothing of another file's", async (t) => {
  const at = await library(t);
  const quick = { ...at.history, lockClock: { ttlMs: TTL } };
  for (const name of ["a.md", "b.md"]) await writeFile(path.join(at.dir, name), "first");
  for (const [call, when] of [
    ["copyFile", "() => true"], // a copy to keep, whole and not yet named
    ["rename", "(from, to) => to.endsWith('a.md')"], // a file written and not renamed
  ]) {
    const killed = other(t, at, WRITE, { wrap: freezing(call, when, call === "copyFile" ? "after" : "before") });
    await killed.says("frozen");
    killed.child.kill("SIGKILL");
    await new Promise((resolve) => killed.child.on("close", resolve));
    assert.equal((await at.left()).filter((name) => name.endsWith(".sergio-write")).length, 1, call);
    assert.equal((await writeFiles(quick, [{ path: "a.md", content: Buffer.from(call) }])).outcome, "written");
    assert.deepEqual(await at.left(), []);
  }
  // A delete killed with the file moved beside itself: its content is kept.
  const killed = other(t, at, `deleteFile(history, { path: "a.md" })`, { wrap: freezing("rename", "(from) => from.endsWith('a.md')", "after") });
  await killed.says("frozen");
  killed.child.kill("SIGKILL");
  await new Promise((resolve) => killed.child.on("close", resolve));
  const [aside] = (await readdir(at.dir)).filter((name) => name.endsWith(".sergio-removed"));
  await writeFile(path.join(at.dir, aside), "another's");
  // A live writer's of the file beside, and one of a name that only starts the same.
  const live = other(t, at, `writeFiles(history, [{ path: "b.md", content: Buffer.from("live") }])`, { wrap: freezing("rename", "(from, to) => to.endsWith('b.md')") });
  await live.says("frozen");
  await writeFile(path.join(at.dir, ".a.md.5.1.2.sergio-write"), "of a.md.5");
  assert.equal((await writeFiles({ ...at.history, lockClock: { ttlMs: 10 * TTL }, waitMs: 11 * TTL }, [{ path: "a.md", content: Buffer.from("last") }])).outcome, "written");
  assert.ok((await at.kept("a.md")).includes("another's"));
  const names = (await readdir(at.dir)).filter((name) => /\.sergio-/.test(name));
  assert.equal(names.length, 2);
  assert.ok(names.includes(".a.md.5.1.2.sergio-write") && names.some((name) => name.startsWith(".b.md.")));
});

test("a link is deleted as the link, and leaves nothing", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.dir, "a.md"), "first");
  await symlink("a.md", path.join(at.dir, "link.md"));
  assert.equal((await deleteFile(at.history, { path: "link.md" })).outcome, "deleted");
  await assert.rejects(stat(path.join(at.dir, "link.md")));
  assert.equal(await at.text("a.md"), "first");
  assert.deepEqual(await at.left(), []);
});

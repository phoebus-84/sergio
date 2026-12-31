// One change of a file at a time across processes (ADR-0084): the gateway
// and the agent's tools write the same unit from two processes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deleteFile, writeFiles } from "../src/file-history.mjs";
import { MOVES_FILE } from "../src/library-moves.mjs";
import { isNameHeld, withLibraryLocks, withNameHeld } from "../src/file-locks.mjs";
import { readLock, reclaimLock, releaseLock, renewLock, takeLock } from "../src/lock-file.mjs";
import { parseJournal } from "../src/journal.mjs";
import { decidesBy } from "../src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

const UNIT = { channel: "lessons", series: "physics", episode: "tides" };
const HISTORY = new URL("../src/file-history.mjs", import.meta.url).href;
const LOCKS = new URL("../src/file-locks.mjs", import.meta.url).href;
/** The locks held in a library: what its `.locks` has beside the count of its moves. */
const locksIn = async (root) => (await readdir(path.join(root, ".locks"))).filter((name) => name !== MOVES_FILE);

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "file-locks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "lessons", "series", "physics", "episodes", "tides");
  await mkdir(dir, { recursive: true });
  return { root, dir, history: { root, unit: UNIT, origin: "agent" } };
}

/** Another process running `source`, a module's text: its end, and what it says line by line. */
function process_(t, source) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  let said = "";
  child.stdout.on("data", (chunk) => (said += chunk));
  const ended = new Promise((resolve) => child.on("close", resolve));
  const says = async (word) => {
    for (;;) {
      if (said.includes(word)) return;
      if (child.exitCode !== null) throw new Error(`the other process ended without saying ${word}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { child, ended, says };
}

/** A process that takes the lock of `key` and holds it until its input ends. */
const holding = (t, root, key) => process_(t, `
  import { withLibraryLocks } from ${JSON.stringify(LOCKS)};
  await withLibraryLocks(${JSON.stringify(root)}, [${JSON.stringify(key)}], async () => {
    console.log("held");
    await new Promise((resolve) => process.stdin.on("end", resolve).resume());
  });
`);

test("two processes adding to one file lose nothing of each other's", async (t) => {
  const { root, dir } = await library(t);
  await writeFile(path.join(dir, "count.txt"), "0");
  const add = `
    import { readFile } from "node:fs/promises";
    import { revisionOf, writeFiles } from ${JSON.stringify(HISTORY)};
    for (let done = 0; done < 25;) {
      const text = await readFile(${JSON.stringify(path.join(dir, "count.txt"))}, "utf-8");
      const result = await writeFiles({ root: ${JSON.stringify(root)}, unit: ${JSON.stringify(UNIT)}, origin: "agent" },
        [{ path: "count.txt", content: Buffer.from(String(Number(text) + 1)), expected: revisionOf(text) }]);
      if (result.outcome === "written") done += 1;
      else if (result.outcome !== "stale") throw new Error(result.outcome);
    }
  `;
  assert.deepEqual(await Promise.all([process_(t, add).ended, process_(t, add).ended]), [0, 0]);
  assert.equal(await readFile(path.join(dir, "count.txt"), "utf-8"), "50");
  // Each line names the content before it: the history is one chain.
  const lines = parseJournal(await readFile(path.join(dir, "journal", "events.jsonl"), "utf-8"), { strict: true });
  assert.equal(lines.length, 50);
  lines.forEach((line, i) => i > 0 && assert.ok(line.data.previous.endsWith(lines[i - 1].data.revision)));
  assert.deepEqual(await locksIn(root), []);
});

test("a change waits for another process that holds the file, or a folder of it, and is refused when it does not come free", async (t) => {
  const { root, dir, history } = await library(t);
  await mkdir(path.join(dir, "assets"));
  await writeFile(path.join(dir, "assets", "a.png"), "one");
  for (const [held, change] of [
    ["assets/a.png", (more) => writeFiles({ ...history, ...more }, [{ path: "assets/a.png", content: Buffer.from("two") }])],
    ["assets", (more) => writeFiles({ ...history, ...more }, [{ path: "assets/a.png", content: Buffer.from("three") }])],
    ["assets/a.png", (more) => deleteFile({ ...history, ...more }, { path: "assets", recursive: true })],
  ]) {
    const other = holding(t, root, path.join(dir, held));
    await other.says("held");
    const before = await readFile(path.join(dir, "assets", "a.png"), "utf-8");
    assert.equal((await change({ waitMs: 100 })).outcome, "busy");
    assert.equal(await readFile(path.join(dir, "assets", "a.png"), "utf-8"), before);
    // A file beside it is free.
    assert.equal((await writeFiles({ ...history, waitMs: 100 }, [{ path: "assets-2.md", content: Buffer.from("x") }])).outcome, "written");
    const waiting = change();
    other.child.stdin.end();
    assert.match((await waiting).outcome, /^(written|deleted)$/);
    assert.equal(await other.ended, 0);
  }
  assert.deepEqual(await locksIn(root), []);
});

test("a lock left by a process that died is taken once it lapses", async (t) => {
  const { root, dir, history } = await library(t);
  const other = holding(t, root, path.join(dir, "a.md"));
  await other.says("held");
  other.child.kill("SIGKILL");
  await other.ended;
  const [name] = await locksIn(root);
  assert.equal((await writeFiles({ ...history, waitMs: 50 }, [{ path: "a.md", content: Buffer.from("x") }])).outcome, "busy");
  const file = path.join(root, ".locks", name);
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf-8")), expiresAt: new Date(Date.now() - 1).toISOString() }));
  assert.equal((await writeFiles(history, [{ path: "a.md", content: Buffer.from("x") }])).outcome, "written");
  assert.deepEqual(await locksIn(root), []);
});

test("a lapsed lock is removed once, never the one taken after it", async (t) => {
  const { root } = await library(t);
  const file = path.join(root, "a.lock");
  await writeFile(file, JSON.stringify({ token: "dead", resource: "a", expiresAt: new Date(0).toISOString() }));
  const lapsed = await readLock(file);
  await reclaimLock(file, lapsed);
  const taken = await takeLock(file, "a");
  // The second of two waiters that read the lapsed one comes late.
  await reclaimLock(file, lapsed);
  assert.equal((await readLock(file)).token, taken.token);
  assert.equal(await takeLock(file, "a"), null);
  assert.equal(await renewLock(taken, () => Date.now() + 60_000), true);
  assert.ok((await readLock(file)).until > Date.now() + 60_000);
  await releaseLock({ ...taken, token: "dead" });
  assert.equal((await readLock(file)).token, taken.token);
  await releaseLock(taken);
  assert.equal(await renewLock(taken), false);
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith("a.lock")), []);
});

test("a renewal keeps what the file says it is of, changed since the lock was taken", async (t) => {
  const { root } = await library(t);
  const file = path.join(root, "a.lock");
  const taken = await takeLock(file, "a turn, open");
  // As an open turn's mark says how far the turn is (turn-files.mjs), under the same token.
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf-8")), resource: "a turn, said" }));
  assert.equal(await renewLock(taken, () => Date.now() + 60_000), true);
  const held = await readLock(file);
  assert.deepEqual([held.token, held.resource], [taken.token, "a turn, said"]);
  assert.ok(held.until > Date.now() + 60_000);
});

test("a lock is renewed while it is held, and stays its holder's past its first lease", async (t) => {
  const { root } = await library(t);
  const file = path.join(root, "a.md");
  await withLibraryLocks(root, [file], async (held) => {
    const [name] = await locksIn(root);
    const lock = path.join(root, ".locks", name);
    const first = await readLock(lock);
    const renewed = async () => (await readLock(lock)).until > first.until;
    for (let asked = 0; asked < 1_000 && !(await renewed()); asked += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(await renewed(), "the lock was never renewed");
    await held.check();
    // Another, asking when the first lease is over, finds it held.
    const { FilesBusyError } = await import("../src/file-locks.mjs?another");
    // (its own copy of the module: one process orders its changes in memory).
    const another = await import("../src/file-locks.mjs?another");
    await assert.rejects(another.withLibraryLocks(root, [file], async () => undefined, { waitMs: 0, now: () => first.until + 1 }), { code: "FILE_BUSY" });
  }, { ttlMs: 3_000 });
});

test("a name held while something is made is refused to a second at once, and nobody who changes files there waits for it", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "name-held-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = path.join(root, "film", "assets", "clip.mp4");
  const taken = () => new Error("taken");
  let done;
  const making = withNameHeld(root, name, () => new Promise((resolve) => { done = resolve; }), taken);
  while (!done) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(withNameHeld(root, name, async () => undefined, taken), /taken/);
  // Another process sees it too, by its file.
  const elsewhere = await import("../src/file-locks.mjs?another-process");
  await assert.rejects(elsewhere.withNameHeld(root, name, async () => undefined, taken), /taken/);
  assert.equal(await withLibraryLocks(root, [path.join(root, "film")], async () => "deleted", { waitMs: 0 }), "deleted");
  done("made");
  assert.equal(await making, "made");
  // Free again; and one a crash left is taken once its lease has lapsed.
  assert.deepEqual(await locksIn(root), []);
  await withNameHeld(root, name, async () => {
    const [left] = await readdir(path.join(root, ".locks"));
    await writeFile(path.join(root, ".locks", left), JSON.stringify({ token: "dead", expiresAt: new Date(0).toISOString(), resource: name }));
  }, taken);
  assert.equal(await withNameHeld(root, name, async () => "again", taken), "again");
  // Its holder asks whether it is held still: not once its file is another's, or gone.
  await withNameHeld(root, name, async (held) => {
    assert.equal(await held(), true);
    await rm(path.join(root, ".locks"), { recursive: true });
    assert.equal(await held(), false);
  }, taken);
});

/** A process that holds `name` until it is killed; answers once it does. */
async function processHolding(root, name, options) {
  const script = `import { withNameHeld } from ${JSON.stringify(new URL("../src/file-locks.mjs", import.meta.url).href)};
    await withNameHeld(${JSON.stringify(root)}, ${JSON.stringify(name)}, () => new Promise(() => { setInterval(() => {}, 1000); process.stdout.write("held"); }), () => new Error("taken"), ${JSON.stringify(options)});`;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  const gone = new Promise((ended) => holder.on("exit", ended));
  await new Promise((begun) => holder.stdout.once("data", begun));
  return { pid: holder.pid, kill: () => (holder.kill("SIGKILL"), gone) };
}
const takenError = () => new Error("taken");
/** Where the table a process is in can be told; elsewhere a lease is waited for, as ever. */
const TOLD = process.platform === "linux";
const GONE = { freedWhenGone: true };

test("a name is held until its lease ends, whatever became of its process: something paid for may be made under it", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "name-paid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, options] of [["a clip", {}], ["asked by one who frees it", GONE]]) {
    const holder = await processHolding(root, name, options);
    await holder.kill();
    assert.equal(await isNameHeld(root, name), true, name);
    await assert.rejects(withNameHeld(root, name, async () => undefined, takenError), /taken/, name);
  }
  // Nor is one that did not say it may be freed.
  assert.equal(await isNameHeld(root, "a clip", Date.now, GONE), true);
  await assert.rejects(withNameHeld(root, "a clip", async () => undefined, takenError, GONE), /taken/);
});

test("a name that may be is free as soon as its process is surely gone, and only then", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "name-gone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const isHeld = () => isNameHeld(root, "sections", Date.now, GONE);
  const taking = () => withNameHeld(root, "sections", async () => "again", takenError, GONE);
  const holder = await processHolding(root, "sections", GONE);
  assert.equal(await isHeld(), true);
  await assert.rejects(taking(), /taken/);
  const [left] = (await readdir(path.join(root, ".locks"))).filter((name) => name.endsWith(".name"));
  const file = path.join(root, ".locks", left);
  const said = JSON.parse(await readFile(file, "utf-8"));
  // Renewed, it still says who holds it.
  assert.equal(await renewLock({ file, token: said.token }), true);
  assert.equal(JSON.parse(await readFile(file, "utf-8")).holder, said.holder);
  await holder.kill();
  if (!TOLD) return void assert.equal(said.holder, undefined);
  // Read here, and not taken from what the engine wrote: the start of the system and the namespace, both.
  const boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf-8")).trim();
  const namespace = await readlink("/proc/self/ns/pid");
  assert.equal(said.holder, `${holder.pid}@linux:${boot}:${namespace}`);
  const says = (holder) => writeFile(file, JSON.stringify({ ...said, holder }));
  // The same pid, gone here, of another table: a container, WSL or a computer of the same name; or before the system was started again.
  for (const other of [`linux:${boot}:pid:[1]`, `linux:00000000-0000-0000-0000-000000000000:${namespace}`, `darwin:${boot}:${namespace}`, hostname(), ""]) {
    await says(`${holder.pid}@${other}`);
    assert.equal(await isHeld(), true, other);
    await assert.rejects(taking(), /taken/, other);
  }
  // One an earlier Sergio wrote says none.
  await says(undefined);
  assert.equal(await isHeld(), true);
  await assert.rejects(taking(), /taken/);
  // One that may not be asked for is there: another user's.
  await says(said.holder);
  const { kill } = process;
  t.after(() => { process.kill = kill; });
  process.kill = () => { throw Object.assign(new Error("kill EPERM"), { code: "EPERM" }); };
  assert.equal(await isHeld(), true);
  await assert.rejects(taking(), /taken/);
  process.kill = kill;
  assert.equal(await isHeld(), false);
  assert.equal(await taking(), "again");
});

test("where the start of the system or the namespace cannot be read whole, no process is said to hold a name, and its lease is waited for", { skip: !TOLD && "asked of Linux alone" }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "name-untold-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const real = { readFileSync: fs.readFileSync, readlinkSync: fs.readlinkSync };
  t.after(() => { Object.assign(fs, real); syncBuiltinESMExports(); });
  const boot = "12345678-9abc-4def-8123-456789abcdef\n";
  const asked = async (n, { boot_id = boot, ns = "pid:[4026531836]" }) => {
    fs.readFileSync = (at, ...rest) => (at === "/proc/sys/kernel/random/boot_id" ? (boot_id ?? real.readFileSync("/none")) : real.readFileSync(at, ...rest));
    fs.readlinkSync = (at, ...rest) => (at === "/proc/self/ns/pid" ? (ns ?? real.readlinkSync("/none")) : real.readlinkSync(at, ...rest));
    syncBuiltinESMExports();
    // Of its own for each: a process tells its table once.
    const { withNameHeld: hold } = await import(`../src/file-locks.mjs?table-${n}`);
    return hold(root, `sections ${n}`, async () => {
      const said = await Promise.all((await readdir(path.join(root, ".locks"))).map(async (name) => JSON.parse(await readFile(path.join(root, ".locks", name), "utf-8"))));
      return said.map((one) => one.holder ?? null);
    }, takenError, GONE);
  };
  assert.deepEqual(await asked(0, {}), [`${process.pid}@linux:12345678-9abc-4def-8123-456789abcdef:pid:[4026531836]`]);
  for (const [n, untold] of [{ boot_id: "" }, { boot_id: "\n" }, { boot_id: "x" }, { boot_id: `${boot.trim()}0` }, { boot_id: null }, { ns: "" }, { ns: "pid" }, { ns: "pid:[]" }, { ns: "mnt:[4026531836]" }, { ns: null }].entries()) {
    assert.deepEqual(await asked(n + 1, untold), [null], JSON.stringify(untold));
  }
});

// Every lock of the library is taken so: the spend ledger's, a file's, and a name something paid for is made under.
test("a lock that could not be written is not there: the next to ask has it, and nothing was begun under it", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-full-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { writeFile: real } = fs.promises;
  const as = (writeFile) => { fs.promises.writeFile = writeFile; syncBuiltinESMExports(); };
  t.after(() => as(real));
  /** As a full disk answers: the file is made, and nothing is written in it. */
  const full = async (at, _text, options) => {
    await real(at, "", options);
    throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
  };
  let begun = 0;
  const work = async () => { begun += 1; return "done"; };
  for (const [what, take] of [
    ["a name something paid for is made under", () => withNameHeld(root, "a clip", work, takenError)],
    ["the sections'", () => withNameHeld(root, "sections", work, takenError, GONE)],
    ["a file's", () => withLibraryLocks(root, [path.join(root, "film")], work, { waitMs: 0 })],
  ]) {
    begun = 0;
    as(full);
    await assert.rejects(take(), { code: "ENOSPC" }, what);
    as(real);
    assert.deepEqual([begun, await locksIn(root)], [0, []], what);
    assert.equal(await take(), "done", what);
  }
  // One that is there is another's, and is left as it is.
  const file = path.join(root, ".locks", "x.lock");
  const theirs = await takeLock(file, "x");
  as(full);
  assert.equal(await takeLock(file, "x"), null);
  // Nor where it could not be opened at all.
  as(async () => { throw Object.assign(new Error("EMFILE: too many open files, open"), { code: "EMFILE", syscall: "open" }); });
  await assert.rejects(takeLock(file, "x"), { code: "EMFILE" });
  as(real);
  assert.equal((await readLock(file)).token, theirs.token);
});

/**
 * A lock is seen empty by one who asks for it, `B`, as `A`, who made it and
 * could not write it, takes it away; and as B goes on, `C` has made it and has
 * not written it yet. In that order, by the calls each makes, and by no time.
 */
async function threeAtOnce(t, file, { ask, take }) {
  const real = { writeFile: fs.promises.writeFile, readFile: fs.promises.readFile, stat: fs.promises.stat };
  const as = (some) => { Object.assign(fs.promises, some); syncBuiltinESMExports(); };
  t.after(() => as(real));
  let failing;
  const made = new Promise((resolve) => {
    as({ writeFile: async (at, text, options) => {
      if (at !== file) return real.writeFile(at, text, options);
      as({ writeFile: real.writeFile });
      await real.writeFile(at, "", options);
      resolve();
      await new Promise((fail) => { failing = fail; });
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
    } });
  });
  const a = assert.rejects(ask(), { code: "ENOSPC" });
  await made;
  let c = null;
  const makeC = async () => { c ??= await fs.promises.open(file, "wx"); };
  as({
    readFile: async (at, ...rest) => {
      const text = await real.readFile(at, ...rest);
      if (at !== file || text !== "" || c) return text;
      failing();
      await a;
      return text;
    },
    stat: async (at, ...rest) => {
      try {
        return await real.stat(at, ...rest);
      } finally {
        if (at === file) await makeC();
      }
    },
  });
  const b = await take().then(() => "taken", (error) => error);
  as(real);
  assert.ok(c, "C was there while B asked");
  await c.writeFile(JSON.stringify({ token: "c", expiresAt: new Date(Date.now() + 60_000).toISOString(), resource: "x" }));
  await c.close();
  assert.notEqual(b, "taken", "B holds what C has made");
  assert.equal((await readLock(file))?.token, "c", "what C has made is there");
}

test("a name seen empty as its maker takes it away is not taken from who made it next", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-three-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".locks"));
  const { withNameHeld: another } = await import("../src/file-locks.mjs?another-of-three");
  for (const options of [{}, GONE]) {
    const name = `a clip ${JSON.stringify(options)}`;
    const file = path.join(await realpath(root), ".locks", `${createHash("sha256").update(name).digest("hex")}.name`);
    await threeAtOnce(t, file, { ask: () => withNameHeld(root, name, async () => assert.fail("A holds nothing"), takenError, options), take: () => another(root, name, async () => undefined, takenError, options) });
  }
});

test("nor is a file's lock", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-three-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".locks"));
  const key = path.join(await realpath(root), "film");
  const file = path.join(await realpath(root), ".locks", `${createHash("sha256").update(key).digest("hex")}.lock`);
  const { withLibraryLocks: another } = await import("../src/file-locks.mjs?another-of-three");
  await threeAtOnce(t, file, { ask: () => withLibraryLocks(root, [key], async () => assert.fail("A holds nothing"), { waitMs: 0 }), take: () => another(root, [key], async () => undefined, { waitMs: 0 }) });
});

test("a lock that is gone once it was read empty is no lock, and none that lapsed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-gone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "a.lock");
  await writeFile(file, "");
  const { readFile: real } = fs.promises;
  t.after(() => { fs.promises.readFile = real; syncBuiltinESMExports(); });
  fs.promises.readFile = async (at, ...rest) => {
    const text = await real(at, ...rest);
    await rm(at);
    return text;
  };
  syncBuiltinESMExports();
  assert.equal(await readLock(file), null);
});

test("an empty lock is removed for its own age alone, and never another in its place", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-empty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "a.lock");
  const old = new Date(Date.now() - 31_000);
  await writeFile(file, "");
  await reclaimLock(file, await readLock(file));
  assert.equal(await readFile(file, "utf-8"), "", "one that was just made is being written");
  await utimes(file, old, old);
  const lapsed = await readLock(file);
  // Two have seen it lapsed: the first removes it, another is made, and the second comes late.
  await reclaimLock(file, lapsed);
  assert.equal(await readLock(file), null);
  await writeFile(file, "");
  await reclaimLock(file, lapsed);
  assert.equal(await readFile(file, "utf-8"), "");
  // Nor one that has all of its times, and another file's number.
  const { stat } = fs.promises;
  t.after(() => { fs.promises.stat = stat; syncBuiltinESMExports(); });
  fs.promises.stat = async (at, ...rest) => Object.assign(await stat(at, ...rest), { mtimeMs: lapsed.at.mtimeMs, ctimeMs: lapsed.at.ctimeMs });
  syncBuiltinESMExports();
  await reclaimLock(file, { ...lapsed, at: { ...lapsed.at, ino: lapsed.at.ino + 1 } });
  assert.equal(await readFile(file, "utf-8"), "");
  fs.promises.stat = stat;
  syncBuiltinESMExports();
  // Nor is one as old as it was, that is another.
  await utimes(file, new Date(old.getTime() - 5_000), new Date(old.getTime() - 5_000));
  await reclaimLock(file, lapsed);
  assert.equal(await readFile(file, "utf-8"), "");
});

test("only the sections' names are freed so: no other source asks for it", async () => {
  const studio = fileURLToPath(new URL("../../", import.meta.url));
  const found = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", "test", "tests"].includes(entry.name)) continue;
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (/\.(m?[jt]s|tsx)$/.test(entry.name) && !entry.name.includes(".d.") && /freedWhenGone|SECTIONS_HELD/.test(await readFile(at, "utf-8"))) found.push(path.relative(studio, at).split(path.sep).join("/"));
    }
  };
  await walk(studio);
  assert.deepEqual(found.sort(), ["contracts/src/engine-records.mjs", "contracts/src/file-locks.mjs", "contracts/src/unit-space.mjs", "episode/src/sections.ts"]);
});

test("a lock that was made and not written is taken away by its maker while nobody else may, and not after", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "lock-late-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const real = { writeFile: fs.promises.writeFile, now: performance.now };
  t.after(() => { fs.promises.writeFile = real.writeFile; performance.now = real.now; syncBuiltinESMExports(); });
  let took = 0;
  let clock = 0;
  performance.now = () => clock;
  fs.promises.writeFile = async (at, _text, options) => {
    await real.writeFile(at, "", options);
    clock += took;
    throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
  };
  syncBuiltinESMExports();
  // From half a lease on, what is there may be the next one's before it is looked at again.
  for (const [ms, left] of [[499, []], [500, ["500.lock"]], [900, ["500.lock", "900.lock"]]]) {
    took = ms;
    await assert.rejects(takeLock(path.join(root, `${ms}.lock`), "x", Date.now, 1_000), { code: "ENOSPC" });
    assert.deepEqual((await readdir(root)).sort(), left, `${ms} ms`);
  }
});

test("a lock of which nothing can be told is held: whoever asks beside it is refused", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "lock-untold-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".locks"));
  // A link to itself: neither read nor looked at, and there.
  const file = path.join(root, ".locks", "another.lock");
  await symlink(file, file);
  assert.deepEqual(await readLock(file), { token: null, resource: null, until: NaN });
  await assert.rejects(withLibraryLocks(root, [path.join(root, "film")], async () => assert.fail("it was taken for lapsed"), { waitMs: 0 }), { code: "FILE_BUSY" });
  assert.deepEqual(await locksIn(root), ["another.lock"]);
});

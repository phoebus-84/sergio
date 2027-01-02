// Every call on a disk of a plan and of a drop goes through the one gate
// (disk.mjs, ADR-0094): by the source of the modules they are made of, and by
// what they call as they run.
//
// What the test of the source cannot see: what a package does with a name it is
// given (it only holds which are imported), a function of node:fs handed about
// under another name or reached by a computed one, and what a caller hands in
// (`parseYaml`, `removeMediaIndex`). The test that runs a plan and a drop sees
// the second, on the ways they take there.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import fs, { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as disk from "../src/disk.mjs";
import { NotAnswering } from "../src/disk-gate.mjs";
import { recordTouched } from "../src/file-place.mjs";
import { guardedNames } from "../src/guarded-names.mjs";
import { askOf, threads } from "../src/look-threads.mjs";
import { freeSpace } from "../src/unit-space.mjs";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/**
 * Modules the step imports, by any way round, that ask the disk themselves: why
 * a plan or a drop may, and each call they make, with how many times it is
 * written. One more is looked at here before it is there.
 */
const APART = {
  "disk.mjs": ["the wrapper", "close×2 createReadStream×2 fstat open×2 read readdir"],
  "file-locks.mjs": ["only the library's own .locks/: a lock is renewed and let go whatever another disk does; and Linux's /proc, which is no disk", "mkdir×2 readFileSync readdir readlinkSync realpath×2"],
  "lock-file.mjs": ["the same", "open readFile stat×2 unlink×5 writeFile×2"],
  // Not called by the step, as the test below that runs it holds.
  "move-at-once.mjs": ["of doors.mjs, for what writes beside the history and cannot wait", "accessSync appendFileSync×2 existsSync×2 lstatSync×2 mkdirSync realpathSync statSync"],
  "older-spend.mjs": ["of doors.mjs, for the agent's change of a unit's assets, which cannot wait", "lstatSync mkdirSync"],
  "budget-said.mjs": ["of doors.mjs, for the agent's write of a settings.yaml, which cannot wait: by held-files.mjs", ""],
  "who-decides.mjs": ["of doors.mjs, for the agent's change that takes a folder or a link away, or where a level is set aside, which cannot wait", "lstatSync×3 readdirSync×2 readlinkSync×2"],
  "cut-kept.mjs": ["of doors.mjs, for the agent's change that takes a cut away, which cannot wait", "lstatSync"],
  "layout.mjs": ["projectKind, for a caller that cannot wait", "existsSync"],
  "sheet-reviews.mjs": ["of journal.mjs, which only its appendJournalEvent is used of: by budget-said.mjs", ""],
  "agent-mode.mjs": ["of settings-said.mjs, which hands it the texts it reads", ""],
  "regular-file.mjs": ["of budget-said.mjs and held-files.mjs, for who cannot wait; what it has for who can asks by the gate", "closeSync×4 copyFileSync fstatSync openSync readSync×2"],
  "held-files.mjs": ["of what reads a file of a level: by regular-file.mjs; and, for a tool that cannot wait, whether anything is there", "lstatSync"],
  "ledger-lock.mjs": ["of journal.mjs, which takes the unit's lock for a line near the end of its journal, or long", "mkdir"],
  "journal-put.mjs": ["of journal.mjs: the look at how long a journal is and the line are one step, once its folder was asked for through the gate", "closeSync×2 fstatSync×3 ftruncateSync openSync×2 readSync writeSync"],
  "journal-open.mjs": ["of journal.mjs, of a journal near its end alone, which cannot wait between the count and the line", "closeSync fstatSync readSync"],
  "gate-review.mjs": ["of journal.mjs", "createReadStream stat"],
  "series-references.mjs": ["of journal.mjs", "existsSync×5 realpathSync×2 statSync"],
};
/** What has threads of its own, and why a plan or a drop never asks by it: held by the test of the gate, below. */
const THREADS = { "look-threads.mjs": "a look at the library, which a plan takes through the gate" };
/** What of layout.mjs reads the disk at once: of the step's modules, only file-place.mjs's inUnitJournal, which the step does not call, may. */
const AT_ONCE = ["projectKind", "unitLevel", "episodePath", "seriesPath", "seriesContainerPath", "episodesContainerPath", "workspacePath"];
/** The packages the step's modules import: none asks the disk for them. */
const PACKAGES = ["ajv-formats", "ajv/dist/2020.js"];

const FS = /["'](?:node:)?fs(?:\/promises)?["']/;
/** The calls of node:fs in a source, by `fs.` or by an imported name: `lstat×2 rm`. */
function callsOf(text) {
  const named = [...text.matchAll(/import \{([^}]*)\} from (["'](?:node:)?fs(?:\/promises)?["'])/g)].flatMap(([, names]) => names.split(",").map((one) => one.trim().split(" as ").at(-1)).filter(Boolean));
  const counts = new Map();
  const code = text.replace(/^\s*(\/\/|\/?\*).*$/gm, "");
  for (const [, name] of code.matchAll(new RegExp(`(?:\\bfs\\.(?:promises\\.)?(\\w+)\\()${named.length > 0 ? `|(?<![.\\w])(${named.join("|")})\\(` : ""}`, "g")).map(([all, own, imported]) => [all, own ?? imported])) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (n > 1 ? `${name}×${n}` : name)).join(" ");
}

test("no module of the step asks the disk but through the gate", () => {
  const seen = new Set(), packages = new Set(), found = [];
  const look = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const lines = readFileSync(path.join(SRC, name), "utf-8").split("\n").map((line) => line.replace(/^\s*(\/\/|\/?\*).*/, ""));
    const text = lines.join("\n");
    for (const [, from] of [...text.matchAll(/^(?:import\s*|(?:import|export)\b[\w\s{},*$]*\bfrom\s*)["']([^"']+)["']/gm), ...text.matchAll(/\bimport\(\s*["']([^"']+)["']/g)]) {
      if (from.startsWith(".")) {
        if (!from.endsWith(".json")) look(path.posix.normalize(from));
      }
      else if (/^(node:)?(child_process|worker_threads|cluster)$/.test(from) && !(name in THREADS)) found.push(`${name}: ${from} asks the disk where nothing here sees it`);
      else if (!from.startsWith("node:")) packages.add(from);
    }
    for (const [all] of text.matchAll(/\bimport\(\s*[^"'\s][^)]*\)/g)) found.push(`${name}: ${all} imports what cannot be told`);
    if (name in APART) {
      assert.equal(callsOf(text), APART[name][1], `what ${name} asks the disk itself (${APART[name][0]})`);
      return;
    }
    const own = FS.test(text);
    for (const [i, line] of lines.entries()) {
      if (FS.test(line) || (own && /\bfs\.\w+\(/.test(line)) || /\w+Sync\b/.test(line)) found.push(`${name}:${i + 1}: ${line.trim()}`);
    }
    // What is not in the wrapper is no function: a `catch` would take that for the disk's answer.
    for (const [, called] of text.matchAll(/\bfs\.(\w+)/g)) if (!(called in disk)) found.push(`${name}: disk.mjs has no ${called}`);
    const layout = /import \{([^}]*)\} from ["']\.\/layout\.mjs["']/.exec(text)?.[1].split(",").map((one) => one.trim()) ?? [];
    for (const one of layout) if (AT_ONCE.includes(one) && name !== "file-place.mjs") found.push(`${name}: ${one} of layout.mjs reads the disk at once`);
  };
  look("unit-space.mjs");
  look("kept-pointers.mjs");
  assert.deepEqual(found, []);
  assert.deepEqual([...packages].sort(), PACKAGES);
  for (const name of ["file-revisions.mjs", "file-place.mjs", "path-guard.mjs", "engine-folder.mjs", "journal.mjs", "recovered.mjs"]) assert.ok(seen.has(name), name);
  for (const name of Object.keys(APART)) assert.ok(seen.has(name), `${name} is not of the step any more`);
});

for (const [how, options, reason] of [
  ["is not answered", () => ({ answerMs: 50 }), { code: "LINK_NOT_TOLD" }],
  ["is cut short as the client leaves", (gone) => ({ signal: gone.signal }), { name: "AbortError" }],
]) {
  test(`on a disk that folds case, a plan whose look for that ${how} leaves nothing behind: the engine's records are still guarded by any spelling`, async (t) => {
    const root = await library(t);
    const unit = path.join(root, "lessons/series/physics/episodes/tides");
    await fsp.mkdir(path.join(unit, "journal"), { recursive: true });
    await fsp.writeFile(path.join(unit, "journal/events.jsonl"), "");
    await fsp.mkdir(path.join(unit, ".revisions/a.md"), { recursive: true });
    await fsp.writeFile(path.join(unit, ".revisions/a.md/2026-01-01T00-00-00-000Z__0123456789abcdef"), "x");
    // As macOS: a name that is not there is looked for in the other case. The first such look in the unit is the one cut short.
    const { lstat, readdir } = fs.promises;
    const gone = new AbortController();
    let answer = null;
    t.after(() => { fs.promises.lstat = lstat; });
    fs.promises.lstat = async (at, ...rest) => {
      try {
        return await lstat(at, ...rest);
      } catch (error) {
        const own = (await readdir(path.dirname(at)).catch(() => [])).find((name) => name.toLowerCase() === path.basename(at).toLowerCase());
        if (error.code !== "ENOENT" || own === undefined) throw error;
        if (answer === null && path.dirname(at) === unit) {
          await new Promise((resolve) => {
            answer = resolve;
            if (options(gone).signal) gone.abort();
          });
        }
        return lstat(path.join(path.dirname(at), own), ...rest);
      }
    };
    await assert.rejects(freeSpace(root, { channel: "lessons", series: "physics", episode: "tides" }, { dryRun: true, keepLast: 1 }, { parseYaml: JSON.parse, ...options(gone) }), reason);
    assert.ok(answer, "the look was made");
    answer();
    assert.equal((await recordTouched(unit, path.join(unit, "JOURNAL/EVENTS.JSONL"), "JOURNAL/EVENTS.JSONL"))?.record, "journal");
  });
}

test("where the disk cannot tell whether it folds case, no spelling gets around the engine's records, and nothing is remembered", async (t) => {
  const root = await library(t);
  const unit = path.join(root, "tides");
  await fsp.mkdir(path.join(unit, "journal"), { recursive: true });
  const { lstat } = fs.promises;
  t.after(() => { fs.promises.lstat = lstat; });
  let refused = 0;
  fs.promises.lstat = async (at, ...rest) => {
    if (path.dirname(at) !== unit || path.basename(at) !== "JOURNAL") return lstat(at, ...rest);
    refused += 1;
    throw Object.assign(new Error("refused"), { code: "EACCES" });
  };
  const asked = () => recordTouched(unit, path.join(unit, "JOURNAL/EVENTS.JSONL"), "JOURNAL/EVENTS.JSONL").then((one) => one?.record);
  assert.deepEqual([await asked(), await asked(), refused], ["journal", "journal", 2]);
  assert.equal((await recordTouched(unit, path.join(unit, "notes.md"), "notes.md")), null);
  fs.promises.lstat = lstat;
  const folds = (await lstat(path.join(unit, "JOURNAL")).catch(() => null)) !== null;
  assert.equal(await asked(), folds ? "journal" : undefined);
});

const library = async (t) => {
  const root = await fsp.mkdtemp(path.join(tmpdir(), "disk-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
};

test("a plan and a drop, as they run, ask the disk only through the gate, and nothing at once", { timeout: 60_000 }, async (t) => {
  const root = await library(t);
  const said = await new Promise((resolve, reject) => execFile(process.execPath, [fileURLToPath(new URL("../scripts/lib/who-asks.mjs", import.meta.url)), root], (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout)))));
  assert.deepEqual(said.outside, []);
  // It went everywhere the step goes: else this holds nothing.
  assert.deepEqual([said.plan, said.drop, said.previews, said.mediaIndex], [2, 2, 1, 1]);
  for (const call of ["access", "lstat", "mkdir", "open", "read", "close", "readFile", "readdir", "realpath", "rename", "rm", "stat", "writeFile"]) assert.ok(said.through.includes(call), `${call} of ${said.through}`);
});

test("after a call that is not answered nothing more is asked, whoever took it for an absence; around it neither, and beside it all is", async (t) => {
  const root = await library(t);
  await fsp.writeFile(path.join(root, "a"), "a");
  const gone = new AbortController();
  await assert.rejects(disk.reading({ signal: gone.signal }, async () => {
    gone.abort();
    assert.equal(await disk.lstat(path.join(root, "a")).catch(() => null), null);
    await disk.rm(path.join(root, "a")).catch(() => undefined);
    return "as if nothing was";
  }), { name: "AbortError" });
  assert.equal(await disk.readFile(path.join(root, "a"), "utf-8"), "a");
  await disk.within({ answerMs: 50, names: [[root, ""]] }, async () => {
    await assert.rejects(disk.within({ answerMs: 50 }, () => disk.removeApart(path.join(root, "a"), () => new Promise(() => {}), 0).catch((error) => { throw error; })).then(() => undefined, (error) => {
      assert.ok(error instanceof NotAnswering);
      assert.equal(error.removing, path.join(root, "a"));
      assert.match(error.message, /^a did not answer in 0.05 s/);
      throw error;
    }));
    assert.ok(disk.failed() instanceof NotAnswering);
    await assert.rejects(disk.rm(path.join(root, "a")), NotAnswering);
  });
  assert.equal(await disk.within({}, () => disk.readFile(path.join(root, "a"), "utf-8")), "a");
});

test("a look takes a thread of its own, but where every call goes through the gate: there it asks by it, and no thread is asked", async (t) => {
  const root = await library(t);
  let asked = 0;
  const { begin } = threads;
  t.mock.method(threads, "begin", () => { asked += 1; return begin(); });
  const look = await disk.within({}, () => guardedNames(root));
  assert.equal(asked, 0);
  await assert.rejects(disk.within({}, () => askOf({ key: "x" }, { what: "kind", of: root })), /through the gate/);
  const other = await guardedNames(root);
  assert.deepEqual([...look.levels.keys()].sort(), [...other.levels.keys()].sort());
  assert.deepEqual([...look.names.keys()].sort(), [...other.names.keys()].sort());
});

test("a file is read the same in pieces, stopped or not, and nothing of it is left open", { skip: process.platform !== "linux" }, async (t) => {
  const root = await library(t);
  const file = path.join(root, "long");
  await fsp.writeFile(file, "0123456789".repeat(50_000));
  const whole = async () => {
    let all = "";
    for await (const piece of disk.createReadStream(file, { encoding: "utf-8" })) all += piece;
    return all;
  };
  assert.equal(await disk.within({}, whole), await whole());
  const stop = new AbortController();
  await assert.rejects(disk.reading({ signal: stop.signal }, async () => {
    for await (const _ of disk.createReadStream(file)) stop.abort();
  }), { name: "AbortError" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const open = await Promise.all((await fsp.readdir("/proc/self/fd")).map((fd) => fsp.readlink(`/proc/self/fd/${fd}`).catch(() => "")));
  assert.deepEqual(open.filter((at) => at === file), []);
});

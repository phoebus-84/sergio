// Every call on a disk of a plan and of a drop goes through the one gate
// (disk.mjs, ADR-0094): by the source of the modules they are made of, and by
// what they call as they run.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as disk from "../src/disk.mjs";
import { NotAnswering } from "../src/disk-gate.mjs";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Modules the step imports, by any way round, that ask the disk themselves; each with why a plan or a drop may. */
const APART = {
  "disk.mjs": "the wrapper",
  "file-locks.mjs": "only the library's own .locks/: a lock is renewed and let go whatever another disk does",
  "lock-file.mjs": "the same",
  // Not called by the step, as the test below that runs it holds.
  "layout.mjs": "projectKind, for a caller that cannot wait",
  "sheet-reviews.mjs": "of journal.mjs, which only its appendJournalEvent is used of",
  "gate-review.mjs": "of journal.mjs",
  "series-references.mjs": "of journal.mjs",
};
/** What of layout.mjs reads the disk at once: of the step's modules, only file-place.mjs's inUnitJournal, which the step does not call, may. */
const AT_ONCE = ["projectKind", "unitLevel", "episodePath", "seriesPath", "seriesContainerPath", "episodesContainerPath", "workspacePath"];

test("no module of the step asks the disk but through the gate", () => {
  const seen = new Set(), found = [];
  const look = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const lines = readFileSync(path.join(SRC, name), "utf-8").split("\n");
    const text = lines.join("\n");
    for (const [, , from] of text.matchAll(/^(import|export)\b[^;]*?from "(\.\/[^"]+)"/gm)) look(from.slice(2));
    if (name in APART) return;
    const own = /["'](?:node:)?fs(?:\/promises)?["']/.test(text);
    for (const [i, line] of lines.entries()) {
      const code = line.replace(/^\s*(\/\/|\/?\*).*/, "");
      if (/["'](?:node:)?fs(?:\/promises)?["']/.test(code) || (own && /\bfs\.\w+\(/.test(code)) || /\w+Sync\b/.test(code)) found.push(`${name}:${i + 1}: ${line.trim()}`);
    }
    // What is not in the wrapper is no function: a `catch` would take that for the disk's answer.
    for (const [, called] of text.matchAll(/\bfs\.(\w+)/g)) if (!(called in disk)) found.push(`${name}: disk.mjs has no ${called}`);
    const layout = /import \{([^}]*)\} from "\.\/layout\.mjs"/.exec(text)?.[1].split(",").map((one) => one.trim()) ?? [];
    for (const one of layout) if (AT_ONCE.includes(one) && name !== "file-place.mjs") found.push(`${name}: ${one} of layout.mjs reads the disk at once`);
  };
  look("unit-space.mjs");
  look("kept-pointers.mjs");
  assert.deepEqual(found, []);
  for (const name of ["file-revisions.mjs", "file-place.mjs", "path-guard.mjs", "engine-folder.mjs", "journal.mjs", "recovered.mjs"]) assert.ok(seen.has(name), name);
  for (const name of Object.keys(APART)) assert.ok(seen.has(name), `${name} is not of the step any more`);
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
  for (const call of ["access", "appendFile", "lstat", "mkdir", "open", "read", "close", "readFile", "readdir", "realpath", "rename", "rm", "stat", "writeFile"]) assert.ok(said.through.includes(call), `${call} of ${said.through}`);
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

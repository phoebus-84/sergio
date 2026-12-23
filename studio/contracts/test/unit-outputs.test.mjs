// What a tool makes put in its unit: together, kept, and said as one step (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseJournal } from "../src/journal.mjs";
import { OutputRefused, placeOutputs, stagedFiles, whereUnitIs, withStaging } from "../src/unit-outputs.mjs";
import { deleteFile, writeFiles } from "../src/file-history.mjs";
import { withFileLocks } from "../src/file-locks.mjs";

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "unit-outputs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "lessons", "series", "physics", "episodes", "tides");
  await mkdir(dir, { recursive: true });
  const lines = async (at = dir) => parseJournal(await readFile(path.join(at, "journal", "events.jsonl"), "utf-8").catch(() => ""), { strict: true });
  return { root, dir, lines };
}

test("a folder of work says the library and the unit it is, at every level of the layout", async (t) => {
  const { root, dir } = await library(t);
  assert.deepEqual(whereUnitIs(dir), { root, unit: { channel: "lessons", series: "physics", episode: "tides" } });
  const film = path.join(root, "tide");
  const shot = path.join(film, "scenes", "010-shore", "shots", "010-sky");
  await mkdir(shot, { recursive: true });
  await writeFile(path.join(film, "film.yaml"), "title: Tide\n");
  assert.deepEqual(whereUnitIs(film), { root, unit: { channel: "tide", series: "_", episode: "_" } });
  assert.deepEqual(whereUnitIs(path.join(film, "scenes", "010-shore")), { root, unit: { channel: "tide", series: "010-shore", episode: "_" } });
  assert.deepEqual(whereUnitIs(shot), { root, unit: { channel: "tide", series: "010-shore", episode: "010-sky" } });
  assert.deepEqual(whereUnitIs(path.join(root, "lessons", "sources", "storm")), { root, unit: null });
  assert.deepEqual(whereUnitIs(path.join(root, "elsewhere")), { root: path.join(root, "elsewhere"), unit: null });
});

test("the files of a call are one step, by whom it says; without a word it is the agent's, and a step of its own", async (t) => {
  const { dir, lines } = await library(t);
  await placeOutputs(dir, [{ path: "a.png", content: "one" }, { path: "a.json", content: "{}" }], { origin: "human", correlationId: "run_1" });
  await placeOutputs(dir, [{ path: "a.png", content: "two" }, { path: "b.png", content: "b" }], undefined, { remove: ["a.json", "never.json"] });
  const said = (await lines()).map(({ actor, correlationId, data }) => [actor, correlationId === "run_1", data.change, data.path, data.fromNothing === true]);
  assert.deepEqual(said, [
    ["human", true, "written", "a.png", true], ["human", true, "written", "a.json", true],
    ["pi", false, "written", "a.png", false], ["pi", false, "written", "b.png", true], ["pi", false, "deleted", "a.json", false],
  ]);
  const ids = new Set((await lines()).slice(2).map((line) => line.correlationId));
  assert.equal(ids.size, 1);
  assert.match([...ids][0], /^step_/);
});

test("a file made again and found the same is no change: nothing is kept, and nothing said", async (t) => {
  const { dir, lines } = await library(t);
  await placeOutputs(dir, [{ path: "hum.wav", content: "hum" }]);
  const { mtimeMs } = await stat(path.join(dir, "hum.wav"));
  assert.deepEqual(await placeOutputs(dir, [{ path: "hum.wav", content: "hum" }]), []);
  assert.equal((await stat(path.join(dir, "hum.wav"))).mtimeMs, mtimeMs);
  assert.equal((await lines()).length, 1);
  assert.equal(existsSync(path.join(dir, ".revisions")), false);
  // Where nothing was asked to be, the same file is something all the same.
  await assert.rejects(placeOutputs(dir, [{ path: "hum.wav", content: "hum", expected: null }]), OutputRefused);
});

test("one file that cannot be placed leaves the others out, says which and why, and the staged ones where they were", async (t) => {
  const { root, dir, lines } = await library(t);
  await mkdir(path.join(root, "outside"));
  await symlink(path.join(root, "outside"), path.join(dir, "out"));
  await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "clip.mp4"), "clip");
    await assert.rejects(
      placeOutputs(dir, [{ path: "clip.mp4", temporary: path.join(staging, "clip.mp4") }, { path: "out/clip.json", content: "{}" }]),
      (error) => error instanceof OutputRefused && error.code === "OUTPUT_OUTSIDE" && /out\/clip\.json was not written: it leads out of its unit/.test(error.message),
    );
    assert.equal(await readFile(path.join(staging, "clip.mp4"), "utf-8"), "clip");
  });
  assert.equal(existsSync(path.join(dir, "clip.mp4")), false);
  assert.deepEqual(await lines(), []);
});

test("work is made in a hidden folder of the unit, moved into place, and gone after, whatever came of it", async (t) => {
  const { dir } = await library(t);
  let inode;
  await withStaging(dir, async (staging) => {
    assert.equal(path.dirname(staging), path.join(dir, ".making"));
    await mkdir(path.join(staging, "frames"));
    for (const name of ["frames/2.png", "frames/1.png", "clip.mp4"]) await writeFile(path.join(staging, name), name);
    inode = (await stat(path.join(staging, "clip.mp4"))).ino;
    const files = await stagedFiles(staging, "assets/one");
    assert.deepEqual(files.map((file) => file.path), ["assets/one/clip.mp4", "assets/one/frames/1.png", "assets/one/frames/2.png"]);
    await placeOutputs(dir, files);
  });
  assert.equal((await stat(path.join(dir, "assets", "one", "clip.mp4"))).ino, inode);
  await assert.rejects(withStaging(dir, async (staging) => { await writeFile(path.join(staging, "half.mp4"), "half"); throw new Error("ffmpeg fell over"); }), /fell over/);
  assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith(".")), []);
});

/** Make the rename that puts `name` in place fail as a full disk does. */
function fullDiskAt(t, name) {
  const real = fsp.link;
  fsp.link = async (from, to) => {
    if (path.basename(String(to)) === name) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC", syscall: "write" });
    return real(from, to);
  };
  const rename = fsp.rename;
  fsp.rename = async (from, to) => {
    if (path.basename(String(to)) === name) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC", syscall: "write" });
    return rename(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.link = real; fsp.rename = rename; syncBuiltinESMExports(); });
}

const three = [{ path: "one.txt", content: "1" }, { path: "two.txt", content: "2" }, { path: "three.txt", content: "3" }];

test("a disk full on the second of three: the error says the step is partial and names the first, which stands and is said", async (t) => {
  const { dir, lines } = await library(t);
  fullDiskAt(t, "two.txt");
  const placed = [];
  await assert.rejects(placeOutputs(dir, three, { placed: (at) => placed.push(at) }), (error) => {
    assert.ok(error instanceof OutputRefused);
    assert.equal(error.code, "OUTPUT_FAILED");
    assert.deepEqual(error.written, ["one.txt"]);
    assert.match(error.message, /^two\.txt was not written: ENOSPC.*only part of the step was made, before it: one\.txt/);
    return true;
  });
  assert.deepEqual((await lines()).map((line) => line.data.path), ["one.txt"]);
  assert.deepEqual(placed, ["one.txt"]);
  assert.equal(existsSync(path.join(dir, "three.txt")), false);
});

test("paths of a step that are one file, or a folder and a file in it, are refused before any is written", async (t) => {
  const { dir, lines } = await library(t);
  const file = (at) => ({ path: at, content: at });
  await placeOutputs(dir, [file("old.json")]);
  for (const [files, remove] of [
    [[file("x"), file("x/y.json")], []], [[file("x/y.json"), file("x")], []], [[file("a"), file("./a")], []], [[file("a"), file("old.json")], ["old.json"]],
  ]) {
    await assert.rejects(placeOutputs(dir, files, undefined, { remove }), (error) => error.code === "OUTPUT_OVERLAP" && error.written.length === 0);
  }
  assert.deepEqual((await lines()).map((line) => line.data.path), ["old.json"]);
  assert.deepEqual((await readdir(dir)).sort(), ["journal", "old.json"]);
});

test("a file to take away that cannot be is refused before any is written; one that fails after says what was", async (t) => {
  const { dir, lines } = await library(t);
  await placeOutputs(dir, [{ path: "old.json", content: "{}" }]);
  await assert.rejects(placeOutputs(dir, three, undefined, { remove: ["journal/events.jsonl"] }), (error) => error.code === "OUTPUT_RECORD" && error.written.length === 0);
  assert.equal((await lines()).length, 1);
  const real = fsp.copyFile;
  fsp.copyFile = async (from, ...rest) => {
    if (String(from).endsWith("old.json")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC", syscall: "copyfile" });
    return real(from, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.copyFile = real; syncBuiltinESMExports(); });
  await assert.rejects(placeOutputs(dir, three, undefined, { remove: ["old.json"] }), (error) => {
    assert.deepEqual(error.written, ["one.txt", "two.txt", "three.txt"]);
    assert.match(error.message, /^old\.json was not taken away: ENOSPC/);
    return error.code === "OUTPUT_FAILED";
  });
});

test("what was paid for and cannot be put in its unit is kept outside it, and the error says where", async (t) => {
  const { root, dir } = await library(t);
  await mkdir(path.join(root, "outside"));
  await symlink(path.join(root, "outside"), path.join(dir, "out"));
  await assert.rejects(
    placeOutputs(dir, [{ path: "out/clip.mp4", content: "paid" }, { path: "out/clip.json", content: "{}" }], { correlationId: "run_1" }, { rescue: true }),
    (error) => {
      assert.equal(error.keptAt.length, 2);
      assert.ok(error.message.includes(path.join(root, "_recovered", "run_1", "out", "clip.mp4")));
      return true;
    },
  );
  assert.equal(await readFile(path.join(root, "_recovered", "run_1", "out", "clip.mp4"), "utf-8"), "paid");
  assert.deepEqual(await readdir(path.join(root, "outside")), []);
});

test("a file another change of this process holds is waited for a while, then refused; a stopped run does not wait", async (t) => {
  const { dir } = await library(t);
  let release;
  const held = withFileLocks([dir], () => new Promise((resolve) => { release = resolve; }));
  const history = { root: path.dirname(dir), unit: null, levelDir: dir, origin: "agent" };
  assert.equal((await writeFiles({ ...history, waitMs: 50 }, [{ path: "a", content: Buffer.from("a") }])).outcome, "busy");
  const controller = new AbortController();
  const asked = placeOutputs(dir, [{ path: "a", content: "paid" }], { signal: controller.signal }, { rescue: true });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(asked, (error) => error.code === "OUTPUT_BUSY" && error.keptAt.length === 1);
  release();
  await held;
  // Stopped, and nothing to wait for: what it made is put in place all the same.
  assert.equal((await placeOutputs(dir, [{ path: "a", content: "paid" }], { signal: controller.signal })).length, 1);
});

test("the cost of a step grows with its files, not with their square", async (t) => {
  const { dir } = await library(t);
  let reads = 0;
  const real = { readdir: fsp.readdir, readFile: fsp.readFile };
  for (const name of ["readdir", "readFile"]) fsp[name] = async (...args) => { reads += 1; return real[name](...args); };
  syncBuiltinESMExports();
  t.after(() => { Object.assign(fsp, real); syncBuiltinESMExports(); });
  const counted = [];
  for (const n of [20, 80]) {
    reads = 0;
    await placeOutputs(dir, Array.from({ length: n }, (_, i) => ({ path: `f${n}/${i}.txt`, content: `${i}` })));
    counted.push(reads);
  }
  assert.ok(counted[1] < counted[0] * 5, `${counted}`);
});

/** A tool at work in a process of its own, until it is killed. */
async function toolAtWork(t, dir, { busy = false } = {}) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { withStaging } from ${JSON.stringify(new URL("../src/unit-outputs.mjs", import.meta.url).href)};
    await withStaging(${JSON.stringify(dir)}, async (staging) => {
      process.stdout.write(staging + "\\n");
      ${busy ? "for (const until = Date.now() + 60_000; Date.now() < until;);" : "await new Promise((resolve) => setTimeout(resolve, 60_000));"}
    });`], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  const staging = await new Promise((resolve) => child.stdout.once("data", (data) => resolve(String(data).trim())));
  return { staging, kill: () => new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGKILL"); }) };
}

/** Have the lease of the work at `staging` lapsed since `ms`, as time would. */
async function lapse(staging, ms, resource) {
  const lock = JSON.parse(await readFile(`${staging}.lock`, "utf-8"));
  await writeFile(`${staging}.lock`, JSON.stringify({ ...lock, expiresAt: new Date(Date.now() - ms).toISOString(), ...(resource ? { resource } : {}) }));
}

test("what a dead owner left is removed by the next tool, and what a live one is making never is, however long since it was renewed", async (t) => {
  const { dir } = await library(t);
  const [live, dead] = await Promise.all([toolAtWork(t, dir, { busy: true }), toolAtWork(t, dir)]);
  await writeFile(path.join(live.staging, "frame.png"), "live");
  await utimes(live.staging, new Date(0), new Date(0));
  await lapse(live.staging, 48 * 3_600_000);
  await dead.kill();
  await withStaging(dir, async () => undefined);
  assert.equal(existsSync(dead.staging), true, "its lease has not lapsed: it may be of a process this one cannot see");
  await lapse(dead.staging, 1);
  await withStaging(dir, async () => undefined);
  assert.deepEqual([existsSync(dead.staging), existsSync(`${dead.staging}.lock`)], [false, false]);
  assert.equal(await readFile(path.join(live.staging, "frame.png"), "utf-8"), "live");
  // Of another machine, whose processes this one cannot ask for: a day past its lease.
  await lapse(live.staging, 3_600_000, "1@elsewhere");
  await withStaging(dir, async () => undefined);
  assert.equal(existsSync(live.staging), true);
  await lapse(live.staging, 25 * 3_600_000, "1@elsewhere");
  await withStaging(dir, async () => undefined);
  assert.equal(existsSync(live.staging), false);
});

test("no change of a unit's file touches what a tool is making there, whatever the file is called", async (t) => {
  const { root, dir } = await library(t);
  await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "clip.mp4"), "half");
    await placeOutputs(dir, [{ path: "making", content: "a file" }]);
    await placeOutputs(dir, [{ path: "making", content: "again" }]);
    const history = { root, unit: { channel: "lessons", series: "physics", episode: "tides" }, origin: "human" };
    for (const at of [".making", path.relative(dir, staging), `${path.relative(dir, staging)}/clip.mp4`]) {
      assert.equal((await deleteFile(history, { path: at, recursive: true })).outcome, "record");
      assert.equal((await writeFiles(history, [{ path: `${at}/x`, content: Buffer.from("x") }])).outcome, "record");
    }
    assert.equal(await readFile(path.join(staging, "clip.mp4"), "utf-8"), "half");
  });
});

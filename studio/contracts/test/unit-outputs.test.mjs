// What a tool makes put in its unit: together, kept, and said as one step (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseJournal } from "../src/journal.mjs";
import { OutputRefused, placeOutputs, stagedFiles, whereUnitIs, withStaging } from "../src/unit-outputs.mjs";
import { temporaryFor } from "../src/write-temporary.mjs";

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
    assert.equal(path.dirname(staging), dir);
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

test("a hidden folder a stopped process left is removed a day later, and one at work is not", async (t) => {
  const { dir } = await library(t);
  const [old, live] = [temporaryFor(path.join(dir, "making")), temporaryFor(path.join(dir, "making"))];
  for (const folder of [old, live]) await mkdir(folder);
  const before = new Date(Date.now() - 25 * 3_600_000);
  await utimes(old, before, before);
  await withStaging(dir, async () => undefined);
  assert.deepEqual([existsSync(old), existsSync(live)], [false, true]);
});

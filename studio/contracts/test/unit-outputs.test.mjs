// What a tool makes put in its unit: together, kept, and said as one step (ADR-0088).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { parseJournal } from "../src/journal.mjs";
import { recoveredFiles } from "../src/recovered.mjs";
import { OutputRefused, cacheOutput, orRescue, placeOutputs, rescueOutputs, stagedFiles, whereUnitIs, withStaging } from "../src/unit-outputs.mjs";
import { deleteFile, moveFile, restoreFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { decidesBy } from "../src/who-decides.mjs";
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
  assert.deepEqual(whereUnitIs(path.join(root, "lessons", "series", "physics")), { root, unit: null });
  assert.deepEqual(whereUnitIs(path.join(root, "lessons")), { root, unit: null });
  // A channel with no series yet is in its library by any other folder of a channel's.
  await mkdir(path.join(root, "young", "references"), { recursive: true });
  assert.deepEqual(whereUnitIs(path.join(root, "young")), { root, unit: null });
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

const RUN = "run_01KCAW2Q0000000000000000G1";
const outsideOf = async (root) => {
  const outside = path.join(root, "..", `${path.basename(root)}-outside`);
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "precious.txt"), "theirs");
  return outside;
};
const recoveredIn = async (level) => {
  const at = path.join(level, ".cache", "recovered");
  const runs = await readdir(at).catch(() => []);
  return Promise.all(runs.map(async (run) => ({
    run, list: (await readFile(path.join(at, run, "files.jsonl"), "utf-8")).trim().split("\n").map(JSON.parse), at: path.join(at, run),
  })));
};

/** The system's temporary folder, of this test alone. */
async function temporaryFolder(t, name = "tmp") {
  const at = path.join(await mkdtemp(path.join(tmpdir(), "unit-outputs-tmp-")), name);
  await mkdir(at, { recursive: true });
  const was = process.env.TMPDIR;
  process.env.TMPDIR = at;
  t.after(async () => {
    if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was;
    await rm(path.dirname(at), { recursive: true, force: true });
  });
  return at;
}

/** A disk under `root` that has room for files of at most `most` bytes, however they are written. */
function smallDisk(t, root, most) {
  const real = { writeFile: fsp.writeFile, copyFile: fsp.copyFile, rename: fsp.rename, open: fsp.open };
  const full = (to, size) => {
    if (String(to).startsWith(root) && size > most) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
  };
  fsp.writeFile = async (to, content, ...rest) => { full(to, content.length); return real.writeFile(to, content, ...rest); };
  fsp.copyFile = async (from, to, ...rest) => { full(to, (await stat(from)).size); return real.copyFile(from, to, ...rest); };
  fsp.open = async (at, ...rest) => {
    const handle = await real.open(at, ...rest);
    const write = handle.writeFile.bind(handle);
    handle.writeFile = async (content, ...more) => { full(at, content.length); return write(content, ...more); };
    return handle;
  };
  syncBuiltinESMExports();
  t.after(() => { Object.assign(fsp, real); syncBuiltinESMExports(); });
}

test("a full disk: the clip goes to the next place that can hold it, its record stays, and the error says where each is", async (t) => {
  const { root, dir } = await library(t);
  const temporary = await temporaryFolder(t);
  smallDisk(t, root, 1000);
  await mkdir(path.join(root, "outside"));
  await symlink(path.join(root, "outside"), path.join(dir, "out"));
  const clip = Buffer.alloc(5000, 1);
  const [told, lost] = [[], []];
  // The record given first: what was paid for is kept first all the same.
  await assert.rejects(
    placeOutputs(dir, [{ path: "out/clip.json", content: "{}" }, { path: "out/clip.mp4", content: clip }], { run: RUN, recovered: (at, revision) => told.push([at, revision]), lost: (file) => lost.push(file) }, { rescue: true }),
    (error) => {
      const [record, media] = error.rescued;
      assert.equal(record.at, path.join(dir, ".cache", "recovered", RUN, "2.json"));
      assert.ok(media.at.startsWith(temporary) && path.basename(media.at) === "1.mp4", String(media.at));
      assert.match(error.message, /out\/clip\.json is kept at .*2\.json, out\/clip\.mp4 is kept at .*1\.mp4/);
      return true;
    },
  );
  const [file] = told.filter(([at]) => at.startsWith("/"));
  assert.deepEqual(await readFile(file[0]), clip);
  assert.equal(file[1], revisionOf(clip));
  assert.deepEqual(lost, []);
});

test("a clip no place can hold is said NOT kept, and never kept; its record is", async (t) => {
  const { root, dir } = await library(t);
  const temporary = await temporaryFolder(t);
  smallDisk(t, path.dirname(root), 1000); // the temporary folder too
  const lost = [];
  await assert.rejects(
    placeOutputs(dir, [{ path: "assets/clip.mp4", content: Buffer.alloc(5000, 1) }, { path: "assets/clip.json", content: "{}" }], { run: RUN, lost: (file) => lost.push(file) }, { rescue: true }),
    (error) => {
      assert.match(error.message, /assets\/clip\.mp4 is NOT kept \(ENOSPC[^)]*\), assets\/clip\.json is kept at/);
      assert.doesNotMatch(error.message, /not lost/);
      return true;
    },
  );
  assert.deepEqual(lost.map(({ path: at, revision }) => [at, revision]), [["assets/clip.mp4", revisionOf(Buffer.alloc(5000, 1))]]);
  // Nothing half written is left, there or in the last place.
  assert.deepEqual((await readdir(path.join(dir, ".cache", "recovered", RUN))).sort(), ["2.json", "files.jsonl"]);
  assert.deepEqual((await readdir(temporary, { recursive: true })).filter((name) => name.endsWith(".mp4")), []);
});

test("what was made and not yet placed is kept when the work between fails, once", async (t) => {
  const { dir } = await library(t);
  await withStaging(dir, async (staging) => {
    const temporary = path.join(staging, "made.mp4");
    const files = [{ path: "output/film.mp4", temporary }];
    await writeFile(temporary, "an hour");
    await assert.rejects(orRescue(dir, files, { run: RUN }, async () => { throw new Error("the audit fell over"); }), /the audit fell over; output\/film\.mp4 is kept at .*1\.mp4/);
    // Placed already: there is nothing to keep.
    await writeFile(temporary, "another");
    await assert.rejects(orRescue(dir, files, { run: RUN }, async () => { await placeOutputs(dir, files); throw new Error("then it broke"); }), (error) => error.message === "then it broke");
  });
  assert.deepEqual((await recoveredIn(dir)).map(({ list }) => list.length), [1]);
});

test("a staging that cannot be written in is refused when it is taken, and leaves nothing", async (t) => {
  const { dir } = await library(t);
  const real = fsp.writeFile;
  fsp.writeFile = async (to, ...rest) => {
    if (path.basename(String(to)) === "proof") throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    return real(to, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.writeFile = real; syncBuiltinESMExports(); });
  let ran = false;
  await assert.rejects(withStaging(dir, async () => { ran = true; }), { code: "ENOSPC" });
  assert.deepEqual([ran, await readdir(dir)], [false, []]);
});

test("a dead tool's leftover that cannot be removed is left, said once, and stops no tool", async (t) => {
  const { dir } = await library(t);
  const id = "00000000-0000-4000-8000-000000000001";
  await mkdir(path.join(dir, ".making", id), { recursive: true });
  await writeFile(path.join(dir, ".making", `${id}.lock`), JSON.stringify({ token: "t", expiresAt: new Date(0).toISOString(), resource: `999999999@${hostname()}` }));
  const real = fsp.rm;
  fsp.rm = async (at, ...rest) => {
    if (path.basename(String(at)) === id) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return real(at, ...rest);
  };
  syncBuiltinESMExports();
  const said = [];
  const warn = console.warn;
  console.warn = (message) => said.push(String(message));
  t.after(() => { console.warn = warn; fsp.rm = real; syncBuiltinESMExports(); });
  for (let i = 0; i < 3; i++) assert.equal(await withStaging(dir, async () => "worked"), "worked");
  assert.equal(said.filter((line) => line.includes(id) && line.includes("EPERM")).length, 1);
  assert.equal(existsSync(path.join(dir, ".making", id)), true);
});

test("a leftover that is gone by the time it is looked at is nothing to do", async (t) => {
  const { dir } = await library(t);
  const id = "00000000-0000-4000-8000-000000000001";
  const lock = path.join(dir, ".making", `${id}.lock`);
  await mkdir(path.join(dir, ".making", id), { recursive: true });
  await writeFile(lock, JSON.stringify({ token: "t", expiresAt: new Date(0).toISOString(), resource: `999999999@${hostname()}` }));
  // Its owner ends between the lock being seen and being read, and between the folder being listed and removed.
  const real = { lstat: fsp.lstat, stat: fsp.stat, rm: fsp.rm };
  const gone = (name) => async (at, ...rest) => {
    if (String(at) === lock || String(at) === lock.slice(0, -5)) throw Object.assign(new Error(`ENOENT: no such file or directory, ${name} '${at}'`), { code: "ENOENT", syscall: name });
    return real[name](at, ...rest);
  };
  const said = [];
  const warn = console.warn;
  console.warn = (message) => said.push(String(message));
  t.after(() => { console.warn = warn; Object.assign(fsp, real); syncBuiltinESMExports(); });
  for (const name of ["stat", "rm"]) {
    Object.assign(fsp, real);
    fsp[name] = gone(name);
    syncBuiltinESMExports();
    assert.equal(await withStaging(dir, async () => "worked"), "worked");
  }
  assert.deepEqual(said, []);
});

test("a tool that begins or ends while another looks is not said to be nobody's", async (t) => {
  const { dir } = await library(t);
  const [began, ended] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const making = path.join(dir, ".making");
  await mkdir(path.join(making, ended), { recursive: true });
  await writeFile(path.join(making, `${began}.lock`), ""); // made, and not yet written
  const real = fsp.lstat;
  fsp.lstat = async (at, ...rest) => {
    // One writes its lock and makes its folder just before it is looked at; the other goes just after.
    if (String(at) === path.join(making, began) && !existsSync(at)) {
      await writeFile(`${at}.lock`, JSON.stringify({ token: "t", expiresAt: new Date(Date.now() + 60_000).toISOString(), resource: `${process.ppid}@${hostname()}` }));
      await mkdir(at);
    }
    const answer = await real(at, ...rest);
    if (String(at) === path.join(making, ended)) await rm(at, { recursive: true });
    return answer;
  };
  syncBuiltinESMExports();
  const said = [];
  const warn = console.warn;
  console.warn = (message) => said.push(String(message));
  t.after(() => { console.warn = warn; fsp.lstat = real; syncBuiltinESMExports(); });
  assert.equal(await withStaging(dir, async () => "worked"), "worked");
  assert.deepEqual(said, []);
  assert.deepEqual((await readdir(making)).sort(), [began, `${began}.lock`]);
});

test("the temporary folder is this user's alone; one of its name that is another's is not used, and the file is said to be nowhere", async (t) => {
  const { root, dir } = await library(t);
  const tmp = await temporaryFolder(t);
  smallDisk(t, root, 1000);
  const put = async () => {
    let rescued;
    await assert.rejects(placeOutputs(dir, [{ path: "clip.mp4", content: Buffer.alloc(2000, 1) }], { run: RUN, correlationId: RUN }, { rescue: true }), (error) => { rescued = error.rescued; return true; });
    return rescued[0];
  };
  assert.ok((await put()).at.startsWith(tmp));
  const [own] = await readdir(tmp);
  assert.equal((await stat(path.join(tmp, own))).mode & 0o777, 0o700);
  // Another user made the folder this one would use.
  const uid = process.getuid;
  process.getuid = () => uid() + 1;
  t.after(() => { process.getuid = uid; });
  const { at, why } = await put();
  assert.equal(at, null);
  assert.match(why, /belongs to another user/);
  // A place that could not hold it is left without a folder of the run.
  assert.deepEqual(await readdir(path.join(dir, ".cache", "recovered")), []);
});

test("two processes taking their staging in one unit over and over never fail for one another", async (t) => {
  const { dir } = await library(t);
  const each = 400; // the count reported for the change was made with 5,000 each (STAGING_RUNS)
  const runs = Number(process.env.STAGING_RUNS ?? each);
  const one = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { withStaging } from ${JSON.stringify(new URL("../src/unit-outputs.mjs", import.meta.url).href)};
      let failed = 0, first = "";
      for (let i = 0; i < ${runs}; i++) await withStaging(${JSON.stringify(dir)}, async () => undefined).catch((error) => { failed += 1; first ||= error.stack; });
      process.stdout.write(JSON.stringify({ failed, first }));`], { stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    child.stdout.on("data", (data) => { out += data; });
    child.stderr.on("data", (data) => { err += data; });
    child.once("error", reject);
    child.once("exit", () => resolve({ ...JSON.parse(out), err }));
  });
  for (const { failed, first, err } of await Promise.all([one(), one()])) assert.deepEqual([failed, first, err], [0, "", ""]);
  assert.equal(existsSync(path.join(dir, ".making")), false);
});

test("what was paid for and cannot be put in place is kept under its unit, numbered, with the name it had; the error says where", async (t) => {
  const { root, dir, lines } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, path.join(dir, "out"));
  const told = [];
  let kept;
  await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "b.mp4"), "second");
    // Two of one name, of two folders: both were paid for.
    const files = [{ path: "out/clip.mp4", content: "first" }, { path: "out/takes/clip.mp4", temporary: path.join(staging, "b.mp4") }, { path: "../../clip.mp4", content: "third" }];
    await assert.rejects(placeOutputs(dir, files, { run: RUN, correlationId: RUN, recovered: (at) => told.push(at) }, { rescue: true }), (error) => {
      kept = error.rescued.map((one) => one.at);
      for (const at of kept) assert.ok(error.message.includes(at), error.message);
      return error instanceof OutputRefused;
    });
  });
  const [one, ...others] = await recoveredIn(dir);
  assert.deepEqual([one.run, others], [RUN, []]);
  assert.deepEqual(await Promise.all(kept.map((at) => readFile(at, "utf-8"))), ["first", "second", "third"]);
  assert.deepEqual(one.list.map(({ file, path: was, bytes }) => [file, was, bytes]), [["1.mp4", "out/clip.mp4", 5], ["2.mp4", "out/takes/clip.mp4", 6], ["3.mp4", "../../clip.mp4", 5]]);
  assert.deepEqual(told, kept.map((at) => path.relative(root, at).split(path.sep).join("/")));
  assert.deepEqual(await readdir(outside), ["precious.txt"]);
  assert.deepEqual(await lines(), []);
  const { count, bytes, oldest } = await recoveredFiles(dir);
  assert.deepEqual([count, bytes, Number.isNaN(Date.parse(oldest))], [3, 16, false]);
  // The same run again, and two at once: none takes another's number.
  await Promise.all([1, 2, 3].map(() => assert.rejects(placeOutputs(dir, [{ path: "out/clip.mp4", content: "more" }], { run: RUN }, { rescue: true }))));
  assert.deepEqual((await readdir(one.at)).sort(), ["1.mp4", "2.mp4", "3.mp4", "4.mp4", "5.mp4", "6.mp4", "files.jsonl"]);
});

test("nothing a client sends names a folder: an id that climbs is data in the list, and leads nowhere", async (t) => {
  const { root, dir } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, path.join(dir, "out"));
  const before = (await readdir(path.join(root, ".."))).filter((name) => name.includes("zz-escaped"));
  for (const by of [{ correlationId: "../../../../../../../zz-escaped" }, { correlationId: RUN }, { run: "../../../../../../../zz-escaped" }]) {
    await assert.rejects(placeOutputs(dir, [{ path: "out/clip.mp4", content: "paid" }], by, { rescue: true }), (error) => {
      assert.equal(error.code, "OUTPUT_OUTSIDE");
      for (const { at } of error.rescued) assert.ok(at.startsWith(path.join(dir, ".cache", "recovered") + path.sep), at);
      return true;
    });
  }
  const kept = await recoveredIn(dir);
  assert.equal(kept.length, 3);
  for (const { run } of kept) assert.match(run, /^step_[0-9a-f-]{36}$/); // the engine's own, never the client's
  assert.deepEqual(kept.map(({ list }) => list[0].step).filter((id) => id === RUN), [RUN]);
  assert.deepEqual((await readdir(path.join(root, ".."))).filter((name) => name.includes("zz-escaped")), before);
  assert.deepEqual(await readdir(outside), ["precious.txt"]);
});

test("where a unit's cache is a link, or the unit is gone, what is recovered goes to the nearest level that can hold it", async (t) => {
  const { root, dir } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  const temporary = await temporaryFolder(t);
  const files = [{ path: "clip.mp4", content: "paid" }];
  await symlink(outside, path.join(dir, ".cache"));
  assert.equal((await rescueOutputs(dir, files, { run: RUN }))[0].at, path.join(root, "lessons", "series", "physics", ".cache", "recovered", RUN, "1.mp4"));
  await rm(path.join(root, "lessons", "series"), { recursive: true });
  assert.equal((await rescueOutputs(dir, files, { run: RUN }))[0].at, path.join(root, "lessons", ".cache", "recovered", RUN, "1.mp4"));
  await rm(path.join(root, "lessons"), { recursive: true });
  assert.equal((await rescueOutputs(dir, files, { run: RUN }))[0].at, path.join(root, ".cache", "recovered", RUN, "1.mp4"));
  await rm(path.join(root, ".cache"), { recursive: true });
  await mkdir(path.join(outside, "run"));
  await writeFile(path.join(outside, "run", "1.mp4"), "theirs, and not to be counted");
  for (const inside of [["recovered"], ["recovered", RUN]]) {
    await rm(path.join(root, ".cache"), { recursive: true, force: true });
    await mkdir(path.join(root, ".cache", ...inside.slice(0, -1)), { recursive: true });
    await symlink(outside, path.join(root, ".cache", ...inside));
    const [{ at }] = await rescueOutputs(dir, files, { run: RUN });
    assert.ok(at.startsWith(temporary), at); // no level can: the last place
    assert.deepEqual(await recoveredFiles(root), { count: 0, bytes: 0, oldest: null });
  }
  assert.deepEqual((await readdir(outside)).sort(), ["precious.txt", "run"]);
  assert.deepEqual(await readdir(path.join(outside, "run")), ["1.mp4"]);
});

/** Keep the first file put at `name` from its place until `until` resolves; answers when one has come. */
function holdPlacing(t, name, until) {
  const real = { link: fsp.link, rename: fsp.rename };
  let arrive, met = false;
  const arrived = new Promise((resolve) => { arrive = resolve; });
  for (const call of ["link", "rename"]) fsp[call] = async (from, to) => {
    if (!met && path.basename(String(to)) === name) {
      met = true;
      arrive();
      await until;
    }
    return real[call](from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { Object.assign(fsp, real); syncBuiltinESMExports(); });
  return arrived;
}
const soon = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("two steps at once on the same files: the second writes nothing until the first is whole", async (t) => {
  const { dir } = await library(t);
  let letGo;
  const arrived = holdPlacing(t, "b.txt", new Promise((resolve) => { letGo = resolve; }));
  const order = [];
  const step = (name) => placeOutputs(dir, ["a.txt", "b.txt"].map((at) => ({ path: at, content: name })), { placed: (at) => order.push(`${name} ${at}`) });
  const first = step("one");
  await arrived;
  const second = step("two");
  await soon(200);
  assert.deepEqual(order, ["one a.txt"]);
  letGo();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["one a.txt", "one b.txt", "two a.txt", "two b.txt"]);
});

test("a file another change of this process holds is waited for a while, then refused; a stopped run does not wait", async (t) => {
  const { dir } = await library(t);
  let release;
  const held = withFileLocks([dir], () => new Promise((resolve) => { release = resolve; }));
  const history = { root: path.dirname(dir), unit: null, levelDir: dir, origin: "agent" };
  assert.equal((await writeFiles({ ...history, waitMs: 50 }, [{ path: "a", content: Buffer.from("a") }])).outcome, "busy");
  const controller = new AbortController();
  const asked = placeOutputs(dir, [{ path: "a", content: "paid" }], { signal: controller.signal }, { rescue: true });
  const from = performance.now();
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(asked, (error) => error.code === "OUTPUT_BUSY" && error.rescued.every((one) => one.at !== null) && error.rescued.length === 1);
  assert.ok(performance.now() - from < 5_000, "it went on waiting after it was stopped");
  release();
  await held;
  // Stopped, and nothing to wait for: what it made is put in place all the same.
  assert.equal((await placeOutputs(dir, [{ path: "a", content: "paid" }], { signal: controller.signal })).length, 1);
});

test("a stopped run does not wait for another process either", async (t) => {
  const { root, dir } = await library(t);
  await mkdir(path.join(root, ".locks"));
  await writeFile(path.join(root, ".locks", "theirs.lock"), JSON.stringify({ token: "theirs", expiresAt: new Date(Date.now() + 600_000).toISOString(), resource: dir }));
  const controller = new AbortController();
  const from = performance.now();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(placeOutputs(dir, [{ path: "a", content: "paid" }], { signal: controller.signal }), { code: "OUTPUT_BUSY" });
  const took = performance.now() - from;
  assert.ok(took >= 40 && took < 5_000, `${took}`);
});

test("a .making that is a link is refused, and nothing is written or removed through it", async (t) => {
  const { root, dir } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  // As a dead owner's would look, there.
  const id = "00000000-0000-4000-8000-000000000000";
  await mkdir(path.join(outside, id));
  await writeFile(path.join(outside, `${id}.lock`), JSON.stringify({ token: "t", expiresAt: new Date(0).toISOString(), resource: `999999999@${hostname()}` }));
  const there = (await readdir(outside)).sort();
  await symlink(outside, path.join(dir, ".making"));
  let ran = false;
  await assert.rejects(withStaging(dir, async () => { ran = true; }), { code: "ENGINE_FOLDER" });
  assert.equal(ran, false);
  assert.deepEqual((await readdir(outside)).sort(), there);
  assert.equal(await readFile(path.join(outside, "precious.txt"), "utf-8"), "theirs");
});

test("a .making changed for a link while a tool works: nothing is taken from there, placed from there or removed there", async (t) => {
  const { root, dir } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  await withStaging(dir, async (staging) => {
    const id = path.basename(staging);
    await mkdir(path.join(outside, id));
    await writeFile(path.join(outside, id, "clip.mp4"), "theirs");
    await rename(path.join(dir, ".making"), path.join(dir, "moved"));
    await symlink(outside, path.join(dir, ".making"));
    await assert.rejects(placeOutputs(dir, [{ path: "clip.mp4", temporary: path.join(staging, "clip.mp4") }], undefined, { rescue: true }), (error) => error.code === "OUTPUT_FAILED" && error.rescued.length === 1 && error.rescued[0].at === null && /clip\.mp4 is NOT kept/.test(error.message));
  });
  assert.equal(existsSync(path.join(dir, "clip.mp4")), false);
  assert.deepEqual(await readdir(path.join(dir, ".cache", "recovered")).catch(() => []), []);
  const [id] = (await readdir(outside)).filter((name) => name !== "precious.txt");
  assert.equal(await readFile(path.join(outside, id, "clip.mp4"), "utf-8"), "theirs");
});

test("what is staged goes to a cache over what was there, with no line; never from or to a link", async (t) => {
  const { root, dir, lines } = await library(t);
  const outside = await outsideOf(root);
  t.after(() => rm(outside, { recursive: true, force: true }));
  for (const text of ["one", "two"]) await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "frame.jpg"), text);
    assert.equal(await cacheOutput(dir, path.join(staging, "frame.jpg"), ".cache", "previews"), path.join(dir, ".cache", "previews", "frame.jpg"));
  });
  assert.equal(await readFile(path.join(dir, ".cache", "previews", "frame.jpg"), "utf-8"), "two");
  assert.deepEqual([await lines(), existsSync(path.join(dir, ".revisions"))], [[], false]);
  await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "frame.jpg"), "three");
    await rm(path.join(dir, ".cache"), { recursive: true });
    await symlink(outside, path.join(dir, ".cache"));
    await assert.rejects(cacheOutput(dir, path.join(staging, "frame.jpg"), ".cache", "previews"), { code: "ENGINE_FOLDER" });
    await rm(path.join(dir, ".cache"));
    await mkdir(path.join(outside, path.basename(staging)));
    await writeFile(path.join(outside, path.basename(staging), "frame.jpg"), "theirs");
    await rename(path.join(dir, ".making"), path.join(dir, "moved"));
    await symlink(outside, path.join(dir, ".making"));
    await assert.rejects(cacheOutput(dir, path.join(staging, "frame.jpg"), ".cache", "previews"), { code: "ENGINE_FOLDER" });
    assert.equal(await readFile(path.join(outside, path.basename(staging), "frame.jpg"), "utf-8"), "theirs");
  });
  assert.equal(existsSync(path.join(dir, ".cache", "previews", "frame.jpg")), false);
});

test("the sweep takes only what the engine named, of an owner proven dead: the rest is left, and said", async (t) => {
  const { dir } = await library(t);
  const making = path.join(dir, ".making");
  const uuid = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  const dead = JSON.stringify({ token: "t", expiresAt: new Date(0).toISOString(), resource: `999999999@${hostname()}` });
  const lock = { [uuid(1)]: null, [uuid(2)]: "{half", [uuid(3)]: dead, "somebody's": dead, [uuid(4)]: JSON.stringify({ token: "t", expiresAt: new Date(0).toISOString(), resource: "who knows" }) };
  for (const [name, text] of Object.entries(lock)) {
    await mkdir(path.join(making, name), { recursive: true });
    await writeFile(path.join(making, name, "clip.mp4"), name);
    if (text !== null) {
      await writeFile(path.join(making, `${name}.lock`), text);
      await utimes(path.join(making, `${name}.lock`), new Date(0), new Date(0));
    }
  }
  const said = [];
  const warn = console.warn;
  console.warn = (message) => said.push(String(message));
  t.after(() => { console.warn = warn; });
  await withStaging(dir, async () => undefined);
  const left = (await readdir(making)).filter((name) => !name.endsWith(".lock")).sort();
  assert.deepEqual(left, [uuid(1), uuid(2), uuid(4), "somebody's"].sort());
  for (const name of [uuid(1), uuid(2), uuid(4)]) assert.ok(said.some((line) => line.includes(name)), `${name}: ${said}`);
  assert.equal(await readFile(path.join(making, uuid(1), "clip.mp4"), "utf-8"), uuid(1));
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

test("a file is taken away only at the revision it was read at, when one is given", async (t) => {
  const { dir } = await library(t);
  const [{ revision }] = await placeOutputs(dir, [{ path: "pin.json", content: "read" }]);
  await placeOutputs(dir, [{ path: "pin.json", content: "another's" }]);
  const remove = (expected) => placeOutputs(dir, [], undefined, { remove: [{ path: "pin.json", expected }] });
  await assert.rejects(remove(revision), (error) => error.code === "OUTPUT_STALE");
  assert.equal(await readFile(path.join(dir, "pin.json"), "utf-8"), "another's");
  await remove(revisionOf("another's"));
  assert.equal(existsSync(path.join(dir, "pin.json")), false);
  await assert.rejects(remove(revisionOf("another's")), (error) => error.code === "OUTPUT_STALE");
});

test("what says who decides is taken away, moved and put back for the agent only where the judge lets it, whoever asks for it (ADR-0136)", async (t) => {
  const { root, dir } = await library(t);
  const [declares, aside] = ["pipeline.yaml", "was.yaml"].map((name) => path.join(dir, name));
  t.after(() => decidesBy(undefined));
  let less = null;
  const asked = [];
  decidesBy((_root, _key, change) => { asked.push(change); return less; });
  const history = { root, unit: { channel: "lessons", series: "physics", episode: "tides" }, origin: "agent" };
  const person = { ...history, origin: "human" };
  assert.equal((await writeFiles(person, [{ path: "pipeline.yaml", content: Buffer.from("pipeline: one\n") }])).outcome, "written");
  const { files: [{ previous }] } = await writeFiles(person, [{ path: "pipeline.yaml", content: Buffer.from("pipeline: two\n") }]);
  assert.deepEqual(asked, [], "a person is not judged");
  less = { unit: "lessons/physics/tides", why: "it runs less" };
  const refused = (error) => /it runs less \(ADR-0136\)/.test(`${error.message} ${error.cause?.message ?? ""}`);
  await assert.rejects(placeOutputs(dir, [], undefined, { remove: ["pipeline.yaml"] }), refused);
  await assert.rejects(deleteFile(history, { path: "pipeline.yaml" }), refused);
  await assert.rejects(moveFile(history, { from: "pipeline.yaml", to: "was.yaml" }), refused);
  await assert.rejects(restoreFile(history, { path: "pipeline.yaml", id: previous.id }), refused);
  assert.equal(await readFile(declares, "utf-8"), "pipeline: two\n");
  assert.equal(existsSync(aside), false);
  assert.deepEqual(asked.at(-1).writes, [{ real: declares, content: Buffer.from("pipeline: one\n") }]);
  less = null;
  assert.equal((await restoreFile(history, { path: "pipeline.yaml", id: previous.id })).outcome, "restored");
  await placeOutputs(dir, [], undefined, { remove: ["pipeline.yaml"] });
  assert.equal(existsSync(declares), false);
});

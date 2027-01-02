// The one reader of what a level holds, in its three shapes, and how long each kind
// of file may be (regular-file.mjs, held-files.mjs).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import fs, { appendFileSync, closeSync, constants, mkdirSync, mkdtempSync, readFileSync, readSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { HELD_FILES, HeldUnread, askHeld, askHeldSync, askHeldTextSync, mostOf, needHeld, needHeldHash, needHeldSync, readHeld, readHeldSync, readHeldText, readHeldTextSync } from "../src/held-files.mjs";
import * as disk from "../src/disk.mjs";
import { copyRegularFile, copyRegularFileSync, hashRegularFile, openRegularFile, openRegularFileSync, readRegularFile, readRegularFileSync, someLineSync, whyNotRead } from "../src/regular-file.mjs";

const box = (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "held-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const SHAPES = {
  "at once": (file, options) => readRegularFileSync(file, options),
  "waited for": (file, options) => readRegularFile(file, options),
  "through the gate": (file, options) => disk.within({}, () => readRegularFile(file, options)),
  "held open": async (file, options) => {
    const { handle, stat } = await openRegularFile(file, options);
    try {
      assert.ok(stat.isFile());
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  },
  "held open, at once": (file, options) => {
    const fd = openRegularFileSync(file, options);
    try {
      const bytes = Buffer.alloc(64);
      return bytes.subarray(0, readSync(fd, bytes));
    } finally {
      closeSync(fd);
    }
  },
};
const NO_FILE = {
  "a folder": (at) => mkdirSync(at),
  "a link to a folder": (at) => { mkdirSync(`${at}-there`); symlinkSync(`${at}-there`, at); },
  ...(process.platform === "win32" ? {} : { "a pipe": (at) => execFileSync("mkfifo", [at]), "a device": (at) => symlinkSync("/dev/zero", at) }),
};

for (const [shape, read] of Object.entries(SHAPES)) {
  test(`${shape}: a file is read, by its name or through a link, up to the most it may be and no longer`, async (t) => {
    const dir = box(t), file = path.join(dir, "a");
    writeFileSync(file, "twelve bytes");
    symlinkSync(file, path.join(dir, "b"));
    for (const at of [file, path.join(dir, "b")]) assert.equal(String(await read(at, { maxBytes: 12 })), "twelve bytes");
    await assert.rejects(async () => read(file, { maxBytes: 11 }), (error) => error.code === "FILE_TOO_LARGE" && whyNotRead(error) === "it is 12 bytes, over the 11 that are read");
    await assert.rejects(async () => read(path.join(dir, "none")), { code: "ENOENT" });
  });

  for (const [what, make] of Object.entries(NO_FILE)) {
    test(`${shape}: ${what} is no file, is not waited for, and the reason names no place`, async (t) => {
      const at = path.join(box(t), "a");
      make(at);
      await assert.rejects(async () => read(at), (error) => error.code === "NOT_A_REGULAR_FILE" && !whyNotRead(error).includes(at));
    });
  }
}

test("nothing is left open, whatever was read or refused", { skip: process.platform !== "linux" }, async (t) => {
  const dir = box(t), file = path.join(dir, "a");
  writeFileSync(file, "x");
  for (const read of Object.values(SHAPES)) for (const [at, options] of [[file, {}], [file, { maxBytes: 0 }], [dir, {}]]) await Promise.resolve().then(() => read(at, options)).catch(() => undefined);
  const open = await Promise.all((await fsp.readdir("/proc/self/fd")).map((fd) => fsp.readlink(`/proc/self/fd/${fd}`).catch(() => "")));
  assert.deepEqual(open.filter((at) => at.startsWith(dir)), []);
});

test("one that grows as it is read is read as it was when it was opened", async (t) => {
  const file = path.join(box(t), "a");
  writeFileSync(file, "first\n");
  const { open } = fsp;
  t.after(() => { fsp.open = open; });
  fsp.open = async (...given) => {
    const handle = await open(...given);
    const { stat } = handle;
    handle.stat = async (...rest) => {
      const seen = await stat.apply(handle, rest);
      appendFileSync(file, "second\n");
      return seen;
    };
    return handle;
  };
  assert.equal(String(await readRegularFile(file, { maxBytes: 6 })), "first\n");
});

/** Each way a file is read whole. */
const WHOLE = {
  "at once": (file, options) => readRegularFileSync(file, options),
  "waited for": (file, options) => readRegularFile(file, options),
  "a line at a time": (file, options) => {
    const lines = [];
    someLineSync(file, (line) => { lines.push(line); return false; }, options);
    return lines.map((line) => `${line}\n`).join("");
  },
  "by a copy": (file) => {
    copyRegularFileSync(file, `${file}-copy`);
    return readFileSync(`${file}-copy`);
  },
};
for (const [shape, read] of Object.entries(WHOLE)) {
  for (const [what, was] of [["empty", ""], ["short", "first ten\n"]]) {
    test(`${shape}: a file is read no further than it was when it was opened, whatever is added to it meanwhile: one that was ${what}`, async (t) => {
      const file = path.join(box(t), "a");
      writeFileSync(file, was);
      const { fstatSync } = fs, { open } = fsp, { readSync: readNow } = fs;
      t.after(() => { Object.assign(fs, { fstatSync, readSync: readNow }); fsp.open = open; syncBuiltinESMExports(); });
      // Longer each time it is looked at, and each time it is read: whoever reads to its end never comes to it, and is stopped.
      let times = 0;
      const longer = () => {
        if ((times += 1) > 100) throw new Error("it is read without end");
        appendFileSync(file, "and more\n".repeat(20_000));
      };
      fs.fstatSync = (...given) => { const stat = fstatSync(...given); longer(); return stat; };
      fs.readSync = (...given) => { const size = readNow(...given); longer(); return size; };
      fsp.open = async (...given) => {
        const handle = await open(...given), { stat, read: readOn } = handle;
        handle.stat = async (...rest) => { const seen = await stat.apply(handle, rest); longer(); return seen; };
        handle.read = async (...rest) => { const some = await readOn.apply(handle, rest); longer(); return some; };
        return handle;
      };
      syncBuiltinESMExports();
      const bytes = String(await read(file, { maxBytes: 10 }));
      assert.ok(times > 0);
      // A copy is the system's own, and is of the file as it is then.
      if (shape === "by a copy") assert.ok(bytes.startsWith(was) && bytes.length <= was.length + 180_000);
      else assert.equal(bytes, was);
    });
  }
}

test("a copy is of the file that was looked at, whatever has its name by then", { skip: process.platform !== "linux" }, (t) => {
  const dir = box(t), file = path.join(dir, "a");
  writeFileSync(file, "what was looked at");
  writeFileSync(path.join(dir, "other"), "another");
  const { fstatSync } = fs;
  t.after(() => { fs.fstatSync = fstatSync; syncBuiltinESMExports(); });
  fs.fstatSync = (...given) => {
    const seen = fstatSync(...given);
    if (readFileSync(file, "utf-8") !== "another") fs.renameSync(path.join(dir, "other"), file);
    return seen;
  };
  syncBuiltinESMExports();
  copyRegularFileSync(file, path.join(dir, "b"));
  assert.deepEqual([readFileSync(path.join(dir, "b"), "utf-8"), readFileSync(file, "utf-8")], ["what was looked at", "another"]);
});

test("a copy is of a file alone, with its bytes and its mode", (t) => {
  const dir = box(t), file = path.join(dir, "a");
  writeFileSync(file, "bytes", { mode: 0o640 });
  copyRegularFileSync(file, path.join(dir, "b"), constants.COPYFILE_FICLONE);
  assert.equal(readFileSync(path.join(dir, "b"), "utf-8"), "bytes");
  assert.throws(() => copyRegularFileSync(file, path.join(dir, "b"), constants.COPYFILE_EXCL), { code: "EEXIST" });
  assert.throws(() => copyRegularFileSync(dir, path.join(dir, "c")), { code: "NOT_A_REGULAR_FILE" });
  assert.equal(readFileSync(path.join(dir, "b"), "utf-8"), "bytes");
});

test("each kind says what it is, where it is kept and how long it may be, and is read up to that", async (t) => {
  const MiB = 2 ** 20;
  assert.deepEqual(Object.fromEntries(Object.entries(HELD_FILES).map(([kind, { most }]) => [kind, most / MiB])), {
    settings: 1, ignore: 1 / 32, pipeline: 1, manifest: 4, style: 4, template: 16, who: 0.25, record: 8, spec: 8, assets: 64, cut: 64, journal: 64, media: Infinity,
  });
  const file = path.join(box(t), "a");
  for (const [kind, { what, at, most }] of Object.entries(HELD_FILES)) {
    assert.ok(what !== "" && at.length > 0, kind);
    if (most === Infinity) continue;
    assert.equal(mostOf(kind), most);
    writeFileSync(file, "");
    truncateSync(file, most + 1);
    for (const read of [readHeld, readHeldText, async (...given) => readHeldSync(...given), async (...given) => readHeldTextSync(...given)]) await assert.rejects(read(kind, file), { code: "FILE_TOO_LARGE" }, kind);
    truncateSync(file, most);
    if (most <= 8 * MiB) assert.deepEqual([(await readHeld(kind, file)).length, readHeldSync(kind, file).length], [most, most], kind);
  }
});

test("what a file holds, asked for by whoever says what it could not read: nothing where there is none, and where there is one that cannot be read, which, why and what a person does", async (t) => {
  const dir = box(t), at = (name) => path.join(dir, name);
  writeFileSync(at("there"), "said");
  symlinkSync(at("there"), at("linked"));
  const SHAPES = { "at once": askHeldSync, "waited for": askHeld }, NEEDS = { "at once": needHeldSync, "waited for": needHeld, "its hash": needHeldHash };
  for (const [shape, ask] of Object.entries(SHAPES)) {
    for (const name of ["there", "linked"]) assert.equal(String(await ask("settings", at(name), "a/b")), "said", shape);
    assert.equal(await ask("settings", at("none"), "a/b"), null, shape);
  }
  assert.equal(askHeldTextSync("settings", at("there"), "a/b"), "said");
  assert.equal(askHeldTextSync("settings", at("none"), "a/b"), null);
  assert.equal(await needHeldHash("media", at("linked"), "a/b"), createHash("sha256").update("said").digest("hex"));
  for (const need of Object.values(NEEDS)) await assert.rejects(async () => need("settings", at("none"), "a/b"), (error) => error instanceof HeldUnread && error.shown === "a/b" && error.message === "a/b is not there");

  symlinkSync(at("gone"), at("to nothing"));
  writeFileSync(at("long"), "");
  truncateSync(at("long"), mostOf("settings") + 1);
  for (const [what, make] of Object.entries(NO_FILE)) make(at(what));
  for (const what of ["to nothing", "long", path.join("there", "under"), ...Object.keys(NO_FILE)]) for (const [shape, ask] of Object.entries({ ...SHAPES, ...Object.fromEntries(Object.entries(NEEDS).map(([name, need]) => [`${name}, needed`, need])) })) {
    await assert.rejects(async () => ask("settings", at(what), "a/b"), (error) => error instanceof HeldUnread && /^a\/b cannot be read: it is .+\. A person puts the file right, or takes it away, and the same can be asked again$/.test(error.message) && !error.message.includes(dir), `${what}, ${shape}`);
  }
});

test("a hash is of what the file held when it was opened, a piece at a time, and stops when it is asked to", async (t) => {
  const dir = box(t), file = path.join(dir, "a"), bytes = Buffer.alloc(3 * 2 ** 20 + 7, "ab");
  writeFileSync(file, bytes);
  const made = hashRegularFile(file);
  assert.equal(await made, createHash("sha256").update(bytes).digest("hex"));
  await assert.rejects(hashRegularFile(file, { maxBytes: 9 }), { code: "FILE_TOO_LARGE" });
  await assert.rejects(hashRegularFile(file, { signal: AbortSignal.abort(new Error("stopped")) }), /stopped/);
  // One that is written to as it is read: what is added is none of it.
  let asked = 0;
  assert.equal(await hashRegularFile(file, { signal: { throwIfAborted: () => { if ((asked += 1) === 1) appendFileSync(file, Buffer.alloc(2 ** 21, "z")); } } }), createHash("sha256").update(bytes).digest("hex"));
  assert.ok(asked > 1);
  writeFileSync(path.join(dir, "empty"), "");
  assert.equal(await hashRegularFile(path.join(dir, "empty")), createHash("sha256").digest("hex"));
});

test("a copy waited for is of a regular file alone, and takes no place of one where it may not", async (t) => {
  const dir = box(t), file = path.join(dir, "a"), to = path.join(dir, "b");
  writeFileSync(file, "said");
  await copyRegularFile(file, to);
  assert.equal(readFileSync(to, "utf-8"), "said");
  await assert.rejects(copyRegularFile(file, to, constants.COPYFILE_EXCL), { code: "EEXIST" });
  for (const [what, make] of Object.entries(NO_FILE)) {
    make(path.join(dir, what));
    await assert.rejects(copyRegularFile(path.join(dir, what), path.join(dir, "c")), { code: "NOT_A_REGULAR_FILE" }, what);
  }
  assert.ok(!fs.existsSync(path.join(dir, "c")));
});

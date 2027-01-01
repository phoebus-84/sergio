// The one reader of what a level holds, in its three shapes, and how long each kind
// of file may be (regular-file.mjs, held-files.mjs).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import fs, { appendFileSync, closeSync, constants, mkdirSync, mkdtempSync, readFileSync, readSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { HELD_FILES, mostOf, readHeld, readHeldSync, readHeldText, readHeldTextSync } from "../src/held-files.mjs";
import * as disk from "../src/disk.mjs";
import { copyRegularFileSync, openRegularFile, openRegularFileSync, readRegularFile, readRegularFileSync, someLineSync, whyNotRead } from "../src/regular-file.mjs";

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
  test(`${shape}: one that grows once it is looked at is read as long as it was, and never past the most it may be`, async (t) => {
    const file = path.join(box(t), "a");
    writeFileSync(file, "first ten\n");
    const { fstatSync } = fs, { open } = fsp;
    t.after(() => { fs.fstatSync = fstatSync; fsp.open = open; syncBuiltinESMExports(); });
    const grown = (stat) => { appendFileSync(file, "and a hundred more\n".repeat(6)); return stat; };
    fs.fstatSync = (...given) => grown(fstatSync(...given));
    fsp.open = async (...given) => {
      const handle = await open(...given), { stat } = handle;
      handle.stat = async (...rest) => grown(await stat.apply(handle, rest));
      return handle;
    };
    syncBuiltinESMExports();
    const bytes = String(await read(file, { maxBytes: 10 }));
    // A copy is the system's own, and is of the file as it is then: no more than that.
    if (shape === "by a copy") assert.ok(bytes.startsWith("first ten\n") && bytes.length <= 124, bytes);
    else assert.equal(bytes, "first ten\n");
  });

  test(`${shape}: a file that says it holds nothing, and goes on without end, is read as holding nothing`, { skip: process.platform !== "linux" }, async (t) => {
    const file = path.join(box(t), "a");
    symlinkSync("/proc/self/pagemap", file);
    // In a process of its own, with an end: what reads on without one is stopped, and the test fails.
    const code = `import * as r from ${JSON.stringify(new URL("../src/regular-file.mjs", import.meta.url).href)};
      const at = ${JSON.stringify(file)}, by = { "at once": () => r.readRegularFileSync(at, { maxBytes: 64 }).length, "waited for": async () => (await r.readRegularFile(at, { maxBytes: 64 })).length,
        "a line at a time": () => Number(r.someLineSync(at, () => false, { maxBytes: 64 })), "by a copy": () => { r.copyRegularFileSync(at, at + "-copy"); return (await0(at + "-copy")); } };
      const await0 = (to) => process.getBuiltinModule("node:fs").statSync(to).size;
      console.log(await by[${JSON.stringify(shape)}]());`;
    assert.equal(execFileSync(process.execPath, ["--max-old-space-size=256", "--input-type=module", "-e", code], { encoding: "utf-8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim(), "0");
  });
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
    settings: 1, pipeline: 1, manifest: 4, style: 4, template: 16, who: 0.25, record: 8, spec: 8, assets: 64, cut: 64, journal: 64, media: Infinity,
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

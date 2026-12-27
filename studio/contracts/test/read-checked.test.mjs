// What a caller's bound does to a file read as the one that was checked. How it
// is held to its unit is tried with the agent's guards (trust-guards-links.test.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readCheckedFile, readCheckedFileSync, readRegularFileSync } from "../src/read-checked.mjs";

test("a file is read up to a bound, and one past it is refused", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "read-checked-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.wav");
  writeFileSync(file, "12345");
  assert.equal((await readCheckedFile(root, file, { maxBytes: 5 })).toString(), "12345");
  assert.equal((await readCheckedFile(root, file)).toString(), "12345");
  await assert.rejects(readCheckedFile(root, file, { maxBytes: 4 }), /is 5 bytes, over the 4/);
  await assert.rejects(readCheckedFile(root, file, { maxBytes: 5, beforeOpen: () => appendFileSync(file, "6") }), /is 6 bytes/);
  writeFileSync(file, "");
  assert.equal((await readCheckedFile(root, file, { maxBytes: 4 })).length, 0);
});

test("a file read at once is read up to a bound too, and one past it is refused unread", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "read-checked-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.json");
  writeFileSync(file, "12345");
  assert.equal(readRegularFileSync(file, { maxBytes: 5 }).toString(), "12345");
  assert.equal(readRegularFileSync(file).toString(), "12345");
  assert.throws(() => readRegularFileSync(file, { maxBytes: 4 }), { code: "FILE_TOO_LARGE", message: /is 5 bytes, over the 4/ });
});

test("a file read at once, or refused, leaves nothing open (told on Linux alone)", { skip: process.platform !== "linux" }, (t) => {
  const [root, out] = [0, 1].map(() => mkdtempSync(path.join(tmpdir(), "read-checked-")));
  t.after(() => [root, out].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const at = (name) => path.join(root, name);
  writeFileSync(at("a.json"), "12345");
  writeFileSync(path.join(out, "o.json"), "outside");
  mkdirSync(at("folder"));
  execFileSync("mkfifo", [at("pipe")]);
  const swapped = { beforeOpen: () => { rmSync(at("sub"), { recursive: true }); symlinkSync(out, at("sub")); } };
  const fresh = () => { rmSync(at("sub"), { recursive: true, force: true }); mkdirSync(at("sub")); writeFileSync(at("sub/o.json"), "in"); };
  const open = () => readdirSync("/proc/self/fd").length;
  const ways = {
    "read": () => assert.equal(readCheckedFileSync(root, at("a.json")).toString(), "12345"),
    "read by its path": () => assert.equal(readCheckedFileSync(root, at("a.json"), { kernelPlace: false }).toString(), "12345"),
    "too long": () => assert.throws(() => readCheckedFileSync(root, at("a.json"), { maxBytes: 4 }), { code: "FILE_TOO_LARGE" }),
    "a pipe": () => assert.throws(() => readCheckedFileSync(root, at("pipe")), { code: "NOT_A_REGULAR_FILE" }),
    "a folder": () => assert.throws(() => readCheckedFileSync(root, at("folder")), { code: "NOT_A_REGULAR_FILE" }),
    "outside when opened": () => { fresh(); assert.throws(() => readCheckedFileSync(root, at("sub/o.json"), swapped), { code: "PATH_LINK_ESCAPE" }); },
    "outside when opened, by its path": () => { fresh(); assert.throws(() => readCheckedFileSync(root, at("sub/o.json"), { ...swapped, kernelPlace: false }), { code: "PATH_LINK_ESCAPE" }); },
  };
  for (const [way, once] of Object.entries(ways)) {
    once();
    const before = open();
    for (let i = 0; i < 20; i += 1) once();
    assert.equal(open(), before, way);
  }
});

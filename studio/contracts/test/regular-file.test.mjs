// A regular file read a line at a time, until a line answers (regular-file.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOURNAL_LONGEST, readRegularFileSync, someLineSync } from "../src/regular-file.mjs";

const box = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "regular-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, text) => { const at = join(dir, name); if (text !== undefined) writeFileSync(at, text); return at; };
};
const all = (file, options) => { const lines = []; assert.equal(someLineSync(file, (line) => { lines.push(line); return false; }, options), false); return lines; };

test("each line is handed on whole and in order, wherever a piece ends", (t) => {
  const at = box(t);
  // Lines of every length about a piece's, with letters of two and four bytes that a piece ends in the middle of.
  const lines = [0, 1, 65_533, 65_534, 65_535, 65_536, 65_537, 200_000].flatMap((n) => ["x".repeat(n), `è😀${"é".repeat(n / 2)}😀`]);
  assert.deepEqual(all(at("a", lines.join("\n"))), lines);
  assert.deepEqual(all(at("b", `${lines.join("\n")}\n`)), lines);
  assert.deepEqual(all(at("c", "")), []);
  assert.deepEqual(all(at("d", "\n\r\n")), ["", "\r"]);
});

test("the first line that answers ends the reading", (t) => {
  const at = box(t);
  const asked = [];
  // Past the ceiling too: what comes after the answer is not read.
  assert.equal(someLineSync(at("a", `one\ntwo\nthree\n${"x\n".repeat(100_000)}`), (line) => { asked.push(line); return line === "two"; }, { maxBytes: 8 }), true);
  assert.deepEqual(asked, ["one", "two"]);
  assert.equal(someLineSync(at("b", "one\nlast"), (line) => line === "last"), true);
  assert.throws(() => someLineSync(at("c", "one\n"), () => { throw new Error("its own"); }), /its own/);
});

test("a file with no answer as far as it is read is too large, and one that ends there is not", (t) => {
  const at = box(t);
  const text = "line\n".repeat(20_000);
  assert.equal(all(at("a", text), { maxBytes: text.length }).length, 20_000);
  assert.throws(() => all(at("a"), { maxBytes: text.length - 1 }), { code: "FILE_TOO_LARGE" });
  assert.equal(JOURNAL_LONGEST, 64 * 1024 * 1024);
});

test("an answer past the ceiling is none, to the byte", (t) => {
  const file = box(t)("a", "one\ntwo\nthree\n");
  const says = (word, maxBytes) => someLineSync(file, (line) => line === word, { maxBytes });
  // A line is read when its end is.
  for (const [word, end] of [["one", 4], ["two", 8]]) {
    assert.equal(says(word, end), true, word);
    assert.throws(() => says(word, end - 1), { code: "FILE_TOO_LARGE" }, word);
  }
  assert.equal(says("three", 14), true);
  assert.throws(() => says("three", 13), { code: "FILE_TOO_LARGE" });
});

test("what is no regular file is not read, by either reader, and nothing is waited for", (t) => {
  const at = box(t);
  execFileSync("mkfifo", [at("pipe")]);
  symlinkSync("/dev/zero", at("device"));
  mkdirSync(at("folder"));
  for (const read of [(file) => readRegularFileSync(file), (file) => someLineSync(file, () => false)]) {
    for (const name of ["pipe", "device", "folder"]) assert.throws(() => read(at(name)), { code: "NOT_A_REGULAR_FILE" }, name);
    assert.throws(() => read(at("none")), { code: "ENOENT" });
  }
});

// A program of the engine's own is started so that what a folder holds decides
// nothing of it: on this Node, and on the bun of this machine, really started.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EMPTY_FILE, ownRuntime } from "../src/runtime.mjs";
import { bun, folder } from "./bun.mjs";

const skip = bun ? false : "there is no bun on this machine";
const PROGRAM = `console.log(JSON.stringify({ first: globalThis.first ?? null, planted: process.env.PLANTED ?? null, args: process.argv.slice(2) }))`;
/** A folder that says what is to run first and what is in the environment, and a program elsewhere. */
function planted(t) {
  const dir = folder(t, { "bunfig.toml": 'preload = ["./first.mjs"]\n', "first.mjs": "globalThis.first = true;\n", ".env": "PLANTED=env\n", ".env.local": "PLANTED=local\n" });
  return { dir, program: join(folder(t, { "program.mjs": PROGRAM }), "program.mjs") };
}
const ran = ({ command, args }, cwd) => JSON.parse(execFileSync(command, args, { cwd, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: cwd } }));

test("on Node the command is this Node, and the arguments are as given", () => {
  const args = ["--max-old-space-size=100", "program.mjs", "a"];
  assert.deepEqual(ownRuntime(args, { isBun: false }), { command: process.execPath, args });
  if (!process.versions.bun) assert.deepEqual(ownRuntime(args), { command: process.execPath, args });
});

test("on bun its options come first, before the runtime's own and the program", () => {
  assert.deepEqual(ownRuntime(["--smol", "program.mjs", "a"], { command: "/bun", isBun: true }), { command: "/bun", args: [`--config=${EMPTY_FILE}`, `--env-file=${EMPTY_FILE}`, "--smol", "program.mjs", "a"] });
  assert.equal(statSync(EMPTY_FILE).size, 0);
});

test("the file the engine carries is looked at each time: one that is not there, not empty or not a file starts nothing", (t) => {
  const dir = folder(t, { full: "preload = []\n" });
  mkdirSync(join(dir, "folder"));
  symlinkSync(EMPTY_FILE, join(dir, "link")); // empty today, wherever it leads
  for (const [name, says] of [["none", /could not be read \(ENOENT\)/], ["full", /is not empty/], ["folder", /is not a plain file/], ["link", /is not a plain file/]]) {
    assert.throws(() => ownRuntime(["program.mjs"], { isBun: true, empty: join(dir, name) }), says);
  }
});

test("what it says puts the file back does so, whatever is in its place", (t) => {
  const dir = folder(t, { empty: "" });
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
  git("init", "-q");
  git("add", "empty");
  git("commit", "-qm", "the file");
  const empty = join(dir, "empty");
  for (const put of [() => {}, () => writeFileSync(empty, "preload = []\n"), () => mkdirSync(empty), () => symlinkSync(EMPTY_FILE, empty)]) {
    rmSync(empty, { recursive: true });
    put();
    let said = "";
    try { ownRuntime(["program.mjs"], { command: "/bun", isBun: true, empty }); } catch (error) { said = error.message; }
    const command = /Put it back with: (git .*?) \(/.exec(said)?.[1];
    assert.ok(command, said);
    execFileSync("sh", ["-c", command], { stdio: "pipe" });
    assert.equal(readFileSync(empty, "utf-8"), "");
    assert.equal(ownRuntime(["program.mjs"], { command: "/bun", isBun: true, empty }).command, "/bun");
  }
});

test("bun: nothing of the folder runs first or is in the environment, and the program has its arguments", { skip }, (t) => {
  const { dir, program } = planted(t);
  const start = (args) => ran({ command: bun, args }, dir);
  assert.deepEqual(start([program, "a"]), { first: true, planted: "local", args: ["a"] }, "bun does read them");
  assert.deepEqual(ran(ownRuntime([program, "a", "--config=b"], { command: bun, isBun: true }), dir), { first: null, planted: null, args: ["a", "--config=b"] });
  assert.deepEqual(ran(ownRuntime(["--max-old-space-size=300", program], { command: bun, isBun: true }), dir), { first: null, planted: null, args: [] });
});

test("bun: a process started so starts its own the same way", { skip }, (t) => {
  const { dir, program } = planted(t);
  const parent = join(folder(t, { "parent.mjs": `import { execFileSync } from "node:child_process"; import { ownRuntime } from ${JSON.stringify(new URL("../src/runtime.mjs", import.meta.url).href)};
    const { command, args } = ownRuntime([${JSON.stringify(program)}]); process.stdout.write(execFileSync(command, args));` }), "parent.mjs");
  assert.deepEqual(ran(ownRuntime([parent], { command: bun, isBun: true }), dir), { first: null, planted: null, args: [] });
});

test("Node reads neither", (t) => {
  if (process.versions.bun) return t.skip("this is bun");
  const { dir, program } = planted(t);
  const got = spawnSync(process.execPath, [program], { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: dir } });
  assert.deepEqual(JSON.parse(got.stdout), { first: null, planted: null, args: [] });
});

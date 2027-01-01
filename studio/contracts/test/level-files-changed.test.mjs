// A file of a level that becomes something else between a look at it and its
// opening: what was opened is what is judged, so nobody waits for what took its
// place. Each is asked in a process of its own, which is ended if it does not answer.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
/** As a look at `file` ends, a pipe takes its place, once. */
const SWAP = `
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const [file, dir] = process.argv.slice(1);
let done = false;
const swap = (at) => {
  if (done || String(at) !== file) return;
  done = true;
  fs.rmSync(file);
  execFileSync("mkfifo", [file]);
};
for (const name of ["lstatSync", "statSync"]) {
  const look = fs[name];
  fs[name] = (at, ...rest) => { const seen = look(at, ...rest); swap(at); return seen; };
}
for (const name of ["lstat", "stat"]) {
  const look = fs.promises[name];
  fs.promises[name] = async (at, ...rest) => { const seen = await look(at, ...rest); swap(at); return seen; };
}
syncBuiltinESMExports();
const say = async (work) => { try { await work(); console.log("made"); } catch (error) { console.log(error.code ?? error.message); } };
`;
const src = (name) => new URL(`../src/${name}`, import.meta.url).href;
const READERS = {
  "a manifest of assets, for what was spent": ["assets/manifest.json", `const { legacyNow } = await import(${JSON.stringify(src("older-spend.mjs"))}); await say(() => legacyNow(dir));`],
  "a pipeline.yaml, copied": ["pipeline.yaml", `const { putCopy } = await import(${JSON.stringify(src("guarded-write.mjs"))}); await say(() => putCopy(file, dir + "/notes/pipeline.yaml"));`],
};
for (const [what, [name, asks]] of Object.entries(READERS)) {
  test(`${what}, that becomes a pipe as it is read, is not waited for`, { skip: process.platform === "win32" && "no mkfifo" }, async (t) => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "level-files-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    mkdirSync(path.join(dir, "notes"));
    writeFileSync(path.join(dir, name), "{}");
    const { killed, said } = await new Promise((resolve) => execFile(process.execPath, ["--input-type=module", "-e", SWAP + asks, path.join(dir, name), dir], { timeout: GUARD_MS, killSignal: "SIGKILL" }, (error, stdout, stderr) => resolve({ killed: error?.killed ?? false, said: stdout + (error && !error.killed ? stderr : "") })));
    assert.equal(killed, false, `${name} was waited for`);
    assert.doesNotMatch(said, /^made|Error/, "what took its place is no file");
  });
}

// What a test makes in the temporary folder does not outlive it, however it ends.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { pathToFileURL } from "node:url";

const temporary = mkdtempSync(join(tmpdir(), "own-folder-test-"));
after(() => rmSync(temporary, { recursive: true, force: true }));
const windows = process.platform === "win32" && "signals end a process there without a word";

const MODULE = pathToFileURL(join(import.meta.dirname, "fixtures", "own-folder.mjs")).href;
/** A run that takes its folder, has a command write in it until it is ended (ten seconds at most), and says when both are there; `last` ends at once. */
const RUN = `
  import { existsSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  import { ownFolder } from ${JSON.stringify(MODULE)};
  const { path, start } = ownFolder("a-run");
  if (process.argv[1] !== "last") {
    const busy = 'const { mkdirSync, writeFileSync } = require("node:fs"); setInterval(() => { mkdirSync("deep", { recursive: true }); writeFileSync("deep/" + Date.now(), "x"); }, 1); setTimeout(process.exit, 10_000);';
    const child = start(process.execPath, ["-e", busy], { cwd: path, stdio: "ignore" });
    const look = setInterval(() => { if (existsSync(join(path, "deep"))) { clearInterval(look); process.stdout.write(String(child.pid)); } }, 5);
  }
`;
const env = { ...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary };
const run = (...args) => spawn(process.execPath, ["--input-type=module", "-e", RUN, ...args], { env, stdio: ["ignore", "pipe", "inherit"] });
const ended = (child) => new Promise((done) => child.once("exit", done));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const busy = async (child) => Number(await new Promise((done) => child.stdout.once("data", done)));
const gone = async (pid) => {
  for (const late = Date.now() + 5_000; alive(pid);) {
    assert.ok(Date.now() < late, "the command it started is still running");
    await new Promise((done) => setTimeout(done, 5));
  }
};

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  it(`nothing is left of a run that ${signal} ends, and what it started has ended`, { skip: windows, timeout: 20_000 }, async () => {
    const child = run();
    const [command, exit] = [await busy(child), ended(child)];
    assert.equal(readdirSync(temporary).length, 1);
    child.kill(signal);
    assert.equal(await exit, code);
    assert.deepEqual(readdirSync(temporary), []);
    await gone(command);
  });
}

it("what a run killed outright leaves is removed by the next, and a running one's is not", { skip: windows, timeout: 20_000 }, async () => {
  const [killed, running] = [run(), run()];
  const [orphan] = await Promise.all([busy(killed), busy(running)]);
  const exit = ended(killed);
  killed.kill("SIGKILL");
  await exit;
  process.kill(-orphan, "SIGKILL");
  await gone(orphan);
  assert.equal(readdirSync(temporary).length, 2);
  await ended(run("last"));
  const left = readdirSync(temporary);
  assert.equal(left.length, 1);
  assert.match(left[0], new RegExp(`^a-run-${running.pid}-`));
  const last = ended(running);
  running.kill("SIGTERM");
  await last;
  assert.deepEqual(readdirSync(temporary), []);
});

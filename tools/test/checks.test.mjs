// What runs the checks says the truth: the same checks under npm and under
// Bun, one Bun named in one place, and a package that could not be installed
// is the step that fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { listWorkspaces } from "../workspaces.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf-8");
const root = JSON.parse(read("package.json"));
const workflows = readdirSync(join(ROOT, ".github", "workflows")).map((name) => ({ name, text: read(".github", "workflows", name) }));

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sergio-checks-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ── A package that could not be installed is the step that fails ────────────

test("no workflow calls apt-get itself", () => {
  for (const { name, text } of workflows) assert.doesNotMatch(text, /apt-get/, `${name} installs with .github/apt-install.sh`);
});

for (const [what, refresh, install, status] of [
  ["all is well", 0, 0, 0],
  ["a source nothing needs refuses its list: the packages are installed from the lists there are", 100, 0, 0],
  ["a package cannot be installed", 0, 100, 100],
  ["neither works", 100, 100, 100],
]) {
  test(`apt-install.sh: ${what}`, { skip: process.platform === "win32" ? "apt is Linux's" : false }, (t) => {
    const dir = scratch(t);
    const log = join(dir, "log");
    writeFileSync(join(dir, "sudo"), `#!/bin/sh\necho "$*" >> "${log}"\ncase "$2" in update) exit ${refresh} ;; install) exit ${install} ;; esac\n`);
    chmodSync(join(dir, "sudo"), 0o755);
    // As a workflow's step runs it: `bash -e`, with other commands after it.
    const step = join(dir, "step.sh");
    writeFileSync(step, "sh .github/apt-install.sh one two\necho went on\n");
    const run = spawnSync("bash", ["-e", step], { cwd: ROOT, encoding: "utf-8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` } });
    assert.equal(run.status, status, run.stderr);
    assert.equal(run.stdout.includes("went on"), status === 0, "a step that could not install stops there");
    assert.equal(run.stdout.includes("::warning::"), refresh !== 0);
    assert.deepEqual(readFileSync(log, "utf-8").trim().split("\n"), ["apt-get update", "apt-get install -y one two"]);
  });
}

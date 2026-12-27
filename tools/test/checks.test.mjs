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

// ── The same checks under npm and under Bun ─────────────────────────────────

// Bun runs the `npm run` inside a script as `bun run`, and Bun 1.2.0's knows
// no --workspace: `npm run check --workspace x` ran the root's check again.
test("no script names a workspace in npm's way alone", () => {
  for (const dir of [".", ...listWorkspaces(ROOT)]) {
    for (const [name, script] of Object.entries(JSON.parse(read(dir, "package.json")).scripts ?? {})) {
      assert.doesNotMatch(script, /\bnpm\b[^&|;]*\s(--workspaces?|-ws?)(=|\s|$)/, `${dir}: "${name}" runs in a workspace by its folder (cd <folder> && npm run …)`);
    }
  }
});

const hasBun = spawnSync("bun", ["--version"]).status === 0;
for (const runner of ["npm", "bun"]) {
  test(`${runner} run check:contracts runs the contracts' check once, and the root's never`, { skip: runner === "bun" && !hasBun ? "needs bun" : false }, (t) => {
    const dir = scratch(t);
    const log = join(dir, "log");
    const says = (word) => `node say.cjs ${word}`;
    const say = `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.argv[2] + "\\n");\n`;
    const contracts = join(dir, "studio", "contracts");
    mkdirSync(contracts, { recursive: true });
    for (const folder of [dir, contracts]) writeFileSync(join(folder, "say.cjs"), say);
    writeFileSync(join(contracts, "package.json"), JSON.stringify({ name: "@studio/contracts", scripts: { check: "npm run one && npm test", one: says("contracts-check"), test: says("contracts-test") } }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "scratch", workspaces: ["studio/contracts"], scripts: { check: says("root-check"), test: says("root-test"), "check:contracts": root.scripts["check:contracts"] } }));
    const run = spawnSync(runner, ["run", "check:contracts"], { cwd: dir, encoding: "utf-8", shell: process.platform === "win32" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(readFileSync(log, "utf-8").trim().split("\n"), ["contracts-check", "contracts-test"]);
  });
}

// ── One Bun ─────────────────────────────────────────────────────────────────

// With whatever Bun is newest that day, the checks run one Bun and every
// install another, and two builds of one tag could install differently.
test("every workflow sets up the Bun package.json names, read from it", () => {
  assert.match(root.packageManager, /^bun@\d+\.\d+\.\d+$/, "packageManager names one Bun release");
  let found = 0;
  for (const { name, text } of workflows) {
    const setups = text.match(/uses: oven-sh\/setup-bun@/g)?.length ?? 0;
    const files = [...text.matchAll(/^\s*bun-version-file:\s*(\S+)/gm)].map((match) => match[1]);
    assert.doesNotMatch(text, /^\s*bun-version:/m, `${name} names a Bun of its own`);
    assert.deepEqual(files, Array(setups).fill("package.json"), `each setup-bun in ${name} reads package.json`);
    found += setups;
  }
  assert.ok(found > 0, "a workflow sets up Bun");
});

// These two cannot read package.json: mise's file, and the render engines' pins, sourced by a shell.
test("mise.toml and the render engines' pins name package.json's Bun", () => {
  const named = root.packageManager.slice("bun@".length);
  assert.equal(/^bun = "(.+)"$/m.exec(read("mise.toml"))?.[1], named);
  assert.equal(/^BUN_VERSION=(.+)$/m.exec(read("packages", "render-worker", "engine.env"))?.[1], named);
});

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

// What runs the checks says the truth: the same checks under npm and under
// Bun, and a package that could not be installed is the step that fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createHash } from "node:crypto";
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

// ── A package that could not be installed is the step that fails ────────────

test("no workflow calls apt-get itself, and one that starts on some paths starts on the script's", () => {
  for (const { name, text } of workflows) {
    assert.doesNotMatch(text, /apt-get/, `${name} installs with .github/apt-install.sh`);
    if (/apt-install\.sh \w/.test(text) && /^\s+paths:$/m.test(text)) assert.match(text, /^\s+- \.github\/apt-install\.sh$/m, name);
  }
});

test("apt-install.sh without a package says how it is used, and asks for nothing", { skip: process.platform === "win32" ? "apt is Linux's" : false }, (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "sudo"), "#!/bin/sh\necho sudo ran\n");
  chmodSync(join(dir, "sudo"), 0o755);
  const run = spawnSync("sh", [".github/apt-install.sh"], { cwd: ROOT, encoding: "utf-8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` } });
  assert.deepEqual([run.status, run.stdout], [2, ""]);
  assert.match(run.stderr, /^usage: /);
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

// ── A release's packages: all that the matrix builds, or none ───────────────

const packaging = read(".github", "workflows", "engine-package.yml");
/** How many systems the matrix of engine-package.yml builds: its entries, a comment is none. */
const systems = packaging.slice(packaging.indexOf("include:"), packaging.indexOf("defaults:")).match(/^\s+- \{ name: /gm)?.length ?? 0;
const publish = packaging.slice(packaging.indexOf("\n  publish:"));
/** The shell of the step that counts the set, as the workflow has it. */
const counting = /name: Check that the set is whole\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(publish)?.[1].replace(/^ {10}/gm, "");

test("the packages a release waits for are counted by the matrix that builds them, not written a second time", () => {
  assert.ok(systems > 0, "the matrix's entries are read");
  const outputs = /\n {4}outputs:\n((?: {6}.*\n)+)/.exec(packaging.slice(packaging.indexOf("\n  engine:"), packaging.indexOf("\n  contracts:")))?.[1] ?? "";
  assert.match(outputs, /^ {6}systems: \$\{\{ strategy\.job-total \}\}$/m);
  assert.match(publish, /^ {10}SYSTEMS: \$\{\{ needs\.engine\.outputs\.systems \}\}$/m);
});

for (const [what, count, said, status, spoil] of [
  ["one for each system the matrix builds is a whole set", systems, String(systems), 0],
  ["a system missing", systems - 1, String(systems), 1],
  ["one too many", systems + 1, String(systems), 1],
  ["a count that did not arrive attaches nothing", systems, "", 1],
  ["no system at all is no set", 0, "0", 1],
  ["a package that is not what its .sha256 says", systems, String(systems), 1, "cut short"],
]) {
  test(`publish: ${what}`, { skip: process.platform === "win32" ? "the job runs on Linux" : false }, (t) => {
    const dir = scratch(t);
    mkdirSync(join(dir, "assets"));
    const names = [...Array.from({ length: count }, (_, i) => `sergio-engine-1.2.3-os${i}-x64.tar.gz`), "studio-contracts-0.1.0.tgz"];
    for (const name of names) {
      writeFileSync(join(dir, "assets", name), name);
      writeFileSync(join(dir, "assets", `${name}.sha256`), `${createHash("sha256").update(name).digest("hex")}  ${name}\n`);
    }
    if (spoil) writeFileSync(join(dir, "assets", names[0]), spoil);
    const run = spawnSync("bash", ["-e", "-c", counting], { cwd: dir, encoding: "utf-8", env: { ...process.env, TAG: "v1.2.3", SYSTEMS: said } });
    assert.equal(run.status, status, run.stdout + run.stderr);
    if (spoil) assert.match(run.stdout, new RegExp(`^${names[0]}: FAILED$`, "m"));
    else if (status) assert.match(run.stdout, /^::error::.*Nothing is attached\.$/m);
  });
}

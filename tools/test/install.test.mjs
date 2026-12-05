// install.sh: one line puts Sergio on a machine — a checkout at the newest
// release, its runtimes and dependencies, a check of the machine, and a
// studio folder. Run here against a local repository with two releases and
// stand-in uname, mise and bun that record what they were asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const INSTALLER = fileURLToPath(new URL("../../install.sh", import.meta.url));

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
}

function script(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sergio-install-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "calls.log");
  const remote = join(dir, "remote");
  execFileSync("git", ["init", "-q", "-b", "main", remote]);
  mkdirSync(join(remote, "bin"));
  writeFileSync(join(remote, "mise.toml"), "[tools]\n");
  script(join(remote, "bin", "sergio"), `echo "sergio $*" >> "${log}"`);
  for (const version of ["0.1.0", "0.2.0"]) {
    writeFileSync(join(remote, "package.json"), JSON.stringify({ name: "sergio", version }));
    git(remote, "add", "-A");
    git(remote, "commit", "-q", "-m", `chore(release): v${version}`);
    git(remote, "tag", `v${version}`);
  }
  writeFileSync(join(remote, "unreleased.txt"), "work after the release\n");
  git(remote, "add", "-A");
  git(remote, "commit", "-q", "-m", "feat: not released yet");

  const stubs = join(dir, "stubs");
  mkdirSync(stubs);
  script(join(stubs, "uname"), `case "$1" in -m) echo arm64 ;; -r) echo "\${STUB_UNAME_R:-25.0.0}" ;; *) echo "\${STUB_UNAME:-Darwin}" ;; esac`);
  script(join(stubs, "mise"), `echo "mise $*" >> "${log}"\nif [ "$1" = "exec" ]; then shift; [ "$1" = "--" ] && shift; exec "$@"; fi\nexit 0`);
  script(join(stubs, "bun"), `echo "bun $*" >> "${log}"\nif [ "$1 $2" = "run doctor" ]; then exit \${STUB_DOCTOR_STATUS:-0}; fi`);
  return { dir, log, remote, stubs };
}

function install(f, args, env = {}, path = `${f.stubs}:/usr/bin:/bin`) {
  return spawnSync(process.env.INSTALL_SHELL ?? "sh", [INSTALLER, ...args], {
    env: { HOME: f.dir, PATH: path, SERGIO_REPO: f.remote, ...env },
    encoding: "utf8",
  });
}

const calls = (f) => (existsSync(f.log) ? readFileSync(f.log, "utf8").trim().split("\n") : []);

test("installs the newest release, its runtimes and dependencies, checks the machine, and makes a studio", (t) => {
  const f = fixture(t);
  const checkout = join(f.dir, "sergio");
  const studio = join(f.dir, "studio");
  const run = install(f, [`--dir=${checkout}`, `--studio=${studio}`]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(checkout, "describe", "--tags", "--exact-match", "HEAD"), "v0.2.0");
  assert.ok(!existsSync(join(checkout, "unreleased.txt")), "work after the release is not installed");
  const seen = calls(f);
  const order = ["mise trust", "mise install", "bun install --frozen-lockfile", "bun run doctor", `sergio init ${studio}`];
  let at = -1;
  for (const step of order) {
    const next = seen.findIndex((line, i) => i > at && line.includes(step));
    assert.ok(next > at, `${step} after the step before it, in ${JSON.stringify(seen)}`);
    at = next;
  }
  assert.match(run.stdout, new RegExp(`cd '${studio}'`));
  assert.match(run.stdout, /sergio update/);
});

test("passes --library to the studio, installs another release with --ref, and can leave the studio out", (t) => {
  const f = fixture(t);
  const checkout = join(f.dir, "sergio");
  const run = install(f, [`--dir=${checkout}`, `--studio=${join(f.dir, "studio")}`, `--library=${join(f.dir, "films")}`, "--ref=v0.1.0"]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(checkout, "describe", "--tags", "--exact-match", "HEAD"), "v0.1.0");
  assert.ok(calls(f).some((line) => line.includes(`--library=${join(f.dir, "films")}`)));

  const g = fixture(t);
  const bare = install(g, [`--dir=${join(g.dir, "sergio")}`, "--no-studio"]);
  assert.equal(bare.status, 0, bare.stderr);
  assert.ok(!calls(g).some((line) => line.startsWith("sergio init")));
});

test("goes on when the machine check finds something missing, and says so", (t) => {
  const f = fixture(t);
  const run = install(f, [`--dir=${join(f.dir, "sergio")}`, "--no-studio"], { STUB_DOCTOR_STATUS: "1" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout + run.stderr, /bun run doctor/);
});

test("runs on Windows in Git Bash, says WSL2 is slower and Linux experimental, and refuses other systems", (t) => {
  const f = fixture(t);
  const windows = install(f, [`--dir=${join(f.dir, "sergio")}`, "--no-studio"], { STUB_UNAME: "MINGW64_NT-10.0-26100" });
  assert.equal(windows.status, 0, windows.stderr);
  assert.doesNotMatch(windows.stderr, /not supported|experimental/i);

  const w = fixture(t);
  const wsl = install(w, [`--dir=${join(w.dir, "sergio")}`, "--no-studio"], { STUB_UNAME: "Linux", STUB_UNAME_R: "6.6.87.2-microsoft-standard-WSL2" });
  assert.equal(wsl.status, 0, wsl.stderr);
  assert.match(wsl.stderr, /WSL2 works/);
  assert.doesNotMatch(wsl.stderr, /experimental/i);

  const l = fixture(t);
  const linux = install(l, [`--dir=${join(l.dir, "sergio")}`, "--no-studio"], { STUB_UNAME: "Linux", STUB_UNAME_R: "6.8.0-generic" });
  assert.equal(linux.status, 0, linux.stderr);
  assert.match(linux.stdout + linux.stderr, /experimental/i);

  const g = fixture(t);
  const other = install(g, [`--dir=${join(g.dir, "sergio")}`], { STUB_UNAME: "SunOS" });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /not supported/);
  assert.ok(!existsSync(join(g.dir, "sergio")));
});

test("asks for mise, or Node 22 and Bun, before it touches anything", (t) => {
  const f = fixture(t);
  const bare = join(f.dir, "bare");
  mkdirSync(bare);
  script(join(bare, "uname"), "echo Darwin");
  script(join(bare, "node"), "echo v20.11.0");
  const run = install(f, [`--dir=${join(f.dir, "sergio")}`], {}, `${bare}:/usr/bin:/bin`);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /mise/);
  assert.ok(!existsSync(join(f.dir, "sergio")));
});

test("leaves alone a folder that is something else", (t) => {
  const f = fixture(t);
  const taken = join(f.dir, "sergio");
  mkdirSync(taken);
  writeFileSync(join(taken, "notes.txt"), "mine\n");
  const run = install(f, [`--dir=${taken}`]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not a Sergio checkout/);
  assert.equal(readFileSync(join(taken, "notes.txt"), "utf8"), "mine\n");
});

test("updates a checkout it installed before, through sergio update", (t) => {
  const f = fixture(t);
  const checkout = join(f.dir, "sergio");
  assert.equal(install(f, [`--dir=${checkout}`, "--no-studio", "--ref=v0.1.0"]).status, 0);
  const again = install(f, [`--dir=${checkout}`, "--no-studio"]);
  assert.equal(again.status, 0, again.stderr);
  assert.ok(calls(f).some((line) => line === "sergio update"));
});

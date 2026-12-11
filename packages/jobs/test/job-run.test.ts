// A batch of a declared job, run for real through a local POSIX shell that
// stands in for ssh (the scripts, tar, the lanes and the pull are the ones a
// machine runs; HOME is a temporary folder, so ~/.sergio-jobs is too).
// GNU or BSD (macOS) tar and stat both do; skipped only where no bash 4 or
// later (globstar) with a tar is found.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MachineError, type Exec } from "@av/machines";
import { defaultJobShell, globToEre, globToRegExp, localShellExec, parseJob, prepareBatch, runJobOn, selectFiles, type JobTarget } from "../src/index.js";

const shell = defaultJobShell();
const usable = spawnSync(shell, ["-c", "tar --version && seq 1 2 && shopt -s globstar"], { encoding: "utf-8" }).status === 0;
const skip = usable ? false : `no bash 4 or later with tar (${shell})`;

const tmp = () => mkdtempSync(path.join(tmpdir(), "machines-jobrun-"));

function machine(): { home: string; exec: Exec; calls: string[] } {
  const home = tmp();
  const inner = localShellExec(shell, { ...process.env, HOME: home });
  const calls: string[] = [];
  const exec: Exec = (destination, command, input) => {
    calls.push(command);
    return inner(destination, command, input);
  };
  return { home, exec, calls };
}

function unitDir(files: Record<string, string>): string {
  const dir = tmp();
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), body);
  }
  return dir;
}

const runsLeft = (home: string) => {
  const dir = path.join(home, ".sergio-jobs", "runs");
  return existsSync(dir) ? readdirSync(dir) : [];
};

test("a batch on one machine: units side by side, results back as each unit ends, nothing overwritten, the run's folder removed", { skip }, async () => {
  const kit = unitDir({ "tools/shout.sh": "tr a-z A-Z < \"$1\"\n" });
  const job = parseJob({
    name: "shout", role: "heavy-cpu",
    params: { text: { required: true } },
    install: { kit: ["tools/*.sh"], run: ["echo made > made.txt"], check: "test -f {{env}}/made.txt", env: { GREETING: "hi {{id}}" } },
    inputs: ["{{text}}", "extra/**"],
    command: "sleep 1\nbash {{kit}}/tools/shout.sh {{text}} > {{out}}/{{id}}.txt\necho \"$SJ_LANE $OMP_NUM_THREADS $GREETING\" > {{out}}/lane.txt",
    outputs: ["*.txt"],
    parallelism: { processes: 2 },
  });
  const outputDir = tmp();
  writeFileSync(path.join(outputDir, "u1.txt"), "already here");
  const dirs = ["one", "two", "three", "four"].map((t) => unitDir({ "in.txt": t, "extra/x.bin": "x" }));
  const batch = prepareBatch(job, kit, dirs.map((dir, i) => ({ id: `u${i + 1}`, dir, outputDir, params: { text: "in.txt" } })));
  assert.equal(batch.kit.length, 1);
  assert.deepEqual(batch.units[0]!.files.map((f) => f.rel), ["extra/x.bin", "in.txt"]);
  const m = machine();
  const target: JobTarget = { name: "box", kind: "fixed", exec: m.exec, destination: "box", system: false };
  const order: string[] = [];
  let ready = false;
  const result = await runJobOn(target, batch, {
    runId: "r1", staging: tmp(), pollSeconds: 0.2, onReady: () => (ready = true), onUnit: (u) => order.push(u.id),
  });
  assert.ok(ready);
  assert.equal(result.lanes.processes, 2);
  assert.deepEqual(result.units.map((u) => [u.id, u.ok, u.code]), [["u1", true, 0], ["u2", true, 0], ["u3", true, 0], ["u4", true, 0]]);
  assert.equal(order.length, 4);
  // the file that was there stays; the result comes in next to it
  assert.equal(readFileSync(path.join(outputDir, "u1.txt"), "utf-8"), "already here");
  assert.equal(readFileSync(path.join(outputDir, "u1-2.txt"), "utf-8").trim(), "ONE");
  assert.equal(readFileSync(path.join(outputDir, "u4.txt"), "utf-8").trim(), "FOUR");
  // two lanes really ran, each with its share of the cores and the job's own variables
  const lanes = result.units.map((u) => readFileSync(u.outputs.find((o) => /lane/.test(o))!, "utf-8").trim().split(" "));
  assert.deepEqual(new Set(lanes.map((l) => l[0])), new Set(["0", "1"]));
  assert.ok(lanes.every((l) => l[1] === String(result.lanes.threads)));
  assert.deepEqual(lanes.map((l) => l.slice(2).join(" ")).sort(), ["hi u1", "hi u2", "hi u3", "hi u4"]);
  // the environment stays for the next run; the run's folder does not
  assert.deepEqual(runsLeft(m.home), []);
  assert.equal(readdirSync(path.join(m.home, ".sergio-jobs", "env")).length, 1);
  // a second run reuses the environment
  const again = await runJobOn(target, prepareBatch(job, kit, [{ id: "u5", dir: dirs[0]!, outputDir, params: { text: "in.txt" } }]), { runId: "r2", staging: tmp(), pollSeconds: 0.2 });
  assert.equal(again.units[0]!.ok, true);
});

test("results stream back while a unit still runs (a list the tool keeps), intermediates staged for the final step", { skip }, async () => {
  const job = parseJob({
    name: "parts", role: "heavy-cpu", install: {}, inputs: [],
    command: [
      "mkdir -p {{out}}/parts",
      "echo a > {{out}}/parts/p1.bin; echo p1.bin >> {{out}}/parts/done.txt",
      "while [ ! -e {{run}}/go ]; do sleep 0.1; done",
      "echo b > {{out}}/parts/p2.bin; echo p2.bin >> {{out}}/parts/done.txt",
      "echo mix > {{out}}/mix.m4a",
    ].join("\n"),
    outputs: [{ glob: "parts/*.bin", keep: false, stream: "listed", list: "parts/done.txt", remove: true }, { glob: "mix.m4a", keep: false }],
  });
  const m = machine();
  const staging = tmp();
  const lines: string[] = [];
  const batch = prepareBatch(job, tmp(), [{ id: "ep", dir: tmp(), outputDir: tmp() }]);
  const result = await runJobOn({ name: "box", kind: "here", exec: m.exec, destination: "local", system: false }, batch, {
    runId: "r1", staging, pollSeconds: 0.1,
    onLog: (l) => {
      lines.push(l);
      // the first part is here before the unit may go on: then let it finish
      if (l.includes("ep started") || l.includes("start ep")) {
        const wait = setInterval(() => {
          if (existsSync(path.join(staging, "ep", "parts", "p1.bin"))) {
            clearInterval(wait);
            void m.exec("local", `touch "$HOME"/.sergio-jobs/runs/r1/go`);
          }
        }, 50);
      }
    },
  });
  assert.equal(result.units[0]!.ok, true, result.units[0]!.log);
  assert.deepEqual(result.units[0]!.staged.map((s) => path.relative(staging, s).split(path.sep).join("/")).sort(), ["ep/mix.m4a", "ep/parts/p1.bin", "ep/parts/p2.bin"]);
  assert.deepEqual(result.units[0]!.outputs, []);
});

test("a listed file comes back only when its output glob matches it as the studio does: * stops at /, braces are alternatives", { skip }, async () => {
  // parts/sub/x.bin is listed but parts/{y,w}*.bin does not declare it; parts/y.bin is, through the braces, and is removed there once sent
  const job = parseJob({
    name: "parts", role: "heavy-cpu", install: {}, inputs: [],
    command: "mkdir -p {{out}}/parts/sub\necho x > {{out}}/parts/sub/x.bin; echo y > {{out}}/parts/y.bin\nprintf 'sub/x.bin\\ny.bin\\n' > {{out}}/parts/done.txt\n" +
      "for i in $(seq 1 100); do [ -e {{out}}/parts/y.bin ] || break; sleep 0.1; done\n[ -e {{out}}/parts/y.bin ] && echo kept > {{out}}/parts/left.txt || echo removed > {{out}}/parts/left.txt",
    outputs: [{ glob: "parts/{y,w}*.bin", stream: "listed", list: "parts/done.txt", remove: true }, "parts/left.txt"],
  });
  const m = machine();
  const staging = tmp();
  const outputDir = tmp();
  const result = await runJobOn({ name: "box", kind: "here", exec: m.exec, destination: "local", system: false },
    prepareBatch(job, tmp(), [{ id: "ep", dir: tmp(), outputDir }]), { runId: "r1", staging, pollSeconds: 0.1 });
  assert.equal(result.units[0]!.ok, true, result.units[0]!.log);
  assert.deepEqual(result.units[0]!.outputs.sort(), [path.join(outputDir, "parts", "left.txt"), path.join(outputDir, "parts", "y.bin")].sort());
  assert.equal(readFileSync(path.join(outputDir, "parts", "left.txt"), "utf-8").trim(), "removed", "the listed result was not streamed and removed while its unit ran");
  assert.ok(!existsSync(path.join(outputDir, "parts", "sub")), "an undeclared file landed in the library");
  assert.deepEqual(result.units[0]!.staged, []);
});

test("the machine's shell matches a glob (globToEre) exactly as the studio does (globToRegExp)", { skip }, () => {
  const globs = ["parts/*.bin", "parts/{a,b}*.mp4", "**/*.png", "out/**/x?.txt", "f[0-9].wav", "a.b+c(d).txt"];
  const paths = ["parts/y.bin", "parts/sub/x.bin", "parts/a1.mp4", "parts/c1.mp4", "parts/sub/a1.mp4", "x.png", "d/e/x.png", "out/x1.txt", "out/s/t/x2.txt",
    "out/x12.txt", "f3.wav", "fa.wav", "a.b+c(d).txt", "aXb+c(d).txt"];
  const script = globs.flatMap((g) => paths.map((p) => `re=${JSON.stringify(globToEre(g))}; p=${JSON.stringify(p)}; [[ $p =~ $re ]] && echo 1 || echo 0`)).join("\n");
  const out = spawnSync(defaultJobShell(), ["-c", script], { encoding: "utf-8" }).stdout.trim().split(/\r?\n/);
  const expected = globs.flatMap((g) => paths.map((p) => (globToRegExp(g).test(p) ? "1" : "0")));
  assert.deepEqual(out, expected);
});

test("a result whose size has settled comes back while its unit still runs (GNU or BSD stat)", { skip }, async () => {
  const job = parseJob({
    name: "settle", role: "heavy-cpu", install: {}, inputs: [],
    command: [
      "echo a > {{out}}/a.bin",
      "for i in $(seq 1 150); do [ -e {{run}}/go ] && break; sleep 0.1; done",
      "if [ -e {{run}}/go ]; then echo yes > {{out}}/seen.txt; else echo no > {{out}}/seen.txt; fi",
    ].join("\n"),
    outputs: [{ glob: "a.bin", keep: false, stream: "stable", settleSeconds: 1 }, "seen.txt"],
  });
  const m = machine();
  const staging = tmp();
  const outputDir = tmp();
  const wait = setInterval(() => {
    if (existsSync(path.join(staging, "ep", "a.bin"))) {
      clearInterval(wait);
      void m.exec("local", `touch "$HOME"/.sergio-jobs/runs/r1/go`);
    }
  }, 50);
  try {
    const result = await runJobOn({ name: "box", kind: "here", exec: m.exec, destination: "local", system: false },
      prepareBatch(job, tmp(), [{ id: "ep", dir: tmp(), outputDir }]), { runId: "r1", staging, pollSeconds: 0.1 });
    assert.equal(result.units[0]!.ok, true, result.units[0]!.log);
  } finally {
    clearInterval(wait);
  }
  assert.equal(readFileSync(path.join(outputDir, "seen.txt"), "utf-8").trim(), "yes", "a.bin came back only after its unit ended");
});

test("a unit that fails is a result; a failed install is an error, and the run's folder goes either way", { skip }, async () => {
  const m = machine();
  const target: JobTarget = { name: "box", kind: "fixed", exec: m.exec, destination: "box", system: false };
  const job = parseJob({ name: "mixed", role: "heavy-cpu", params: { fail: { default: "no" } }, install: {}, inputs: [], command: "[ {{fail}} = no ] || { echo broken >&2; exit 3; }\necho ok > {{out}}/ok.txt", outputs: ["ok.txt"], parallelism: { processes: 2 } });
  const result = await runJobOn(target, prepareBatch(job, tmp(), [
    { id: "good", dir: tmp(), outputDir: tmp() }, { id: "bad", dir: tmp(), outputDir: tmp(), params: { fail: "yes" } },
  ]), { runId: "r1", staging: tmp(), pollSeconds: 0.2 });
  assert.deepEqual(result.units.map((u) => [u.id, u.ok, u.code]), [["good", true, 0], ["bad", false, 3]]);
  assert.match(result.units[1]!.log, /broken/);
  assert.deepEqual(runsLeft(m.home), []);

  const broken = parseJob({ name: "broken", role: "heavy-cpu", install: { check: "false" }, inputs: [], command: "true", outputs: ["*"] });
  await assert.rejects(runJobOn(target, prepareBatch(broken, tmp(), [{ id: "u", dir: tmp(), outputDir: tmp() }]), { runId: "r2", staging: tmp(), pollSeconds: 0.2 }), /the install failed.*check failed/s);
  assert.deepEqual(runsLeft(m.home), []);
  // a system package missing on a fixed workstation is said, never installed
  const apt = parseJob({ name: "apt", role: "heavy-cpu", install: { apt: ["surely-not-a-package-sergio"] }, inputs: [], command: "true", outputs: ["*"] });
  const hasDpkg = spawnSync(shell, ["-c", "command -v dpkg"]).status === 0;
  if (hasDpkg) await assert.rejects(runJobOn(target, prepareBatch(apt, tmp(), [{ id: "u", dir: tmp(), outputDir: tmp() }]), { runId: "r3", staging: tmp() }), /system packages missing here: surely-not-a-package-sergio/);
  assert.ok(!m.calls.some((c) => c.includes("apt-get")));
});

test("a kit file or a unit's input that is not there stops the batch before any machine is touched", () => {
  const job = parseJob({ name: "k", role: "heavy-cpu", params: { f: { required: true } }, install: { kit: ["tools/gen.py"] }, inputs: ["{{f}}"], command: "true", outputs: ["*"] });
  assert.throws(() => prepareBatch(job, tmp(), [{ id: "u", dir: tmp(), outputDir: tmp(), params: { f: "a.json" } }]), /kit file\(s\) tools\/gen.py are not in/);
  const kit = unitDir({ "tools/gen.py": "" });
  assert.throws(() => prepareBatch(job, kit, [{ id: "u", dir: tmp(), outputDir: tmp(), params: { f: "a.json" } }]), /unit u: a.json is not in/);
  assert.throws(() => prepareBatch(job, kit, []), /at least one unit/);
  const dir = unitDir({ "a.json": "{}" });
  assert.throws(() => prepareBatch(job, kit, [{ id: "u", dir, outputDir: tmp(), params: { f: "a.json" } }, { id: "u", dir, outputDir: tmp(), params: { f: "a.json" } }]), /two units of the batch are called u/);
});

test("a param with $( ), quotes and spaces is only text, here as on any machine", { skip }, async () => {
  const job = parseJob({
    name: "title", role: "heavy-cpu", params: { title: { required: true } }, install: {}, inputs: [],
    command: "echo {{title}} > {{out}}/t.txt\nls -a > {{out}}/ls.txt",
    outputs: ["*.txt"],
  });
  const title = `$(touch pwned) \`touch pwned2\` "q" 'x' ; touch pwned3`;
  const outputDir = tmp();
  const m = machine();
  const result = await runJobOn({ name: "box", kind: "here", exec: m.exec, destination: "local", system: false },
    prepareBatch(job, tmp(), [{ id: "u", dir: tmp(), outputDir, params: { title } }]), { runId: "r1", staging: tmp(), pollSeconds: 0.1 });
  assert.equal(result.units[0]!.ok, true, result.units[0]!.log);
  assert.equal(readFileSync(path.join(outputDir, "t.txt"), "utf-8").trim(), title);
  assert.doesNotMatch(readFileSync(path.join(outputDir, "ls.txt"), "utf-8"), /pwned/);
});

test("hostile values never run: a number is digits before anything starts, and text stays text even where a command counts with it", { skip }, async () => {
  const marks = tmp();
  const mark = (n: string) => path.join(marks, n);
  // the review's command, its param an integer: a value that is not digits never reaches a machine
  const counted = parseJob({
    name: "count", role: "heavy-cpu", params: { n: { type: "integer", min: 0 } }, install: {}, inputs: [],
    command: "for i in $(seq 1 $(( {{n}} + 0 ))); do :; done; [[ {{n}} -gt 0 ]]\necho {{n}} > {{out}}/n.txt", outputs: ["*.txt"],
  });
  for (const n of [`a[$(touch ${mark("a")})]`, "a[`id`]", "1;id", "1\nid"]) {
    assert.throws(() => prepareBatch(counted, tmp(), [{ id: "u", dir: tmp(), outputDir: tmp(), params: { n } }]), /param n: a whole number/);
  }
  const m = machine();
  const target: JobTarget = { name: "box", kind: "here", exec: m.exec, destination: "local", system: false };
  const out = tmp();
  const ok = await runJobOn(target, prepareBatch(counted, tmp(), [{ id: "u", dir: tmp(), outputDir: out, params: { n: 3 } }]), { runId: "r0", staging: tmp(), pollSeconds: 0.1 });
  assert.equal(ok.units[0]!.ok, true, ok.units[0]!.log);
  assert.equal(readFileSync(path.join(out, "n.txt"), "utf-8").trim(), "3");

  // text copied into a variable the command then counts with: bash cannot run any of it
  const job = parseJob({
    name: "indirect", role: "heavy-cpu", params: { t: { required: true } }, install: {}, inputs: [],
    command: "echo {{t}} > {{out}}/t.txt\nv={{t}}\necho $(( v + 0 )) > {{out}}/n.txt", outputs: ["*.txt"], parallelism: { processes: 2 },
  });
  assert.throws(() => prepareBatch(job, tmp(), [{ id: "u", dir: tmp(), outputDir: tmp(), params: { t: `a[$(touch ${mark("b")})]` } }]), /reads as an array element/);
  const values = [`$(touch ${mark("c")})`, `\`touch ${mark("d")}\``, `1; touch ${mark("e")}`, `1\ntouch ${mark("f")}`, `x=$(touch ${mark("g")})`, `a [$(touch ${mark("h")})]`];
  const units = values.map((t, i) => ({ id: `u${i}`, dir: tmp(), outputDir: tmp(), params: { t } }));
  const result = await runJobOn(target, prepareBatch(job, tmp(), units), { runId: "r1", staging: tmp(), pollSeconds: 0.1 });
  assert.equal(result.units.length, values.length);
  units.forEach((u, i) => assert.equal(readFileSync(path.join(u.outputDir, "t.txt"), "utf-8").replace(/\n$/, ""), values[i]));
  assert.deepEqual(readdirSync(marks), [], "a value ran as a command");
});

test("the kit's folder stays inside its kit (or an explicit boundary), the units' inside their root", () => {
  const lib = unitDir({ "chan/kits/k/tools/gen.py": "", "chan/kits/k/jobs/x.job.yaml": "", "chan/secret.txt": "s" });
  const jobs = path.join(lib, "chan", "kits", "k", "jobs");
  const declared = (kitRoot: string, kit = ["tools/gen.py"]) => parseJob({ name: "k", role: "heavy-cpu", kitRoot, install: { kit }, inputs: [], command: "true", outputs: ["*"] });
  const unit = (dir: string, outputDir = dir) => [{ id: "u", dir, outputDir }];
  const ep = path.join(lib, "chan", "ep");
  mkdirSync(ep, { recursive: true });
  // a jobs/ folder may reach the kit holding it, not further
  assert.equal(prepareBatch(declared(".."), jobs, unit(ep)).kit.length, 1);
  assert.throws(() => prepareBatch(declared("../..", ["secret.txt"]), jobs, unit(ep)), /kitRoot "\.\.\/\.\." .* leaves /);
  // an explicit boundary widens or narrows it
  assert.equal(prepareBatch(declared("../../..", ["secret.txt"]), jobs, unit(ep), { kitBoundary: path.join(lib, "chan") }).kit.length, 1);
  assert.throws(() => prepareBatch(declared(".."), jobs, unit(ep), { kitBoundary: jobs }), /leaves/);
  // a declaration outside a jobs/ folder reaches only its own folder
  assert.throws(() => prepareBatch(declared(".."), path.join(lib, "chan", "kits", "k", "tools"), unit(ep)), /leaves/);
  // an absolute kitRoot never gets this far (parseJob), nor through a declaration made by hand
  assert.throws(() => prepareBatch({ ...declared("."), kitRoot: lib }, jobs, unit(ep)), /not a relative folder/);
  // units: dir and outputDir inside the root
  assert.equal(prepareBatch(declared(".."), jobs, unit(ep), { unitsRoot: lib }).units.length, 1);
  assert.throws(() => prepareBatch(declared(".."), jobs, unit(tmp()), { unitsRoot: lib }), /unit u: its dir .* is outside/);
  assert.throws(() => prepareBatch(declared(".."), jobs, unit(ep, path.join(lib, "..", "elsewhere")), { unitsRoot: lib }), /unit u: its outputDir .* is outside/);
});

test("a link in the kit or a unit to a file outside it is refused; one inside is sent", (t) => {
  const kit = unitDir({ "tools/gen.py": "gen", "tools/real.py": "real" });
  const outside = unitDir({ "id_ed25519": "secret" });
  try {
    symlinkSync(path.join(outside, "id_ed25519"), path.join(kit, "tools", "key.py"), "file");
    symlinkSync(path.join(kit, "tools", "real.py"), path.join(kit, "tools", "alias.py"), "file");
  } catch (e) {
    t.skip(`no symlinks here (${(e as NodeJS.ErrnoException).code}): Windows without the privilege`);
    return;
  }
  assert.throws(() => selectFiles(kit, ["tools/*.py"]), (e: unknown) => e instanceof MachineError && e.code === "outside-folder" && /tools\/key\.py links to .*id_ed25519/.test(e.message));
  // not selected: not refused
  assert.deepEqual(selectFiles(kit, ["tools/*.py", "!tools/key.py"]).map((f) => f.rel), ["tools/alias.py", "tools/gen.py", "tools/real.py"]);
  const job = parseJob({ name: "k", role: "heavy-cpu", install: { kit: ["tools/*.py"] }, inputs: [], command: "true", outputs: ["*"] });
  assert.throws(() => prepareBatch(job, kit, [{ id: "u", dir: tmp(), outputDir: tmp() }]), /links to/);
  // a unit's input linking out of its root is refused the same way
  const dir = unitDir({ "in.txt": "x" });
  symlinkSync(path.join(outside, "id_ed25519"), path.join(dir, "key.txt"), "file");
  const unitJob = parseJob({ name: "u", role: "heavy-cpu", install: {}, inputs: ["*.txt"], command: "true", outputs: ["*"] });
  assert.throws(() => prepareBatch(unitJob, tmp(), [{ id: "u", dir, outputDir: tmp() }]), /key\.txt links to/);
});

test("a linked folder on the way out of the kit is refused too; a root that is itself a link still holds its files", () => {
  const outside = unitDir({ "keys/id_ed25519": "secret" });
  const kit = unitDir({ "tools/gen.py": "gen" });
  // a junction on Windows (no privilege needed), a folder link elsewhere
  symlinkSync(path.join(outside, "keys"), path.join(kit, "linked"), "junction");
  assert.throws(() => selectFiles(kit, ["linked/*"]), /linked\/id_ed25519 links to .*id_ed25519.*outside/);
  // a linked folder met while walking is not entered; the kit's own files go
  assert.deepEqual(selectFiles(kit, ["**/*"]).map((f) => f.rel), ["tools/gen.py"]);
  // a library reached through a link: its files are inside it
  const real = unitDir({ "chan/ep/in.txt": "x" });
  const parent = tmp();
  const lib = path.join(parent, "library");
  symlinkSync(real, lib, "junction");
  assert.deepEqual(selectFiles(path.join(lib, "chan", "ep"), ["*.txt"], lib).map((f) => f.rel), ["in.txt"]);
  const job = parseJob({ name: "u", role: "heavy-cpu", install: {}, inputs: ["*.txt"], command: "true", outputs: ["*"] });
  assert.equal(prepareBatch(job, tmp(), [{ id: "u", dir: path.join(lib, "chan", "ep"), outputDir: path.join(lib, "chan", "ep", "output") }], { unitsRoot: lib }).units[0]!.files.length, 1);
});

test("a cancelled run stops what its units started there, not only the local shell, before its folder goes", { skip }, async () => {
  const job = parseJob({ name: "tick", role: "heavy-cpu", install: {}, inputs: [], command: 'i=0; while [ "$i" -lt 600 ]; do echo x >> "$HOME/ticks"; sleep 0.1; i=$((i + 1)); done', outputs: ["*.txt"] });
  const m = machine();
  const ticks = path.join(m.home, "ticks");
  const controller = new AbortController();
  const wait = setInterval(() => {
    if (existsSync(ticks)) {
      clearInterval(wait);
      controller.abort(new Error("cancelled"));
    }
  }, 50);
  try {
    await assert.rejects(runJobOn({ name: "box", kind: "here", exec: m.exec, destination: "local", system: false },
      prepareBatch(job, tmp(), [{ id: "ep", dir: tmp(), outputDir: tmp() }]), { runId: "r1", staging: tmp(), pollSeconds: 0.1, signal: controller.signal }));
  } finally {
    clearInterval(wait);
  }
  // a minute at most even when the cancel misses it: a unit left running would hold the test runner open
  const size = statSync(ticks).size;
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(statSync(ticks).size, size, "the unit kept running after the run was cancelled");
  assert.deepEqual(runsLeft(m.home), []);
});

test("two runs of a new job on one machine make its environment once: the second waits for the first's install and reuses it", { skip }, async () => {
  const job = parseJob({ name: "once", role: "heavy-cpu", install: { run: ["echo made >> made.txt; sleep 1"] }, inputs: [], command: "true", outputs: ["*.txt"] });
  const m = machine();
  const target: JobTarget = { name: "box", kind: "here", exec: m.exec, destination: "local", system: false };
  const run = (runId: string) => runJobOn(target, prepareBatch(job, tmp(), [{ id: "ep", dir: tmp(), outputDir: tmp() }]), { runId, staging: tmp(), pollSeconds: 0.1 });
  const [a, b] = await Promise.all([run("r1"), run("r2")]);
  assert.ok(a.units[0]!.ok && b.units[0]!.ok);
  const inEnv = readdirSync(path.join(m.home, ".sergio-jobs", "env"));
  const envs = inEnv.filter((d) => d.startsWith("once-"));
  assert.equal(envs.length, 1);
  assert.deepEqual(inEnv, envs, "env/ holds environments only: the install's lock is kept in locks/");
  assert.equal(readFileSync(path.join(m.home, ".sergio-jobs", "env", envs[0]!, "made.txt"), "utf-8"), "made\n", "the install ran twice at once");
});

test("a local command stopped by its signal is an interrupted run, not a missing shell", { skip }, async () => {
  const controller = new AbortController();
  const running = localShellExec(shell)("local", "sleep 10", { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(running, (e: unknown) => e instanceof MachineError && e.code === "interrupted");
});

// Job declarations (ADR-0060, phase 2b-3): checked, defaults filled, every
// problem at once; globs, params, placeholders, lanes from a machine's real
// cores and GPU memory; the tar both ways. Pure: no shell, no machine.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";
import {
  checkRented, doubleQuoted, fileSink, globBase, paramValueProblem, placeholderContexts, placeholdersInQuotes, relativeFolder, rentedProblems, lanesFor, memorySink, parseFacts, parseJob, pullScript, runScript, selectedBy, selectFiles, splitStreams,
  finalCommand, tarStream, TarReader, uniquePath, unitAmount, unitCommand, unitInputs, unitParams, installScript,
} from "../src/index.js";
import { MachineError, realCores } from "@av/machines";

const tmp = () => mkdtempSync(path.join(tmpdir(), "machines-jobs-"));

const BASE = {
  name: "songs",
  role: "heavy-gpu",
  planner: { unit: "ace-song" },
  params: { config: { required: true }, seconds: { default: 180 } },
  install: { pip: ["requests"], kit: ["tools/*.py"], threadsPerProcess: 2 },
  inputs: ["{{config}}"],
  command: "{{python}} {{kit}}/tools/gen.py {{config}} --out {{out}} --seconds {{seconds}}",
  outputs: ["**/*.flac"],
  parallelism: { processes: 2 },
};

test("a declaration: defaults filled, nothing about a machine in it", () => {
  const job = parseJob(BASE);
  assert.equal(job.role, "heavy-gpu");
  assert.deepEqual(job.planner, { unit: "ace-song" });
  assert.equal(job.install.venv, true, "pip packages go into the job's own venv");
  assert.deepEqual(job.install.python, ["python3"]);
  assert.equal(job.kitRoot, ".");
  assert.deepEqual(job.outputs, [{ glob: "**/*.flac", keep: true, stream: "end", remove: false }]);
  assert.deepEqual(job.parallelism, { processes: 2 });
  assert.deepEqual(job.params.seconds, { type: "string", default: "180", required: false });
  // the planner unit defaults to the job's name
  assert.equal(parseJob({ ...BASE, planner: undefined }).planner.unit, "songs");
});

test("every problem is reported at once, with its path", () => {
  const bad = {
    ...BASE, colour: "red", role: "gpu",
    params: { out: {}, config: { required: "yes" } },
    install: { apt: ["bad package"], downloads: [{ url: "http://x", to: "../x" }], threadsPerProcess: 0, env: { "1X": "a" } },
    inputs: ["../secret", "{{nope}}"],
    command: "run {{wat}}",
    outputs: [{ glob: "parts/*.mp4", stream: "listed" }, { glob: "/abs" }],
    parallelism: { gpuMemoryGbPerProcess: 0 },
    final: { command: "x {{in}}", output: "../{{id}}.mp4" },
  };
  assert.throws(() => parseJob(bad, "bad.job.yaml"), (e: unknown) => {
    assert.ok(e instanceof MachineError && e.code === "bad-job");
    for (const said of [
      "colour: unknown field", "role: one of heavy-cpu, heavy-gpu", 'params.out: "out" is a placeholder', "params.config.required: true or false",
      "install.apt[0]: not a package name", "install.downloads[0].url: an https URL", "install.downloads[0].to: a relative path",
      "install.threadsPerProcess", "install.env.1X: not a variable name", "inputs[0]: a relative glob", "inputs[1]: {{nope}} is not one of the job's params",
      "command: {{wat}} is not a placeholder here", "outputs[0].list: required with stream: listed", "outputs[1].glob", "parallelism.gpuMemoryGbPerProcess",
      "final.command: {{in}} is not a placeholder here", "final.output",
    ]) assert.ok(e.message.includes(said), `missing "${said}" in ${e.message}`);
    return true;
  });
  assert.throws(() => parseJob({ ...BASE, role: "heavy-cpu", parallelism: { gpuMemoryGbPerProcess: 6 } }), /a heavy-cpu job has no GPU to share/);
  assert.throws(() => parseJob({ ...BASE, install: { pip: ["x"], venv: false } }), /venv cannot be false with pip packages/);
});

test("unit params: defaults, required, unknown, and a param that names an input stays inside the unit", () => {
  const job = parseJob(BASE);
  assert.deepEqual(unitParams(job, { id: "s1", params: { config: "cfg/a.json" } }), { config: "cfg/a.json", seconds: "180" });
  assert.throws(() => unitParams(job, { id: "s1" }), /param config: required/);
  assert.throws(() => unitParams(job, { id: "s1", params: { config: "a.json", tempo: 3 } }), /param tempo: not one of songs's params/);
  assert.throws(() => unitParams(job, { id: "s1", params: { config: "../../etc/passwd" } }), /must be a relative path inside the unit's folder/);
  assert.throws(() => unitParams(job, { id: ".hidden", params: { config: "a.json" } }), /id "\.hidden"/);
  assert.deepEqual(unitInputs(job, { config: "cfg/a.json" }), ["cfg/a.json"]);
  const minutes = parseJob({ ...BASE, params: { ...BASE.params, seconds: { type: "number", default: 180 } }, planner: { unit: "cpu-long-video-minute", amount: "seconds" } });
  assert.equal(unitAmount(minutes, { seconds: "90" }), 90);
  assert.throws(() => unitAmount(minutes, { seconds: "lots" }), /must be a positive number/);
  assert.equal(unitAmount(job, {}), 1);
});

test("a unit's command: paths are the machine's variables, params their own variables assigned once, it stops at the first failing line", () => {
  const job = parseJob({ ...BASE, command: "echo {{config}} > {{out}}/x; awk '{print $1}' {{in}}/f" });
  const script = unitCommand(job, { config: "it's a.json", seconds: "180" });
  assert.equal(script, `set -e\nSJ_P_config='it'\\''s a.json'\nSJ_P_seconds=180\necho "\${SJ_P_config}" > "$SJ_OUT"/x; awk '{print $1}' "$SJ_IN"/f\n`);
  assert.equal(doubleQuoted('--threads {{threads}} "$HOME"'), '"--threads ${SJ_THREADS} \\"\\$HOME\\""');
});

test("the final step's script is made like a unit's: its paths and the params as variables of their own, assigned once", () => {
  const job = parseJob({ ...BASE, params: { ...BASE.params, title: {} }, final: { command: "cat {{staging}}/x {{output}}/{{id}}.txt > {{final}}; echo {{title}} >> {{final}}" } });
  const script = finalCommand(job, { config: "a.json", seconds: "1", title: "$(touch pwned) 'x'" }, { staging: "/l/run's/staging", output: "/l/out $(x)", final: "/l/out $(x)/u.mp4", id: "u" });
  assert.equal(script, [
    "set -e",
    String.raw`SJ_STAGING='/l/run'\''s/staging'`, "SJ_OUTPUT='/l/out $(x)'", "SJ_FINAL='/l/out $(x)/u.mp4'", "SJ_UNIT=u",
    "SJ_P_config=a.json", "SJ_P_seconds=1", String.raw`SJ_P_title='$(touch pwned) '\''x'\'''`,
    'cd "$SJ_STAGING"',
    'cat "$SJ_STAGING"/x "$SJ_OUTPUT"/"$SJ_UNIT".txt > "$SJ_FINAL"; echo "${SJ_P_title}" >> "$SJ_FINAL"',
    "",
  ].join("\n"));
});

test("a placeholder inside quotes is refused: a value with $(…) is never run", () => {
  const job = (command: string, final?: string) =>
    parseJob({ ...BASE, params: { ...BASE.params, title: { default: "x" } }, command, ...(final ? { final: { command: final } } : {}) });
  assert.throws(() => job('echo "{{title}}" > {{out}}/t.txt'), /command: \{\{title\}\} is inside double quotes/);
  assert.throws(() => job("echo 'x {{title}}' > {{out}}/t.txt"), /\{\{title\}\} is inside single quotes/);
  assert.throws(() => job("true", 'echo "{{title}}" > {{final}}'), /final\.command: \{\{title\}\} is inside double quotes/);
  // inside $( ) a fresh command starts, even within double quotes; an escaped quote and a comment are not quotes
  assert.doesNotThrow(() => job('d="$(dirname {{config}})"; echo \\"{{title}} > {{out}}/t.txt # "{{title}}"'));
  assert.deepEqual(placeholdersInQuotes(`a "$(b "{{x}}") {{y}}" \`c {{z}}\` '{{w}}'`), [
    { name: "x", quote: '"' }, { name: "y", quote: '"' }, { name: "w", quote: "'" },
  ]);
  // the value is assigned once, single-quoted, and only ever expanded: $( ) and quotes in it stay text
  const title = `$(touch pwned) "q" 'x'`;
  const script = unitCommand(job("echo {{title}} > {{out}}/t.txt"), { config: "a.json", seconds: "1", title });
  const lines = script.split("\n");
  assert.ok(lines.includes(`SJ_P_title='$(touch pwned) "q" '\\''x'\\'''`), script);
  assert.ok(lines.includes('echo "${SJ_P_title}" > "$SJ_OUT"/t.txt'), script);
  // two params that would be one shell variable
  assert.throws(() => parseJob({ ...BASE, params: { ...BASE.params, "a-b": {}, a_b: {} } }), /are the same shell variable \(SJ_P_a_b\)/);
});

test("a param has a type (string by default, integer, number, enum) with bounds; the declaration's own defaults are checked", () => {
  const job = parseJob({
    ...BASE,
    planner: { unit: "ace-song", amount: "seconds" },
    params: {
      config: { required: true },
      seconds: { type: "number", default: 180, min: 1, max: 600 },
      takes: { type: "integer", default: 2, min: 1 },
      preset: { type: "enum", values: ["fast", "slow", 7], default: "fast" },
      title: { type: "string", maxLength: 20 },
    },
  });
  assert.deepEqual(job.params.seconds, { type: "number", default: "180", required: false, min: 1, max: 600 });
  assert.deepEqual(job.params.takes, { type: "integer", default: "2", required: false, min: 1 });
  assert.deepEqual(job.params.preset, { type: "enum", values: ["fast", "slow", "7"], default: "fast", required: false });
  assert.deepEqual(job.params.title, { type: "string", required: false, maxLength: 20 });
  assert.throws(() => parseJob({
    ...BASE,
    params: {
      config: { required: true },
      a: { type: "float" }, b: { type: "enum" }, c: { type: "enum", values: ["a b", "$(x)"] }, d: { type: "string", min: 1 },
      e: { type: "integer", default: "a[$(touch /tmp/x)]" }, f: { type: "enum", values: ["x"], default: "y" }, g: { type: "integer", maxLength: 3 },
      h: { type: "number", min: 5, max: 1 }, i: { default: "x[$(id)]" },
    },
  }), (e: unknown) => {
    assert.ok(e instanceof MachineError && e.code === "bad-job");
    for (const said of [
      "params.a.type: one of string, integer, number, enum", "params.b.values: an enum lists its values", 'params.c.values[0]: a plain word', 'params.c.values[1]: a plain word',
      "params.d.min: only an integer or a number has bounds", 'params.e.default: a whole number', 'params.f.default: one of x', "params.g.maxLength: only a string",
      "params.h: min is above max", 'params.i.default: "x[$(id)]" reads as an array element',
    ]) assert.ok(e.message.includes(said), `missing "${said}" in ${e.message}`);
    return true;
  });
  // the param that counts the planner's units is a number
  assert.throws(() => parseJob({ ...BASE, planner: { unit: "ace-song", amount: "config" } }), /planner\.amount: "config" counts the planner's units: declare it an integer or a number/);
});

test("every unit's values are checked against their types before anything starts; no value can read as code", () => {
  const job = parseJob({
    ...BASE,
    params: {
      config: { required: true },
      seconds: { type: "number", min: 0.5, max: 600, default: 180 },
      takes: { type: "integer", min: 1, max: 10, default: 2 },
      preset: { type: "enum", values: ["fast", "slow"], default: "fast" },
      title: { type: "string", maxLength: 40 },
    },
  });
  const unit = (params: Record<string, string | number>) => unitParams(job, { id: "u", params: { config: "a.json", ...params } });
  assert.deepEqual(unit({ seconds: 2.5, takes: "3", preset: "slow" }), { config: "a.json", seconds: "2.5", takes: "3", preset: "slow" });
  for (const [params, said] of [
    [{ takes: "a[$(touch /tmp/x)]" }, /param takes: a whole number, not "a\[\$\(touch \/tmp\/x\)\]"/],
    [{ takes: 2.5 }, /param takes: a whole number/],
    [{ takes: 11 }, /param takes: at most 10, not 11/],
    [{ seconds: "1e3" }, /param seconds: a number \(digits/],
    [{ seconds: "0x10" }, /param seconds: a number/],
    [{ seconds: "3 ; touch /tmp/x" }, /param seconds: a number/],
    [{ seconds: 0.1 }, /param seconds: at least 0\.5, not 0\.1/],
    [{ preset: "medium" }, /param preset: one of fast, slow, not "medium"/],
    [{ title: "x".repeat(41) }, /param title: at most 40 characters, not 41/],
    [{ title: "a[$(id)]" }, /param title: "a\[\$\(id\)\]" reads as an array element \(name\[…\]\)/],
    [{ title: " ok a[`id`]" }, /reads as an array element/],
    [{ title: "x\u0000y" }, /param title: text without a NUL character/],
  ] as const) assert.throws(() => unit(params as Record<string, string | number>), (e: unknown) => e instanceof MachineError && e.code === "bad-unit" && said.test(e.message), JSON.stringify(params));
  // text that only looks like shell stays text: the assignment is single-quoted, the expansion double-quoted
  for (const title of ["$(touch /tmp/x)", "`touch /tmp/x`", "a; touch /tmp/x", "a\ntouch /tmp/x", "it's \"q\"", "[draft] a [1]", "a=1"]) {
    assert.equal(unit({ title }).title, title);
  }
  assert.equal(paramValueProblem({ type: "integer", required: false }, "-3"), undefined);
  assert.equal(paramValueProblem({ type: "number", required: false }, "-3.25"), undefined);
});

test("a text param is refused where bash reads a value as a number or a name: $(( )), (( )), $[ ], [[ ]], ${ }, let, eval", () => {
  const params = { config: { required: true }, n: { type: "integer" }, p: { type: "enum", values: ["yes", "no"] }, t: {} };
  const job = (command: string, final?: string) => parseJob({ ...BASE, params, command, ...(final ? { final: { command: final } } : {}) });
  // the review's command: an untyped (text) param in arithmetic and in [[ ]]
  assert.throws(() => parseJob({ ...BASE, params: { config: { required: true }, n: {} }, command: "for i in $(seq 1 $(( {{n}} + 0 ))); do :; done; [[ {{n}} -gt 0 ]]" }),
    /command: \{\{n\}\} is inside \$\(\( \)\), where bash reads a value as a number or a name.*declare n an integer, a number or an enum.*\{\{n\}\} is inside \[\[ \]\]/s);
  for (const [command, context] of [
    ["echo $(( {{t}} + 1 ))", "$(( ))"], ["(( {{t}} > 1 )) && echo", "(( ))"], ["echo $[ {{t}} ]", "$[ ]"], ["[[ {{t}} == x ]] || true", "[[ ]]"],
    ['s=abc; echo "${s:{{t}}}"', "${ }"], ["let x={{t}}", "let"], ["true; eval {{t}}", "eval"], ['echo $(( "{{t}}" ))', "$(( ))"], ["if true; then let y={{t}}; fi", "let"],
  ] as const) {
    assert.throws(() => job(command), (e: unknown) => e instanceof Error && e.message.includes(`command: {{t}} is inside ${context}`), command);
    assert.throws(() => job("true", command), (e: unknown) => e instanceof Error && e.message.includes(`final.command: {{t}} is inside ${context}`), `final: ${command}`);
  }
  // integers, numbers and enums may stand there; a text param as an argument, or in a command inside them, may too
  for (const ok of [
    "for i in $(seq 1 $(( {{n}} + 0 ))); do :; done; [[ {{n}} -gt 0 ]]", "[[ {{p}} == yes ]] && echo", "echo $(( $(wc -c < {{in}}/{{t}}) + {{n}} ))",
    "echo {{t}} > {{out}}/t.txt; let z=1; echo let {{t}}", "x=1 # $(( {{t}} ))", "s=abc; echo ${s:-x} {{t}}",
  ]) assert.doesNotThrow(() => job(ok), ok);
  assert.deepEqual(placeholderContexts("a $(( {{x}} + $(b {{y}}) )); [[ {{z}} ]] ${s:{{w}}} '{{v}}' \"{{u}}\""), [
    { name: "x", context: "$(( ))" }, { name: "z", context: "[[ ]]" }, { name: "w", context: "${ }" }, { name: "v", context: "'" }, { name: "u", context: '"' },
  ]);
});

test("kitRoot is a relative folder; a rented machine needs a sha256 for each download and a commit for each clone", () => {
  for (const ok of [".", "..", "../tools", "kit/sub"]) assert.ok(relativeFolder(ok), ok);
  for (const bad of ["/home/me", "C:/Users/me", "C:\\Users", "\\\\host\\share", "~", "~/x", "a//b", "a b"]) assert.ok(!relativeFolder(bad), bad);
  assert.throws(() => parseJob({ ...BASE, kitRoot: "/home/me" }), /kitRoot: a relative folder/);
  assert.throws(() => parseJob({ ...BASE, kitRoot: "C:/Users/me" }), /kitRoot: a relative folder/);

  const loose = parseJob({
    ...BASE,
    install: {
      downloads: [{ url: "https://example.org/a.tar.xz", to: "a.tar.xz" }, { url: "https://example.org/b.bin", to: "b.bin", sha256: "a".repeat(64) }],
      git: [
        { repo: "https://example.org/r.git", ref: "main", dir: "r" }, { repo: "https://example.org/s.git", dir: "s" },
        { repo: "https://example.org/t.git", ref: "b".repeat(40), dir: "t" },
      ],
    },
  });
  const problems = rentedProblems(loose);
  assert.equal(problems.length, 3, problems.join("\n"));
  assert.match(problems[0]!, /install\.downloads\[0\].*a sha256 is required/);
  assert.match(problems[1]!, /install\.git\[0\].*a full commit.*not "main"/);
  assert.match(problems[2]!, /install\.git\[1\].*not the default branch/);
  assert.throws(() => checkRented(loose, "loose.job.yaml"), (e: unknown) => e instanceof MachineError && e.code === "bad-job" && /loose\.job\.yaml cannot run on a rented machine/.test(e.message));
  assert.deepEqual(rentedProblems(parseJob(BASE)), []);
});

test("globs: ** across folders, * within one, {a,b}, and a later !glob excludes", () => {
  const globs = ["artifacts/**", "assets/images/**", "!assets/images/unused/**", "assets/music/*.{wav,flac}"];
  assert.ok(selectedBy(globs, "artifacts/a.json"));
  assert.ok(selectedBy(globs, "artifacts/deep/b/c.json"));
  assert.ok(selectedBy(globs, "assets/images/p.png"));
  assert.ok(!selectedBy(globs, "assets/images/unused/f.png"));
  assert.ok(selectedBy(globs, "assets/music/m.flac"));
  assert.ok(!selectedBy(globs, "assets/music/sub/m.wav"));
  assert.ok(!selectedBy(globs, "output/final.mp4"));
  assert.ok(selectedBy(["**/*.flac"], "x.flac") && selectedBy(["**/*.flac"], "a/b/x.flac"));
  assert.equal(globBase("assets/images/**"), "assets/images");
  assert.equal(globBase("*.json"), "");

  const dir = tmp();
  for (const f of ["artifacts/a.json", "assets/images/p.png", "assets/images/unused/f.png", "assets/music/m.wav", "output/x.mp4"]) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), f);
  }
  assert.deepEqual(selectFiles(dir, globs).map((f) => f.rel), ["artifacts/a.json", "assets/images/p.png", "assets/music/m.wav"]);
});

test("lanes from the machine's real cores (a container's quota wins over nproc) and its GPUs' memory", () => {
  const cpu = parseJob({ ...BASE, role: "heavy-cpu", install: {}, parallelism: { cpusPerProcess: 4, maxProcesses: 16 } });
  // RunPod: nproc shows the host's 128, the quota is 32
  assert.equal(realCores({ cores: 128, cpuQuota: 32, gpuMemoryGb: [] }), 32);
  assert.deepEqual(lanesFor(cpu, { cores: 128, cpuQuota: 32, gpuMemoryGb: [] }, 100), { processes: 8, threads: 4, cores: 32, gpus: 0, reason: "32 cores / 4 per process" });
  assert.equal(lanesFor(cpu, { cores: 96, gpuMemoryGb: [] }, 100).processes, 16, "maxProcesses caps it");
  assert.equal(lanesFor(cpu, { cores: 96, gpuMemoryGb: [] }, 3).processes, 3, "never more than the units");
  // one process with every core when the job says nothing (the long render)
  const long = parseJob({ ...BASE, role: "heavy-cpu", install: {}, parallelism: undefined });
  assert.deepEqual(lanesFor(long, { cores: 96, gpuMemoryGb: [] }, 1), { processes: 1, threads: 96, cores: 96, gpus: 0, reason: "one process with every core" });
  const gpu = parseJob({ ...BASE, install: { threadsPerProcess: "auto" }, parallelism: { gpuMemoryGbPerProcess: 6 } });
  assert.equal(lanesFor(gpu, { cores: 16, gpuMemoryGb: [24] }, 10).processes, 4);
  assert.equal(lanesFor(gpu, { cores: 16, gpuMemoryGb: [24, 48] }, 20).processes, 12);
  assert.equal(lanesFor(gpu, { cores: 16, gpuMemoryGb: [24] }, 10).threads, 4);
  // threadsPerProcess as a number is the job's cap
  assert.equal(lanesFor(parseJob(BASE), { cores: 16, gpuMemoryGb: [24] }, 10).threads, 2);
  assert.deepEqual(parseFacts("cores=128\nquota=32\ngpu=24564\ngpu=49140\n"), { cores: 128, cpuQuota: 32, gpuMemoryGb: [24, 48] });
  // a container: nproc says the host's cores; its share is the smaller of its quota and its cpuset
  assert.deepEqual(parseFacts("cores=48\ncpuset=0-5\n"), { cores: 48, cpuQuota: 6, gpuMemoryGb: [] });
  assert.deepEqual(parseFacts("cores=48\nquota=8\ncpuset=0,2,4-7\n"), { cores: 48, cpuQuota: 6, gpuMemoryGb: [] });
  assert.equal(realCores(parseFacts("cores=48\ncpuset=0-47\nquota=6\n")), 6);
});

test("the scripts: a heavy-gpu lane gets its own GPU; system packages only installed on a rented machine", () => {
  const job = parseJob({ ...BASE, install: { apt: ["ffmpeg"], env: { HF_HOME: "{{env}}/hf" } } });
  const paths = { env: "~/.sergio-jobs/env/songs-x", run: "~/.sergio-jobs/runs/r1" };
  const run = runScript(job, paths, { processes: 4, threads: 4, cores: 16, gpus: 2, reason: "" });
  assert.match(run, /export CUDA_VISIBLE_DEVICES=\$\(\( k % 2 \)\)/);
  assert.match(run, /export OMP_NUM_THREADS="\$SJ_THREADS"/);
  assert.match(run, /export HF_HOME="\$\{SJ_ENV\}\/hf"/);
  assert.match(run, /for k in \$\(seq 0 3\)/);
  assert.match(installScript(job, paths, { system: true }), /apt-get .* install -y -qq ffmpeg/);
  const fixed = installScript(job, paths, { system: false });
  assert.doesNotMatch(fixed, /apt-get/);
  assert.match(fixed, /system packages missing here/);
  assert.match(pullScript(parseJob({ ...BASE, outputs: [{ glob: "parts/*.mp4", stream: "listed", list: "parts/done.txt", keep: false, remove: true }] }), paths), /done < "out\/\$u\/parts\/done.txt"/);
});

test("a download or a clone that stalls stops the install instead of billing until the run's limit", () => {
  const job = parseJob({
    ...BASE,
    install: {
      downloads: [{ url: "https://example.org/w.bin", to: "w.bin", sha256: "a".repeat(64) }],
      git: [{ repo: "https://example.org/r.git", ref: "b".repeat(40), dir: "r" }],
    },
  });
  const script = installScript(job, { env: "~/.sergio-jobs/env/songs-x", run: "~/.sergio-jobs/runs/r1" }, { system: true });
  assert.match(script, /curl -fsSL --retry 3 --connect-timeout 30 --speed-limit 1000000 --speed-time 60 -o /);
  assert.match(script, /git -c http\.lowSpeedLimit=1000 -c http\.lowSpeedTime=60 clone -q /);
});

test("a download is asked over https at every hop, five of them, up to a size", async () => {
  const job = parseJob({ ...BASE, install: { downloads: [{ url: "https://example.org/w.bin", to: "w.bin", sha256: "a".repeat(64) }] } });
  const script = installScript(job, { env: "~/.sergio-jobs/env/songs-x", run: "~/.sergio-jobs/runs/r1" }, { system: true });
  const held = /\( (ulimit -f 104857600 2>\/dev\/null; curl [^)]*) \)/.exec(script)?.[1] ?? "";
  assert.match(held, / --proto '=https' --proto-redir '=https' --max-redirs 5 --max-filesize 107374182400 /);
  // As it is, but for the address: over http nothing is asked.
  let asked = 0;
  let sent = false;
  const server = createServer((_, res) => { asked++; if (sent) res.writeHead(302, { location: "/elsewhere" }); res.end("x"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/w.bin`;
  const run = (command: string) => new Promise<number | null>((done) => spawn("bash", ["-c", command], { env: { ...process.env, SJ_ENV: tmp(), no_proxy: "127.0.0.1" }, stdio: "ignore" }).on("close", done));
  const command = held.replace("https://example.org/w.bin", url);
  assert.notEqual(command, held);
  assert.equal(await run(command), 1, "curl's own code for a protocol it may not speak");
  assert.equal(asked, 0);
  assert.equal(await run(command.replace(/--proto\S* '=https'/g, "").replace("--speed-limit 1000000", "")), 0, "and without it, it is asked");
  assert.equal(asked, 1);
  // A redirect has a rule of its own: the first hop let through, the next is not.
  sent = true;
  assert.equal(await run(command.replace("--proto '=https'", "--proto '=http'")), 1);
  assert.equal(asked, 2);
  server.close();
});

test("tar both ways: long names, an empty file, archives one after the other", async () => {
  const dir = tmp();
  const big = path.join(dir, "big.bin");
  writeFileSync(big, Buffer.alloc(70_000, 7));
  const long = `${"a".repeat(120)}/${"b".repeat(90)}.txt`;
  const longer = `${"c".repeat(300)}.txt`;
  const chunks: Buffer[] = [];
  for await (const c of tarStream([{ name: "u/x/big.bin", file: big }, { name: long, data: "long" }, { name: longer, data: "longer" }, { name: "empty", data: "" }])) chunks.push(c);
  for await (const c of tarStream([{ name: ".sergio/x.code", data: "0 12\n" }])) chunks.push(c);
  const got = new Map<string, Buffer>();
  const out = tmp();
  await pipeline(Readable.from(chunks), new TarReader(({ name }) => {
    if (name === "u/x/big.bin") return fileSink(path.join(out, "big.bin"));
    return memorySink((data) => got.set(name, data));
  }));
  assert.deepEqual(readFileSync(path.join(out, "big.bin")), Buffer.alloc(70_000, 7));
  assert.equal(got.get(long)!.toString(), "long");
  assert.equal(got.get(longer)!.toString(), "longer");
  assert.equal(got.get("empty")!.length, 0);
  assert.equal(got.get(".sergio/x.code")!.toString(), "0 12\n");
  await assert.rejects(async () => {
    for await (const _ of tarStream([{ name: "../escape", data: "x" }])) void _;
  }, /not a relative path/);
});

test("a result's partial file is removed when the stream breaks in the middle of it", async () => {
  const chunks: Buffer[] = [];
  for await (const c of tarStream([{ name: "a.bin", data: Buffer.alloc(5000, 1) }])) chunks.push(c);
  const cut = Buffer.concat(chunks).subarray(0, 512 + 2000);
  const dir = tmp();
  // the machine's stream ends in the middle of the entry (the connection closed, the run was cancelled)
  const ended = path.join(dir, "a.bin.part-1");
  await assert.rejects(pipeline(Readable.from([cut]), new TarReader(() => fileSink(ended))), /ended in the middle of an entry/);
  assert.ok(!existsSync(ended), "the partial file stayed");
  // the stream fails
  const failed = path.join(dir, "a.bin.part-2");
  const source = new Readable({ read() {} });
  const reading = pipeline(source, new TarReader(() => fileSink(failed)));
  source.push(cut);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(existsSync(failed));
  source.destroy(new Error("connection lost"));
  await assert.rejects(reading, /connection lost/);
  assert.ok(!existsSync(failed), "the partial file stayed");
  // a reader its owner destroys drops the entry it was writing
  const dropped = path.join(dir, "a.bin.part-3");
  const reader = new TarReader(() => fileSink(dropped));
  reader.write(cut);
  assert.ok(existsSync(dropped));
  reader.destroy();
  await new Promise((r) => setImmediate(r));
  assert.ok(!existsSync(dropped), "the partial file stayed");
});

test("inputs split over streams by size; a result never overwrites a file", () => {
  const streams = splitStreams([{ size: 10 }, { size: 100 }, { size: 50 }, { size: 45 }], 2);
  assert.deepEqual(streams.map((s) => s.reduce((n, f) => n + f.size, 0)), [100, 105]);
  const dir = tmp();
  writeFileSync(path.join(dir, "a.mp4"), "x");
  writeFileSync(path.join(dir, "a-2.mp4"), "x");
  assert.equal(uniquePath(path.join(dir, "a.mp4")), path.join(dir, "a-3.mp4"));
  assert.equal(uniquePath(path.join(dir, "b.mp4")), path.join(dir, "b.mp4"));
  // A name taken by a link is taken, whether the link leads anywhere or not: writing there would follow it.
  symlinkSync(path.join(dir, "nowhere", "c.mp4"), path.join(dir, "c.mp4"));
  symlinkSync(path.join(dir, "a.mp4"), path.join(dir, "d.mp4"));
  assert.equal(uniquePath(path.join(dir, "c.mp4")), path.join(dir, "c-2.mp4"));
  assert.equal(uniquePath(path.join(dir, "d.mp4")), path.join(dir, "d-2.mp4"));
});

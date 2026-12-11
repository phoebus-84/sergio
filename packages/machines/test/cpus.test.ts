import assert from "node:assert/strict";
import { test } from "node:test";
import { CGROUP_PROBE_LINES, cpusetSize, parseCpuFacts, REAL_CPUS_COMMAND, realCores } from "../src/index.js";

test("a container's cores: the smallest of nproc, the cgroup quota (v1 or v2) and the cpuset", () => {
  assert.equal(cpusetSize("0,2,4-7"), 6);
  assert.deepEqual(parseCpuFacts("cores=48\ncpuset=0-5\n"), { cores: 48, cpuQuota: 6 });
  assert.equal(realCores(parseCpuFacts("cores=48\nquota=8\ncpuset=0,2,4-7\n")), 6);
  assert.equal(realCores(parseCpuFacts("cores=128\nquota=25\n")), 25);
  assert.equal(realCores(parseCpuFacts("cores=4\n")), 4);
  assert.match(REAL_CPUS_COMMAND, /cpu\.cfs_quota_us/);
  assert.match(REAL_CPUS_COMMAND, /cpuset\.cpus/);
});

test("a quota under one CPU counts as one, never as no quota: the probe lines run against cgroup files", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const probe = (files: Record<string, string>) => {
    const root = mkdtempSync(path.join(tmpdir(), "cgroup-"));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), body);
    }
    const lines = CGROUP_PROBE_LINES.map((l) => l.replaceAll("/sys/fs/cgroup", root));
    return execFileSync("sh", ["-c", `printf 'cores=48\\n'; ${lines.join("; ")}`], { encoding: "utf-8" });
  };
  // cgroup v2: half a core
  assert.equal(realCores(parseCpuFacts(probe({ "cpu.max": "50000 100000\n" }))), 1);
  assert.match(probe({ "cpu.max": "50000 100000\n" }), /^quota=1$/m);
  assert.equal(realCores(parseCpuFacts(probe({ "cpu.max": "600000 100000\n" }))), 6);
  assert.equal(realCores(parseCpuFacts(probe({ "cpu.max": "max 100000\n" }))), 48);
  // cgroup v1: a quarter of a core
  assert.equal(realCores(parseCpuFacts(probe({ "cpu/cpu.cfs_quota_us": "25000\n", "cpu/cpu.cfs_period_us": "100000\n" }))), 1);
  assert.equal(realCores(parseCpuFacts(probe({ "cpu/cpu.cfs_quota_us": "-1\n", "cpu/cpu.cfs_period_us": "100000\n" }))), 48);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cpusetSize, parseCpuFacts, REAL_CPUS_COMMAND, realCores } from "../src/index.js";

test("a container's cores: the smallest of nproc, the cgroup quota (v1 or v2) and the cpuset", () => {
  assert.equal(cpusetSize("0,2,4-7"), 6);
  assert.deepEqual(parseCpuFacts("cores=48\ncpuset=0-5\n"), { cores: 48, cpuQuota: 6 });
  assert.equal(realCores(parseCpuFacts("cores=48\nquota=8\ncpuset=0,2,4-7\n")), 6);
  assert.equal(realCores(parseCpuFacts("cores=128\nquota=25\n")), 25);
  assert.equal(realCores(parseCpuFacts("cores=4\n")), 4);
  assert.match(REAL_CPUS_COMMAND, /cpu\.cfs_quota_us/);
  assert.match(REAL_CPUS_COMMAND, /cpuset\.cpus/);
});

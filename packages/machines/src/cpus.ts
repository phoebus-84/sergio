// ---------------------------------------------------------------------------
// The CPUs a process really has. Inside a container nproc counts the host's
// cores (48 threads on a 6 vCPU RunPod pod, 128 behind a 25 vCPU one); the
// share is the cgroup's quota (v2 or v1) or its cpuset, and the smallest of
// them wins. One probe and one parser, for every caller that sizes work on
// a rented machine.
// ---------------------------------------------------------------------------

/** Shell lines that print `quota=N` and `cpuset=LIST` for the cgroup this shell runs in. */
export const CGROUP_PROBE_LINES: readonly string[] = [
  // a quota under one CPU (half a core) is one, never 0, which the parser would read as no quota at all
  `if [ -r /sys/fs/cgroup/cpu.max ]; then read q p < /sys/fs/cgroup/cpu.max; [ "$q" = max ] || { n=$(( q / p )); [ "$n" -gt 0 ] || n=1; printf 'quota=%s\n' "$n"; }; fi`,
  `if [ -r /sys/fs/cgroup/cpu/cpu.cfs_quota_us ]; then q=$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us); p=$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us 2>/dev/null || echo 100000); [ "$q" -gt 0 ] 2>/dev/null && { n=$(( q / p )); [ "$n" -gt 0 ] || n=1; printf 'quota=%s\n' "$n"; }; fi`,
  `for f in /sys/fs/cgroup/cpuset.cpus.effective /sys/fs/cgroup/cpuset/cpuset.effective_cpus /sys/fs/cgroup/cpuset/cpuset.cpus; do if [ -r "$f" ]; then printf 'cpuset=%s\n' "$(cat "$f")"; break; fi; done`,
];

/** Prints `cores=N` (nproc) and the cgroup's `quota=` / `cpuset=` lines. */
export const REAL_CPUS_COMMAND = [
  `printf 'cores=%s\n' "$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"`,
  ...CGROUP_PROBE_LINES,
].join("; ");

/** How many CPUs a cpuset list names ("0-5", "0,2,4-7"); 0 when it cannot be read. */
export function cpusetSize(list: string): number {
  let count = 0;
  for (const part of list.replace(/\s+/g, "").split(",")) {
    if (!part) continue;
    const [a, b] = part.split("-").map(Number);
    if (!Number.isInteger(a)) return 0;
    count += b === undefined ? 1 : Number.isInteger(b) && b >= a! ? b - a! + 1 : 0;
  }
  return count;
}

/** Reads REAL_CPUS_COMMAND's output: nproc's cores and the smallest container share found, if any. */
export function parseCpuFacts(stdout: string): { cores: number; cpuQuota?: number } {
  const facts: { cores: number; cpuQuota?: number } = { cores: 1 };
  const lower = (n: number) => {
    if (n > 0) facts.cpuQuota = Math.min(facts.cpuQuota ?? Infinity, n);
  };
  for (const line of stdout.split(/\r?\n/)) {
    const set = /^cpuset=\s*([0-9,\- ]+)$/.exec(line.trim());
    if (set) {
      lower(cpusetSize(set[1]!));
      continue;
    }
    if (/^\d+$/.test(line.trim())) {
      facts.cores = Number(line.trim()) || 1; // a bare count: plain nproc output
      continue;
    }
    const [, key, value] = /^(cores|quota)=\s*([0-9.]+)/.exec(line.trim()) ?? [];
    if (!key) continue;
    const n = Number(value);
    if (key === "cores" && n > 0) facts.cores = n;
    if (key === "quota") lower(n);
  }
  return facts;
}

/** The CPUs the process really has: nproc, lowered to the container's share. */
export function realCores(facts: { cores: number; cpuQuota?: number }): number {
  return facts.cpuQuota !== undefined ? Math.max(1, Math.min(facts.cores, Math.floor(facts.cpuQuota))) : facts.cores;
}

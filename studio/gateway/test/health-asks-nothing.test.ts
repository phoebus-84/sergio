// GET /health answers what is kept: a read starts no program and calls
// nobody, however many come at once; one that carries a credential has what is
// old asked again, once a minute at most. Every way a program is started is
// recorded, in the gateway and in what it loads.

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const started: string[] = [];
const real = { ...childProcess };
for (const way of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const) {
  const start = real[way] as (...args: unknown[]) => unknown;
  // Kept as it is for util.promisify, which asks execFile how.
  const recorded = Object.assign((...args: unknown[]) => { started.push(`${way} ${String(args[0])} ${Array.isArray(args[1]) ? args[1].join(" ") : ""}`); return start(...args); });
  const custom = Object.getOwnPropertySymbols(start).find((symbol) => symbol.description === "nodejs.util.promisify.custom");
  if (custom) Object.defineProperty(recorded, custom, { value: (...args: unknown[]) => { started.push(`${way} ${String(args[0])} ${Array.isArray(args[1]) ? args[1].join(" ") : ""}`); return (start as unknown as Record<symbol, (...a: unknown[]) => unknown>)[custom]!(...args); } });
  (childProcess as unknown as Record<string, unknown>)[way] = recorded;
}
syncBuiltinESMExports();

const { loadConfig } = await import("../src/config/index.js");
const { resolveToken } = await import("../src/auth/index.js");
const { createGateway } = await import("../src/server.js");
const { validateGatewayInfo } = await import("@studio/contracts/src/gateway-info.mjs");

let dir: string;
let gateway: Awaited<ReturnType<typeof createGateway>>;
let base: string;
let token: string;
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const read = async (credential?: string) => {
  const report = await (await fetch(`${base}/health`, credential ? { headers: { authorization: `Bearer ${credential}` } } : {})).json() as any;
  expect(validateGatewayInfo("HealthReport", report)).toEqual([]);
  return report;
};
const askedSince = async (before: any) => {
  let report = await read();
  while (report.runtime.askedAt === before.runtime.askedAt || report.adapter.askedAt === before.adapter.askedAt) { await tick(); report = await read(); }
  return report;
};

beforeAll(async () => {
  vi.stubEnv("FAL_KEY", "");
  dir = mkdtempSync(join(tmpdir(), "gw-health-kept-"));
  mkdirSync(join(dir, "library"));
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [join(dir, "library")] });
  config.token.file = join(dir, "token");
  config.operatorKey.file = join(dir, "operator-key");
  config.logging.level = "silent" as "error";
  token = resolveToken(config.token);
  gateway = await createGateway(config, token);
  base = await gateway.start();
}, 60_000);
afterAll(async () => {
  await gateway.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { vi.restoreAllMocks(); });

it("asks as the gateway starts, and says of each part when it was asked", async () => {
  const report = await askedSince({ runtime: { askedAt: null }, adapter: { askedAt: null } });
  expect(report.runtime).toMatchObject({ status: "ready", askedAt: expect.stringMatching(/^20\S+Z$/) });
  // The recording works: the doctor and FFmpeg were seen.
  expect(started.some((one) => one.includes("doctor"))).toBe(true);
  expect(started.some((one) => one.includes("ffmpeg"))).toBe(true);
});

it("starts nothing for forty reads at once with no credential, or a wrong one, however old the answer is", async () => {
  const before = await read();
  started.length = 0;
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
  const reports = await Promise.all(Array.from({ length: 40 }, (_, i) => read(i % 2 ? "not-the-token" : undefined)));
  expect(started).toEqual([]);
  for (const report of reports) expect(report.runtime).toMatchObject({ status: before.runtime.status, detail: before.runtime.detail, askedAt: before.runtime.askedAt });
});

it("with a credential, answers what is kept and has it asked once, and not again within the minute", async () => {
  const before = await read();
  started.length = 0;
  const doctors = () => started.filter((one) => one.includes("doctor")).length;
  await Promise.all(Array.from({ length: 40 }, () => read(token)));
  expect(started).toEqual([]); // asked less than a minute ago

  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
  const answers = await Promise.all(Array.from({ length: 40 }, () => read(token)));
  for (const report of answers) expect(report.runtime.askedAt).toBe(before.runtime.askedAt);
  await askedSince(before);
  await read(token);
  expect(doctors()).toBe(1);
  expect(started.filter((one) => one.includes("ffmpeg")).length).toBeLessThanOrEqual(2);
  clock.mockReturnValue(now + 61_000 + 59_000);
  await read(token);
  expect(doctors()).toBe(1);
});

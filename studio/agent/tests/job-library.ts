// A library with a declared job that runs here, and the agent's call of it.

import { afterAll, beforeAll, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultJobShell, localShellExec } from "@av/jobs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { threads } from "@studio/contracts/src/look-threads.mjs";
import { registerJobTools, setJobDeps } from "../src/job-tools.js";

const shell = defaultJobShell();
export const usable = spawnSync(shell, ["-c", "tar --version && seq 1 2 && shopt -s globstar"], { encoding: "utf-8" }).status === 0;
export const lib = (name: string) => fileURLToPath(new URL(`../../contracts/scripts/lib/${name}`, import.meta.url));
const JOB = `
name: shout
role: heavy-cpu
planner: { unit: shout-line, amount: lines }
estimate: { startSeconds: 120, unitSeconds: 6 }
params:
  lines: { type: integer, default: 1, min: 1 }
inputs: []
command: "echo made > {{out}}/{{id}}.txt"
outputs: ["*.txt"]
final:
  output: "{{id}}-final.txt"
  command: "cat {{output}}/{{id}}.txt > {{final}}"
`;
const was = { ...threads };
const saved = process.env.AVG_LIBRARY_ROOT;
const homes: string[] = [];
/** The library, and the folder it is in. */
export let top: string;
export let root: string;
let runs = 0;
/** `asTheyCome` is done as a run's results are brought back. */
export const job: { asTheyCome: () => unknown } = { asTheyCome: () => undefined };
export const at = (...parts: string[]) => join(root, ...parts);
export const put = (file: string, content: string) => {
  mkdirSync(dirname(at(file)), { recursive: true });
  writeFileSync(at(file), content);
};
export const record = (id: string) => JSON.parse(readFileSync(at(".render/job-runs", id, "run.json"), "utf-8"));

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "jobs-beside-")));
});
beforeEach(() => {
  runs = 0;
  job.asTheyCome = () => undefined;
  root = join(top, `library-${homes.length}`);
  put("chan/jobs/shout.job.yaml", JOB);
  put("chan/series/s/episodes/e/episode.json", "{}");
  put("d/x/notes.md", "moved");
  process.env.AVG_LIBRARY_ROOT = root;
  homes.push(mkdtempSync(join(tmpdir(), "jobs-beside-home-")));
  const exec = localShellExec(shell, { ...process.env, HOME: homes.at(-1)! });
  setJobDeps({
    pollSeconds: 0.05, heartbeatSeconds: 0.05, studioJobsDir: at("none"), newRunId: () => `run-${(runs += 1)}`,
    localExec: async (destination, command, input) => {
      if (/pull\.sh$/.test(command)) await job.asTheyCome();
      return exec(destination, command, input);
    },
  });
});
afterAll(() => {
  Object.assign(threads, was);
  setJobDeps();
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
  for (const each of [top, ...homes]) rmSync(each, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** The agent's call of the tool, for one unit. */
export const run = (id: string) => {
  const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<any> }>();
  registerJobTools({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never);
  return askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => tools.get("pva_run_job")!.execute("1", {
    job: "chan/jobs/shout.job.yaml", units: [{ id, dir: "chan/series/s/episodes/e" }], executor: "local", wait: true, approvedLocalShell: true,
  })));
};


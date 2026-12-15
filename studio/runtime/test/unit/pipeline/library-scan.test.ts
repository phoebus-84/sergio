// ---------------------------------------------------------------------------
// One status reading reads the folders where pipelines live, not the library (#253)
// ---------------------------------------------------------------------------
// `resolve()` built a loader that scanned the whole library at every call:
// every folder of every unit, every YAML file in them parsed to see whether it
// was a pipeline. A status reading cost as much as the library was large.
// The folders read are counted through a spy on `readdir`; no timing.

import { afterEach, describe, expect, it, vi } from "vitest";

const reads: string[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = (async (p: unknown, ...rest: unknown[]) => {
    reads.push(String(p));
    return (actual.readdir as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof actual.readdir;
  return { ...actual, default: { ...actual, readdir }, readdir };
});

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionService } from "../../../src/execution/service.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

const REF = { channel: "chan", series: "show", episode: "ep-0" };

/** A library of one channel whose series holds `n` episodes besides the one read, and `n` films of shots. */
async function library(n: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "library-scan-"));
  roots.push(root);
  const episodes = join(root, REF.channel, "series", REF.series, "episodes");
  for (let i = 0; i <= n; i++) {
    const dir = join(episodes, `ep-${i}`);
    for (const sub of ["journal", "artifacts", "attempts/1", "assets/images"]) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    await writeFile(join(dir, "episode.yaml"), `slug: ep-${i}\npipeline: narrated-illustrated-video\n`);
  }
  for (let i = 0; i < n; i++) {
    const shot = join(root, `film-${i}`, "scenes", "s1", "shots", "sh1");
    await mkdir(join(shot, "artifacts"), { recursive: true });
    await writeFile(join(root, `film-${i}`, "film.yaml"), `title: Film ${i}\n`);
    await writeFile(join(shot, "shot.yaml"), `title: Shot\n`);
  }
  return root;
}

async function foldersReadForOneStatus(root: string): Promise<number> {
  const service = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES });
  reads.length = 0;
  const status = await service.status(REF, "narrated-illustrated-video");
  expect(status.ok).toBe(true);
  return reads.length;
}

describe("a status reading in a library of N other units (#253)", () => {
  it("reads as many folders whatever N is", async () => {
    const small = await foldersReadForOneStatus(await library(2));
    const large = await foldersReadForOneStatus(await library(30));
    expect(large).toBe(small);
  });

  it("reads a pipeline edited in the library at the next status", async () => {
    const root = await library(1);
    const own = join(root, REF.channel, "series", REF.series, "pipelines");
    await mkdir(own, { recursive: true });
    const manifest = (name: string) => [
      "pipeline:",
      "  id: local",
      '  version: "1.0.0"',
      "  stages:",
      `    - id: ${name}`,
      `      name: "${name}"`,
      "      type: editorial",
      "      inputs: []",
      "      outputs:",
      "        - contract: script.md",
      '          version: "1.0.0"',
      "",
    ].join("\n");
    const service = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES });
    await writeFile(join(own, "local.yaml"), manifest("first"));
    const before = await service.status(REF, "local");
    await writeFile(join(own, "local.yaml"), manifest("second"));
    const after = await service.status(REF, "local");
    expect(before.ok && before.value.stages.map((s) => s.stageId)).toEqual(["first"]);
    expect(after.ok && after.value.stages.map((s) => s.stageId)).toEqual(["second"]);
  });
});

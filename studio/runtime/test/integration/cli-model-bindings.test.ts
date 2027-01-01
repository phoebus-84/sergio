// ---------------------------------------------------------------------------
// `vpr resolve` keeps, in the run's record, the model of each kind of work the
// pipeline's stages ask (ADR-0096). Spawns the compiled CLI, like cli.test.ts,
// as Node alone runs it: the models are the agent's workspace's to gather.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import type { ProviderBinding } from "../../src/pipeline/snapshot.js";

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/src/cli.js");
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function library(pipeline: string) {
  const root = await mkdtemp(path.join(tmpdir(), "cli-models-"));
  roots.push(root);
  const episode = path.join(root, "tides", "series", "basics", "episodes", "one");
  await mkdir(path.join(episode, ".snapshots"), { recursive: true });
  await writeFile(path.join(root, "tides", "pipeline.yaml"), pipeline);
  return { root, episode };
}
/** `vpr resolve`; `named`, by a pipeline that the person who asks names. */
function asked(root: string, { cwd, named }: { cwd?: string | undefined; named?: { pipeline: string; keyFile: string } } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, AVG_OPERATOR_KEY_FILE: named?.keyFile ?? path.join(tmpdir(), "vpr-cli-no-operator-key") };
  delete env.AVG_BUILTIN_PIPELINES;
  delete env.AVG_LIBRARY_ROOT;
  return spawnSync("node", [cliPath, "resolve", "tides/basics/one", ...(named ? ["--pipeline", named.pipeline] : []), "--library", root, "--json"], { encoding: "utf-8", env, ...(cwd ? { cwd } : {}) });
}
function resolve(root: string, cwd?: string, named?: { pipeline: string; keyFile: string }): { version: number; providerBindings: ProviderBinding[] } {
  const { status, stdout, stderr } = asked(root, { cwd, ...(named ? { named } : {}) });
  expect(status, stderr).toBe(0);
  return JSON.parse(stdout) as ReturnType<typeof resolve>;
}
const said = (bindings: ProviderBinding[]) => bindings.map((b) => [b.capability, b.provider, (b.binding ?? b.refused)!.role, b.binding?.rule ?? b.refused!.code]);

describe("the models of a run, in its record", () => {
  it("are those chosen for the unit, with why, and why where none is", async () => {
    const { root, episode } = await library("models:\n  still-from-prompt: codex:gpt-6.1-sol\n  speech-from-text: fal:gone@v1\n");
    const { version, providerBindings } = resolve(root);
    expect(said(providerBindings)).toEqual([
      ["speech.synthesize", null, "speech-from-text", "not-found"], ["speech.synthesize", "local", "speech-like-a-transcribed-sample", "default"],
      ["image.generate", "codex", "still-from-prompt", "unit"], ["image.generate", null, "still-from-references", "none"],
    ]);
    for (const { binding } of providerBindings) if (binding) expect(validateModelProfile("ModelBinding", binding)).toEqual([]);
    const kept = JSON.parse(await readFile(path.join(episode, ".snapshots", `v${version}.json`), "utf-8")) as { providerBindings: unknown };
    expect(kept.providerBindings).toEqual(providerBindings);
  }, 60_000);

  it("say of a file that cannot be read its place in the library, never the machine's", async () => {
    const { root } = await library("");
    await rm(path.join(root, "tides", "pipeline.yaml"));
    await symlink(path.join(root, "nowhere.yaml"), path.join(root, "tides", "pipeline.yaml"));
    // What the unit runs is not known by it, and nothing else is taken in its place: a person names one.
    const unnamed = asked(root);
    expect([unnamed.status === 0, unnamed.stdout + unnamed.stderr]).toEqual([false, expect.stringContaining("tides/pipeline.yaml is there and cannot be read: it is a link to nothing")]);
    expect(unnamed.stdout + unnamed.stderr).not.toMatch(/ENOENT/);
    const keyFile = path.join(root, "..", `${path.basename(root)}-key`);
    roots.push(keyFile);
    await writeFile(keyFile, "k".repeat(43), { mode: 0o600 });
    const { providerBindings } = resolve(root, undefined, { pipeline: "narrated-illustrated-video", keyFile });
    expect(providerBindings.map((b) => b.refused?.code)).toEqual(["unreadable", "unreadable", "unreadable", "unreadable"]);
    expect(providerBindings[0]!.refused!.reason).toContain("tides/pipeline.yaml is there and cannot be read: it is a link to nothing");
    expect(JSON.stringify(providerBindings)).not.toMatch(/ENOENT|(?:^|[\s"'(:])\/[\w.-]+\//);
  }, 60_000);

  it("are found by the engine's own code, whatever a tsconfig.json of the folder vpr is started in says", async () => {
    const { root } = await library("");
    const folder = path.join(root, "elsewhere");
    await mkdir(folder);
    const real = fileURLToPath(new URL("../../../contracts/src/model-choice.mjs", import.meta.url));
    await writeFile(path.join(folder, "other.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(path.join(folder, "loaded"))}, "");\nexport * from ${JSON.stringify(real)};\n`);
    await writeFile(path.join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@studio/contracts/src/model-choice.mjs": ["other.mjs"] } } }));
    expect(said(resolve(root, folder).providerBindings).length).toBeGreaterThan(0);
    await expect(readFile(path.join(folder, "loaded"))).rejects.toThrow(/ENOENT/);
  }, 60_000);

  it("and a record made before there were any is still read: the next one follows it", async () => {
    const { root } = await library("pipeline: narrated-illustrated-video\n");
    const first = resolve(root);
    const file = path.join(root, "tides/series/basics/episodes/one/.snapshots", `v${first.version}.json`);
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf-8")) as object, providerBindings: [] }));
    const next = resolve(root);
    expect(next.version).toBe(first.version + 1);
    expect(next.providerBindings).toEqual(first.providerBindings);
    expect(said(first.providerBindings).find(([, , role]) => role === "still-from-prompt")).toEqual(["image.generate", "fal", "still-from-prompt", "default"]);
  }, 60_000);
});

// `vpr pairing list | ship` (ADR-0102): one of a library's pairings put in the
// list Sergio ships, held to what Sergio has, so that no name of the library's
// is ever written there. Spawns the compiled CLI on a copy of the pipelines.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { keepPairing, type ModelPairing } from "@studio/contracts/src/model-pairings.mjs";
import { askingStages } from "../../src/pipeline/models.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(here, "../../dist/src/cli.js");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

async function studio() {
  const root = await mkdtemp(path.join(tmpdir(), "cli-pairing-"));
  roots.push(root);
  const builtin = path.join(root, "shipped", "pipelines");
  await cp(path.resolve(here, "../../../pipelines/pipelines"), builtin, { recursive: true });
  const list = path.join(root, "shipped", "model-pairings.json");
  await writeFile(list, '{ "pairings": [] }\n');
  const library = path.join(root, "library");
  await mkdir(library);
  const { stagePlan } = askingStages(library, { pipeline: "series-production", builtin })!.asking.find((one) => one.stage === "pictures")!;
  const pairing = (more: Partial<ModelPairing> = {}): ModelPairing => ({
    apiVersion: "studio.video/v1alpha1", kind: "ModelPairing", pipeline: "series-production", stage: "pictures", stagePlan, role: "still-from-prompt", model: "fal:fal-ai/flux/dev@v1", revision: "v1",
    evidence: { ranAt: "2026-12-20T10:00:00.000Z", approvedAt: "2026-12-20T11:00:00.000Z", approvedBy: "human", spend: { basis: "provider", currency: "USD", micros: 25_000 }, inputs: [], outputs: ["a".repeat(64)] }, ...more,
  });
  const vpr = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync("node", [cliPath, "pairing", ...args, "--library", library, "--json"], { encoding: "utf-8", env: { ...process.env, AVG_BUILTIN_PIPELINES: builtin, AVG_OPERATOR_KEY_FILE: path.join(root, "no-key") } });
    return { status, answer: JSON.parse(stdout) as Record<string, unknown>, stderr };
  };
  const shipped = async () => (JSON.parse(await readFile(list, "utf-8")) as { pairings: ModelPairing[] }).pairings;
  return { library, pairing, vpr, shipped };
}

describe("vpr pairing", () => {
  it("lists a library's, and ships one as it is, once", async () => {
    const { library, pairing, vpr, shipped } = await studio();
    const { id } = keepPairing(library, pairing());
    expect(vpr("list").answer).toMatchObject({ pairings: [{ id, pipeline: "series-production", stage: "pictures", model: "fal:fal-ai/flux/dev@v1" }] });
    expect(vpr("ship", id, "--dry-run")).toMatchObject({ status: 0, answer: { dryRun: true } });
    expect(await shipped()).toEqual([]);
    expect(vpr("ship", id).status).toBe(0);
    expect(await shipped()).toEqual([pairing()]);

    const again = vpr("ship", id);
    expect(again.status).not.toBe(0);
    expect(again.answer.error).toMatch(/nothing was written.*in the list already/);
  }, 60_000);

  it("never writes a library's own pipeline or workflow, whose names may be a production's", async () => {
    const { library, pairing, vpr, shipped } = await studio();
    for (const more of [{ model: "comfyui:my-film-workflow", evidence: { ...pairing().evidence, spend: { basis: "own-machine" as const } } }, { pipeline: "my-film-pipeline" }]) {
      const { answer, status } = vpr("ship", keepPairing(library, pairing(more)).id);
      expect(status).not.toBe(0);
      expect(answer.error).toMatch(/nothing was written/);
    }
    expect(vpr("ship", "0000000000000000").answer.error).toMatch(/there is no pairing/);
    expect(await shipped()).toEqual([]);
  }, 60_000);

  it("ships a request's id as a digest: what a provider's id field held may be a name", async () => {
    const { library, pairing, vpr, shipped } = await studio();
    const { id } = keepPairing(library, pairing({ evidence: { ...pairing().evidence, requestId: "my-secret-film" } }));
    expect(vpr("ship", id)).toMatchObject({ status: 0 });
    const [one] = await shipped();
    expect(JSON.stringify(one)).not.toContain("my-secret-film");
    expect(one!.evidence).toMatchObject({ requestDigest: createHash("sha256").update("my-secret-film").digest("hex") });
  }, 60_000);

  it("ships no metered model said to have cost only the person's machine", async () => {
    const { library, pairing, vpr, shipped } = await studio();
    const { id } = keepPairing(library, pairing());
    // A file written by hand: keepPairing would refuse it.
    await writeFile(path.join(library, ".pairings", `${id}.json`), JSON.stringify(pairing({ evidence: { ...pairing().evidence, spend: { basis: "own-machine" } } })));
    expect(vpr("ship", id).status).not.toBe(0);
    expect(await shipped()).toEqual([]);
  }, 60_000);
});

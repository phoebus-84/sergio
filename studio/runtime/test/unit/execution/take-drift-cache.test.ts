// ---------------------------------------------------------------------------
// A polled status hashes an edited take's file once, not at every reading (#232)
// ---------------------------------------------------------------------------
// Once a take's file was modified after the take, every status reading hashed
// it again, and the publisher reads every 10 s: a render is large. Its digest
// is now remembered by the file's path, time and size.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const reads = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    createReadStream: (file: string, ...rest: unknown[]) => {
      reads.push(String(file));
      return (fs.createReadStream as (...a: unknown[]) => unknown)(file, ...rest);
    },
  };
});

const { ExecutionService } = await import("../../../src/execution/service.js");
const { ok } = await import("../../../src/result.js");

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const NIV = "narrated-illustrated-video";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe("an edited take's file in a polled status (#232)", () => {
  it("is hashed once while it stays as it is, and again when it changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "take-drift-cache-"));
    roots.push(root);
    const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    await mkdir(join(dir, "artifacts"), { recursive: true });
    const brief = join(dir, "artifacts", "brief.md");
    const svc = new ExecutionService({
      libraryRoot: root, builtinPipelines: PIPELINES,
      budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
      dispatcher: { dispatch: async () => { await writeFile(brief, "# Brief\n"); return [brief]; } },
    });
    const ran = await svc.run(REF, NIV, { stage: "brief" });
    expect(ran.ok && ran.value.status).toBe("completed");

    await writeFile(brief, "# Brief, edited by hand\n");
    const later = new Date(Date.now() + 60_000);
    await utimes(brief, later, later);
    reads.length = 0;
    for (let i = 0; i < 3; i++) {
      const status = await svc.status(REF, NIV);
      const report = status.ok ? status.value.stages.find((s) => s.stageId === "brief")! : null;
      expect(report?.take?.drift).toEqual([{ path: "artifacts/brief.md", kind: "changed" }]);
    }
    expect(reads.filter((file) => file === brief)).toHaveLength(1);

    await writeFile(brief, "# Brief\n");
    const laterStill = new Date(Date.now() + 120_000);
    await utimes(brief, laterStill, laterStill);
    const status = await svc.status(REF, NIV);
    const report = status.ok ? status.value.stages.find((s) => s.stageId === "brief")! : null;
    expect(report?.take).not.toHaveProperty("drift");
    expect(reads.filter((file) => file === brief)).toHaveLength(2);
  });

  async function edited() {
    const root = await mkdtemp(join(tmpdir(), "take-drift-cache-"));
    roots.push(root);
    const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    await mkdir(join(dir, "artifacts"), { recursive: true });
    const brief = join(dir, "artifacts", "brief.md");
    const svc = new ExecutionService({
      libraryRoot: root, builtinPipelines: PIPELINES,
      budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
      dispatcher: { dispatch: async () => { await writeFile(brief, "# Brief\n"); return [brief]; } },
    });
    const ran = await svc.run(REF, NIV, { stage: "brief" });
    expect(ran.ok && ran.value.status).toBe("completed");
    const drift = async () => {
      const status = await svc.status(REF, NIV);
      return status.ok ? status.value.stages.find((s) => s.stageId === "brief")!.take?.drift : "unread";
    };
    return { dir, brief, drift };
  }

  it("sees a rewrite of the same size whose time is set back to the one it was read clean at", async () => {
    const { brief, drift } = await edited();
    const at = new Date(Date.now() + 60_000);
    await utimes(brief, at, at);
    expect(await drift()).toBeUndefined();
    await writeFile(brief, "# Brie!\n");
    await utimes(brief, at, at);
    expect(await drift()).toEqual([{ path: "artifacts/brief.md", kind: "changed" }]);
  });

  it("sees an edit undone by a file renamed into place with the same time and size", async () => {
    const { dir, brief, drift } = await edited();
    const at = new Date(Date.now() + 60_000);
    await writeFile(brief, "# Brie!\n");
    await utimes(brief, at, at);
    expect(await drift()).toEqual([{ path: "artifacts/brief.md", kind: "changed" }]);
    const original = join(dir, "artifacts", "brief.md.orig");
    await writeFile(original, "# Brief\n");
    await utimes(original, at, at);
    await rename(original, brief);
    expect(await drift()).toBeUndefined();
  });
});


// ---------------------------------------------------------------------------
// What naming a take's `reviewOf` costs a polled status (#215)
// ---------------------------------------------------------------------------
// The status read every file of every completed stage with a review gate,
// approved ones too, though only a stage that waits for its review can be
// decided on; and it remembered at most 512 files' digests, so a library
// waiting on more files than that hashed them all at every reading, and the
// publisher reads every 10 s.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
const { JournalReviewGate } = await import("../../../src/execution/journal-review-gate.js");
const { ok } = await import("../../../src/result.js");
const { reviewChainPipeline } = await import("./helpers/review-chain.js");

const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const KEY = "operator-key-for-tests";
const PIPELINE = "review-chain";
const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (r) => {
    await chmodTree(r).catch(() => undefined); // kept candidates are read-only
    await rm(r, { recursive: true, force: true });
  }));
});

async function chmodTree(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) await chmodTree(p);
    else await chmod(p, 0o644);
  }
}

/** `gated` waiting for its review, its take `files` files under `artifacts/gated/`. */
async function waiting(files: number) {
  const root = await mkdtemp(join(tmpdir(), "review-of-cost-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts", "gated"), { recursive: true });
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots), budget,
    review: new JournalReviewGate(KEY), operatorKey: KEY,
    dispatcher: {
      dispatch: async (stage) => {
        if (stage.definition.id !== "gated") {
          const file = join(dir, "artifacts", `${stage.definition.id}.md`);
          await writeFile(file, stage.definition.id);
          return [file];
        }
        const written: string[] = [];
        for (let i = 0; i < files; i++) {
          // The first is markdown: the manifest declares `gated.md`, and a
          // completion is held to a file of each declared kind.
          const file = join(dir, "artifacts", "gated", `${String(i).padStart(4, "0")}.${i === 0 ? "md" : "txt"}`);
          await writeFile(file, `file ${i}`);
          written.push(file);
        }
        return written;
      },
    },
  });
  await svc.run(REF, PIPELINE, { stage: "upstream" });
  const done = await svc.run(REF, PIPELINE, { stage: "gated" });
  if (!done.ok || done.value.status !== "awaiting_review") throw new Error(`setup: ${JSON.stringify(done)}`);
  return { svc, dir };
}

const gatedReads = (dir: string) => reads.filter((f) => f.startsWith(join(dir, "artifacts", "gated")));

async function gated(svc: InstanceType<typeof ExecutionService>) {
  const status = await svc.status(REF, PIPELINE, { principal: "operator" });
  if (!status.ok) throw new Error(JSON.stringify(status.error));
  return status.value.stages.find((s) => s.stageId === "gated")!;
}

describe("naming what a decision is about, in a polled status (#215)", () => {
  it("reads a stage that is no longer waiting for its review as before: only the gate hashes its files", async () => {
    const { svc, dir } = await waiting(1);
    const approved = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "operator" });
    expect(approved.ok && approved.value.status).toBe("approved");

    reads.length = 0;
    for (let i = 0; i < 3; i++) {
      const report = await gated(svc);
      expect(report.state).toBe("completed");
      expect(report.reviewOf).toBeUndefined();
    }
    // One per reading, the review gate's own verification of the approved
    // files (deriveGateState); the status adds none of its own.
    expect(gatedReads(dir)).toHaveLength(3);
  });

  it("hashes a waiting take of 600 files once across three readings", async () => {
    const { svc, dir } = await waiting(600);
    reads.length = 0;
    const named = new Set<string | undefined>();
    for (let i = 0; i < 3; i++) {
      const report = await gated(svc);
      expect(report.state).toBe("awaiting_review");
      named.add(report.reviewOf);
    }
    expect(named.size).toBe(1);
    expect([...named][0]).toMatch(/^1:[0-9a-f]{64}$/);
    expect(gatedReads(dir)).toHaveLength(600);
  }, 60_000);
});

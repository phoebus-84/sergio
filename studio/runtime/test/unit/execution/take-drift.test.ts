// ---------------------------------------------------------------------------
// A take's drift says which file changed and which is gone (#232)
// ---------------------------------------------------------------------------
// `takes` put a file that changed and a file that was removed in one list,
// `drifted`, and `status` did not look at all ("No hashing: this is polled"):
// a client could not tell "changed since the take" from "missing", and
// learnt of either only by asking for the takes again.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, utimes, writeFile, readdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageDispatcher } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const NIV = "narrated-illustrated-video";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (r) => {
    await chmodTree(r).catch(() => undefined);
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

const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

/** `brief` writes two files, so one can change and the other go. */
function writer(dir: string): StageDispatcher {
  return {
    dispatch: async () => {
      await writeFile(join(dir, "artifacts", "brief.md"), "# Brief\n");
      await writeFile(join(dir, "artifacts", "notes.md"), "notes\n");
      return [join(dir, "artifacts", "brief.md"), join(dir, "artifacts", "notes.md")];
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "take-drift-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget, dispatcher: writer(dir) });
  const ran = await svc.run(REF, NIV, { stage: "brief" });
  expect(ran.ok && ran.value.status).toBe("completed");
  return { dir, svc };
}

describe("a take's drift (#232)", () => {
  it("says which files changed and which are missing, in takes and in status", async () => {
    const { dir, svc } = await setup();
    const brief = join(dir, "artifacts", "brief.md");
    await writeFile(brief, "# Brief, edited by hand\n");
    // Written after the take, as an edit is.
    const later = new Date(Date.now() + 60_000);
    await utimes(brief, later, later);
    await rm(join(dir, "artifacts", "notes.md"));

    const takes = await svc.takes(REF, NIV);
    const stage = takes.ok ? takes.value.stages.find((s) => s.stageId === "brief")! : null;
    expect(stage?.drifted).toEqual(["artifacts/brief.md", "artifacts/notes.md"]);
    expect(stage?.drift).toEqual([
      { path: "artifacts/brief.md", kind: "changed" },
      { path: "artifacts/notes.md", kind: "missing" },
    ]);

    const status = await svc.status(REF, NIV);
    const report = status.ok ? status.value.stages.find((s) => s.stageId === "brief")! : null;
    expect(report?.take?.drift).toEqual([
      { path: "artifacts/brief.md", kind: "changed" },
      { path: "artifacts/notes.md", kind: "missing" },
    ]);
  });

  it("says nothing in status of a take whose files are as recorded, nor of one touched without a change", async () => {
    const { dir, svc } = await setup();
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, "artifacts", "brief.md"), later, later);
    const status = await svc.status(REF, NIV);
    const report = status.ok ? status.value.stages.find((s) => s.stageId === "brief")! : null;
    expect(report?.take).toBeDefined();
    expect(report?.take).not.toHaveProperty("drift");
  });
});

// What a stage's request is answered while another writer holds the unit's ledger:
// that it may be sent again, by a code of its own, and with its claim open as it was.

import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import type { ExecutionServiceOptions } from "../../../src/execution/types.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";
import { ok } from "../../../src/result.js";

const PIPELINES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../pipelines/pipelines");
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" }, PIPELINE = "narrated-illustrated-video";
/** Each line is refused as one that waited in vain is: contracts holds that it is (journal-room.test.mjs). */
const ledger = vi.hoisted(() => ({ isHeld: false }));
vi.mock("@studio/contracts/src/journal.mjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@studio/contracts/src/journal.mjs")>();
  return {
    ...actual,
    appendJournalEvent: async (...[dir, input, options]: Parameters<typeof actual.appendJournalEvent>) => {
      if (!ledger.isHeld) return actual.appendJournalEvent(dir, input, options);
      options?.told?.("busy");
      return null;
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  ledger.isHeld = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function unit(dispatch?: (dir: string) => Promise<string[]>, more: Partial<ExecutionServiceOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "exec-held-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  for (const folder of ["journal", "artifacts"]) await mkdir(join(dir, folder), { recursive: true });
  const service = new ExecutionService({
    libraryRoot: root, builtinPipelines: PIPELINES, budget: { maySpend: async () => ok({ reserveId: "r1", estimatedCost: 0 }) },
    ...(dispatch ? { dispatcher: { dispatch: () => dispatch(dir) } } : {}), ...more,
  });
  const types = async () => parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch(() => "")).map(({ type }) => type);
  return { dir, service, types };
}
const HELD = { status: "blocked", reasonCode: "stage-held", reason: expect.stringMatching(/another writer holds the unit's ledger for a moment\. The same request can be sent again$/) };
const value = <T>(answer: { ok: true; value: T } | { ok: false }): T => {
  expect(answer.ok).toBe(true);
  return (answer as { value: T }).value;
};

it("a claim: nothing holds the stage after it, and the same is taken", async () => {
  const { service, types } = await unit();
  ledger.isHeld = true;
  expect(value(await service.claim(REF, PIPELINE))).toMatchObject(HELD);
  ledger.isHeld = false;
  expect(await types()).toEqual([]);
  expect(value(await service.claim(REF, PIPELINE)).status).toBe("claimed");
});

it.each([
  ["a completion", { outputs: ["artifacts/brief.md"] }, "stage-completed"],
  ["a failure reported", { failed: true, error: "it broke" }, "stage-failed"],
  ["a claim given back", { released: true }, "stage-released"],
])("%s: its claim stays open, and the same is recorded", async (_what, input, type) => {
  const { dir, service, types } = await unit();
  await writeFile(join(dir, "artifacts/brief.md"), "a brief");
  const { leaseId, stageId } = value(await service.claim(REF, PIPELINE));
  ledger.isHeld = true;
  const held = value(await service.complete(REF, PIPELINE, stageId!, { leaseId, ...input }));
  expect(held).toMatchObject({ ...HELD, leaseId });
  expect(held.reason).toContain("its claim is still open");
  ledger.isHeld = false;
  expect(await types()).toEqual(["stage-leased", "stage-started"]);
  expect(value(await service.complete(REF, PIPELINE, stageId!, { leaseId, ...input })).status).not.toBe("blocked");
  expect((await types())[2]).toBe(type);
});

it.each(["agent", "operator"] as const)("a decision of the %s: nothing is recorded, and the same is", async (principal) => {
  const pipelines = await reviewChainPipeline(roots);
  const { service, types } = await unit(async (at) => {
    await writeFile(join(at, "artifacts/out.md"), "done");
    return [join(at, "artifacts/out.md")];
  }, { builtinPipelines: pipelines, review: new JournalReviewGate("a key"), operatorKey: "a key" });
  await service.run(REF, "review-chain", { stage: "upstream" });
  await service.run(REF, "review-chain", { stage: "gated" });
  const before = await types();
  const decide = async () => value(await service.review(REF, "review-chain", "gated", { decision: "approved", principal }));
  ledger.isHeld = true;
  expect(await decide()).toMatchObject(HELD);
  expect(await types()).toEqual(before);
  ledger.isHeld = false;
  expect((await decide()).status).toBe(principal === "operator" ? "approved" : "requested");
});

it.each(["done", "broken"])("a run that is %s cannot be sent again: it says that it runs again", async (how) => {
  const { service } = await unit(async (dir) => {
    ledger.isHeld = true;
    if (how === "broken") throw new Error("it broke");
    await writeFile(join(dir, "artifacts/brief.md"), "a brief");
    return ["artifacts/brief.md"];
  });
  const answer = value(await service.run(REF, PIPELINE, { stage: "brief" }));
  expect(answer).toMatchObject({ status: "failed", reason: expect.stringMatching(/another writer holds the unit's ledger for a moment\. It will re-run once its lease lapses/) });
  expect(answer.reasonCode).toBeUndefined();
});

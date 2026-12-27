// A selection whose line the journal does not take: the take before it is put
// back, its files and no other, and the answer says where things stand.

import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type * as Journal from "@studio/contracts/src/journal.mjs";

const refusing = vi.hoisted(() => ({ type: "" }));
vi.mock("@studio/contracts/src/journal.mjs", async (original) => {
  const real = await original<typeof Journal>();
  return { ...real, appendJournalEvent: async (dir: string, event: Parameters<typeof real.appendJournalEvent>[1]) => (event.type === refusing.type ? null : real.appendJournalEvent(dir, event)) };
});

const { ExecutionService } = await import("../../../src/execution/service.js");
const { JournalReviewGate } = await import("../../../src/execution/journal-review-gate.js");
const { ok } = await import("../../../src/result.js");
const { reviewChainPipeline } = await import("./helpers/review-chain.js");

const roots: string[] = [];
afterEach(() => { refusing.type = ""; roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })); });

it.each([
  ["an episode", { channel: "harbour", series: "boats", episode: "one" }, "harbour/series/boats/episodes/one"],
  ["a shot", { channel: "tide", series: "shore", episode: "close" }, "tide/scenes/shore/shots/close"],
])("of %s", async (_what, ref, unit) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "takes-unwritten-")));
  roots.push(root);
  mkdirSync(join(root, unit), { recursive: true });
  if (ref.channel === "tide") writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  const at = (path: string) => join(root, unit, path);
  const says = (path: string) => (existsSync(at(path)) ? readFileSync(at(path), "utf-8") : null);
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots), dispatcher: { dispatch: async () => [] },
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) }, review: new JournalReviewGate("key"), operatorKey: "key",
  });
  for (const files of [{ "script.md": "take 1", "first.md": "1" }, { "script.md": "take 2", "second.md": "2" }]) {
    const claimed = await svc.claim(ref, "review-chain", { stage: "upstream", rerun: true });
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); }
    if (claimed.ok) await svc.complete(ref, "review-chain", "upstream", { leaseId: claimed.value.leaseId!, outputs: Object.keys(files) });
  }
  refusing.type = "take-selected";
  const chosen = await svc.select(ref, "review-chain", "upstream", { attemptNumber: 1, principal: "operator" });
  expect(chosen.ok && chosen.value).toMatchObject({ status: "blocked", outputs: [] });
  expect(chosen.ok && chosen.value.reason).toContain("could not be written to the journal. Now the files in place are those of attempt 2; the selected take is still attempt 2");
  expect(["script.md", "first.md", "second.md"].map(says)).toEqual(["take 2", null, "2"]);
  refusing.type = "";
  expect((await svc.select(ref, "review-chain", "upstream", { attemptNumber: 1, principal: "operator" })).ok).toBe(true);
  expect(["script.md", "first.md", "second.md"].map(says)).toEqual(["take 1", "1", null]);
});

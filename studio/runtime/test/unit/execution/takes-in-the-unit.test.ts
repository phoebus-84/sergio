// A stage may write a file directly in its unit's folder, as the one that
// makes an episode's spec does (`episode-spec.json`): a take puts it back, and
// takes it away, as any other of its files (#435). And a selection that could
// not be finished says what is in the way, and whose files are in place.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const KEY = "operator-key-for-tests";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

type Ref = { channel: string; series: string; episode: string };
const UNITS: [what: string, ref: Ref, dir: string][] = [
  ["a series' episode", { channel: "harbour", series: "boats", episode: "one" }, "harbour/series/boats/episodes/one"],
  ["a film's shot", { channel: "tide", series: "shore", episode: "close" }, "tide/scenes/shore/shots/close"],
  ["a film's scene", { channel: "tide", series: "shore", episode: "_" }, "tide/scenes/shore"],
  ["a film", { channel: "tide", series: "_", episode: "_" }, "tide"],
];

async function studio(ref: Ref, unit: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "takes-in-unit-")));
  roots.push(root);
  for (const [, , dir] of UNITS) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  writeFileSync(join(root, "tide/scenes/shore/scene.yaml"), "title: Shore\n");
  const dir = join(root, unit);
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots), dispatcher: { dispatch: async () => [] },
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) }, review: new JournalReviewGate(KEY), operatorKey: KEY,
  });
  const write = (path: string, says: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), says); };
  const says = (path: string) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf-8") : null);
  /** An attempt of the stage that wrote these files, claimed and completed. */
  const attempt = async (files: Record<string, string>) => {
    const claimed = await svc.claim(ref, "review-chain", { stage: "upstream", principal: "agent", rerun: true });
    if (!claimed.ok || claimed.value.status !== "claimed") throw new Error(JSON.stringify(claimed));
    for (const [path, text] of Object.entries(files)) write(path, text);
    const done = await svc.complete(ref, "review-chain", "upstream", { leaseId: claimed.value.leaseId!, outputs: Object.keys(files), principal: "agent" });
    if (!done.ok || done.value.status !== "completed") throw new Error(JSON.stringify(done));
    return done.value;
  };
  const select = async (attemptNumber: number, principal: "operator" | "agent" = "agent") => {
    const done = await svc.select(ref, "review-chain", "upstream", { attemptNumber, principal });
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.value;
  };
  const upstream = async () => {
    const takes = await svc.takes(ref, "review-chain");
    if (!takes.ok) throw new Error(JSON.stringify(takes));
    return takes.value.stages.find((stage) => stage.stageId === "upstream")!;
  };
  return { root, dir, write, says, attempt, select, upstream };
}

describe.each(UNITS)("a file directly in the folder of %s", (_what, ref, unit) => {
  it("is put back by the take that has it, each time one is chosen", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    await s.attempt({ "script.md": "take 2" });
    for (const n of [1, 2, 1]) {
      expect(await s.select(n)).toMatchObject({ status: "selected", outputs: ["script.md"] });
      expect(s.says("script.md")).toBe(`take ${n}`);
      expect((await s.upstream()).drifted).toEqual([]);
    }
  });

  it("is gone once a take that does not have it is the stage's", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "notes.md": "only the first" });
    await s.attempt({ "script.md": "take 2" });
    expect([s.says("script.md"), s.says("notes.md")]).toEqual(["take 2", null]);
    expect((await s.select(1)).status).toBe("selected");
    expect([s.says("script.md"), s.says("notes.md")]).toEqual(["take 1", "only the first"]);
    expect((await s.select(2)).status).toBe("selected");
    expect([s.says("script.md"), s.says("notes.md")]).toEqual(["take 2", null]);
  });

  it("is put back over what a later attempt wrote, where a person chose the take", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    expect((await s.select(1, "operator")).status).toBe("selected");
    const beside = await s.attempt({ "script.md": "take 2" });
    expect(beside.reason).toContain("the operator's take, attempt 1, stays selected");
    expect(beside.reason).not.toContain("could not be put back");
    expect(s.says("script.md")).toBe("take 1");
  });
});


// A stage may write a file directly in its unit's folder, as the one that
// makes an episode's spec does (`episode-spec.json`): a take puts it back, and
// takes it away, as any other of its files (#435). And a selection that could
// not be finished says what is in the way, and whose files are in place.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedThrough, atTheDoors, looks } from "@studio/contracts/src/doors.mjs";
import { movesBeside } from "../../../../contracts/scripts/lib/moves-beside.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const KEY = "operator-key-for-tests";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

// Before the first look at a library: what answers them is kept for all. None is told of but where a test says.
let beside = "";
const moves = movesBeside(() => beside);
afterAll(() => moves.end());

interface Ref { channel: string; series: string; episode: string }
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

describe.each(UNITS.slice(0, 2))("a selection that could not be finished, in %s", (_what, ref, unit) => {
  const said = async (s: Awaited<ReturnType<typeof studio>>, n: number) => {
    const done = await s.select(n);
    expect(done.status).toBe("blocked");
    expect(done.reason).not.toContain(s.root);
    return done.reason!;
  };

  it("for a link that leads out names it, leaves the take there whole, and does not say to try again", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "text/scene.md": "scene 1" });
    await s.attempt({ "script.md": "take 2" });
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "takes-in-unit-outside-")));
    roots.push(outside);
    rmSync(join(s.dir, "text"), { recursive: true, force: true });
    symlinkSync(outside, join(s.dir, "text"));
    const reason = await said(s, 1);
    expect(reason).toMatch(/"text" escapes its unit through a symbolic link/);
    expect(reason).not.toContain("select it again");
    expect(reason).toContain("the files in place are those of attempt 2; the selected take is still attempt 2");
    expect(s.says("script.md")).toBe("take 2");
    // What was in the way gone, it is chosen.
    rmSync(join(s.dir, "text"));
    expect((await s.select(1)).status).toBe("selected");
    expect([s.says("script.md"), s.says("text/scene.md")]).toEqual(["take 1", "scene 1"]);
  });

  it.each([1, 2])("for a folder where a file of attempt %i goes, or is, names it and changes nothing", async (n) => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1", "one.md": "1" });
    await s.attempt({ "script.md": "take 2", "two.md": "2" });
    const at = n === 1 ? "one.md" : "two.md";
    rmSync(join(s.dir, at), { force: true });
    s.write(`${at}/mine.md`, "a person's");
    const reason = await said(s, 1);
    expect(reason).toContain(`a folder is at "${at}"`);
    expect(reason).not.toContain("select it again");
    expect([s.says("script.md"), s.says(`${at}/mine.md`)]).toEqual(["take 2", "a person's"]);
  });

  it("for a file where a folder goes names it and changes nothing", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "z/late.md": "late" });
    await s.attempt({ "a.md": "a 2" });
    rmSync(join(s.dir, "z"), { recursive: true, force: true });
    s.write("z", "a file where the folder goes");
    const reason = await said(s, 1);
    expect(reason).toContain(`a file is at "z", where the take has a folder`);
    expect(reason).not.toContain("select it again");
    expect(reason).toContain("the files in place are those of attempt 2");
    expect([s.says("a.md"), s.says("z")]).toEqual(["a 2", "a file where the folder goes"]);
    rmSync(join(s.dir, "z"));
    expect((await s.select(1)).status).toBe("selected");
  });

  it("whose file has as long a name as there can be is chosen as any other", async () => {
    const s = await studio(ref, unit);
    const long = `${"n".repeat(252)}.md`;
    await s.attempt({ [long]: "take 1" });
    await s.attempt({ [long]: "take 2" });
    expect((await s.select(1)).status).toBe("selected");
    expect(s.says(long)).toBe("take 1");
  });

  it.skipIf(process.getuid?.() === 0)("for a folder that cannot be written names it and changes nothing (skipped as root, who can write any)", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "shut/b.md": "b 1" });
    await s.attempt({ "a.md": "a 2", "shut/b.md": "b 2" });
    chmodSync(join(s.dir, "shut"), 0o555);
    try {
      const reason = await said(s, 1);
      expect(reason).toContain(`the folder of "shut/b.md" cannot be written`);
      expect(reason).not.toContain("select it again");
      expect(s.says("a.md")).toBe("a 2");
    } finally {
      chmodSync(join(s.dir, "shut"), 0o755);
    }
  });

  it("halfway says which files are of which take, and the takes show the selected one changed", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "a.md": "a 1", "same.md": "the same", "z.md": "z 1" });
    await s.attempt({ "a.md": "a 2", "b.md": "b 2", "same.md": "the same", "z.md": "z 2" });
    beside = s.root;
    const most = looks.most;
    try {
      looks.most = 2;
      // Others move things without end once the first file is in place.
      moves.when = () => s.says("a.md") === "a 1";
      moves.left = Infinity;
      const asked = () => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(s.root, () => s.select(1)));
      const { status, reason } = await asked();
      expect(status).toBe("blocked");
      expect(reason).toContain("the files in place are not all of one take: of attempt 2, b.md, z.md; of attempt 1, a.md; the selected take is still attempt 2");
      expect(reason).toContain("select it again to finish");
      expect(await s.upstream()).toMatchObject({ selected: { attemptNumber: 2 }, drifted: ["a.md"] });
      moves.left = 0;
      expect((await asked()).status).toBe("selected");
      expect((await s.upstream()).drifted).toEqual([]);
    } finally {
      looks.most = most;
      moves.left = 0;
      moves.when = () => true;
    }
  });

  it("for what is moved beside it says to select it again, which finishes it", async () => {
    const s = await studio(ref, unit);
    await s.attempt({ "script.md": "take 1" });
    await s.attempt({ "script.md": "take 2" });
    beside = s.root;
    const most = looks.most;
    try {
      looks.most = 2;
      moves.left = Infinity;
      const asked = (n: number) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(s.root, () => s.select(n)));
      const refused = await asked(1);
      expect(refused.status).toBe("blocked");
      expect(refused.reason).toContain("select it again to finish");
      expect(refused.reason).toContain("the files in place are those of attempt 2");
      moves.left = 0;
      expect((await asked(1)).status).toBe("selected");
      expect(s.says("script.md")).toBe("take 1");
    } finally {
      looks.most = most;
      moves.left = 0;
    }
  });
});

describe("a file of a take at the name where a render keeps its folders (ADR-0117)", () => {
  it("is refused to the agent before any other file of the take is replaced; a person puts it there", async () => {
    const [, ref, unit] = UNITS[0]!;
    const FIRST = ".a.md"; // put in place before the other, by its name
    const s = await studio(ref, unit);
    await s.attempt({ [FIRST]: "take 1", ".cache/remotion": "a file" });
    await s.attempt({ [FIRST]: "take 2" });
    const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test" }, () => atTheDoors(s.root, () => s.select(1, by === "agent" ? "agent" : "operator")));
    const refused = await as("agent").then((value) => JSON.stringify(value), (error: Error) => error.message);
    expect(refused).toMatch(/\.cache\/remotion/);
    expect([s.says(FIRST), s.says(".cache/remotion")]).toEqual(["take 2", null]);
    expect((await as("human")).status).toBe("selected");
    expect([s.says(FIRST), s.says(".cache/remotion")]).toEqual(["take 1", "a file"]);
  });
});

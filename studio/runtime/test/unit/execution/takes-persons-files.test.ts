// A stage's outputs are never a person's files, nor the engine's records: a
// completion that names one is refused, and a take that names one, recorded
// before this was so, is put in place and replaced around it, whoever asks.
// Which files they are is the doors' one table (contracts guarded-names.mjs).

import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJournalEvent, parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { buildTakeSelection, candidatePath } from "@studio/contracts/src/takes.mjs";
import { freeSpace } from "@studio/contracts/src/unit-space.mjs";
import { parse } from "yaml";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const KEY = "operator-key-for-tests";
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

type Ref = { channel: string; series: string; episode: string };
const EPISODE: Ref = { channel: "harbour", series: "boats", episode: "one" };
const SHOT: Ref = { channel: "tide", series: "shore", episode: "close" };
const SCENE: Ref = { channel: "tide", series: "shore", episode: "_" };
const FILM: Ref = { channel: "tide", series: "_", episode: "_" };
const DIRS = new Map([[EPISODE, "harbour/series/boats/episodes/one"], [SHOT, "tide/scenes/shore/shots/close"], [SCENE, "tide/scenes/shore"], [FILM, "tide"]]);

/** Each row of the table that a unit can hold: what it is, the unit, the file. */
const ROWS: [what: string, ref: Ref, file: string][] = [
  ["a review thread", EPISODE, "reviews/t1.json"],
  ["a shot's review thread", SHOT, "reviews/t1.json"],
  ["a film's review thread", FILM, "reviews/t1.json"],
  ["a thread of a unit inside", FILM, "scenes/shore/shots/close/reviews/t1.json"],
  ["an episode's settings", EPISODE, "settings.yaml"],
  ["a film's settings", FILM, "settings.yaml"],
  ["the settings of a folder set aside", EPISODE, "notes/settings.yaml"],
  ["what makes a film one", FILM, "film.yaml"],
  ["a scene's settings", SCENE, "settings.yaml"],
  ["a shot's settings", SHOT, "settings.yaml"],
  ["what a scene is", SCENE, "scene.yaml"],
  ["what a shot is", SHOT, "shot.yaml"],
  ["what a scene is, to its film", FILM, "scenes/shore/scene.yaml"],
  ["what an episode is", EPISODE, "episode.json"],
  ["an episode's identity", EPISODE, "episode.yaml"],
  ["what an episode's folder says of it", EPISODE, ".workspace/metadata.json"],
  ["what an episode's folder is", EPISODE, ".workspace/contract.json"],
  ["what a scene's folder says of it", SCENE, ".workspace/metadata.json"],
  ["what a film's folder says of it", FILM, ".workspace/metadata.json"],
  ["where an episode's threads were once", EPISODE, "reviews/threads.jsonl"],
  ["a shot's manifest, spelled otherwise", SHOT, "Shot.YAML"],
  ["the pipeline an episode names", EPISODE, "pipeline.yaml"],
  ["the pipeline a shot names", SHOT, "pipeline.yaml"],
  ["the pipeline a scene names", SCENE, "pipeline.yaml"],
  ["the pipeline a film names", FILM, "pipeline.yaml"],
  ["a cut's record", SHOT, "artifacts/cut-record.json"],
  ["an episode's cut's record", EPISODE, "artifacts/cut-record.json"],
  ["the lock of a cut's writers", EPISODE, "artifacts/cut.json.lock"],
  ["a piece of a cut's renders", EPISODE, ".cache/media/cut-pieces/a.mp4"],
  ["a reference picture's record", EPISODE, "references/ferry.reference.json"],
  ["the record of a session", EPISODE, "journal/agent-session.jsonl"],
  ["a sheet's review", EPISODE, "artifacts/layout-sheet/review.json"],
  ["a kept version", EPISODE, ".revisions/notes.md/a"],
  ["a lock", EPISODE, ".locks/x.lock"],
  ["a turn", EPISODE, "journal/turns/t.json"],
  ["a step", EPISODE, "journal/steps/s.json"],
  ["a light copy", EPISODE, ".cache/media/m.json"],
  ["a cut kept", SHOT, ".cut/history/1.json"],
  ["what a section was made from", EPISODE, ".cut/sections/s.json"],
  ["a render's cache", EPISODE, ".cache/remotion/segments/s.json"],
  ["what a tool is making", EPISODE, ".making/x/y.json"],
  ["a request's key", EPISODE, ".requests/k.json"],
  ["a reference's snapshot", EPISODE, "reviews/references/r/proposal.json"],
];

/** `says` as `path` can hold it: a document that is JSON is held to being so. */
const held = (path: string, says: string) => (path.toLowerCase().endsWith(".json") ? JSON.stringify(says) : says);

async function studio(ref: Ref, { key = KEY as string | null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "takes-persons-")));
  roots.push(root);
  const put = (file: string, says: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), says); };
  for (const dir of DIRS.values()) mkdirSync(join(root, dir, "artifacts"), { recursive: true });
  put("tide/film.yaml", "title: Tide\n");
  put("tide/scenes/shore/scene.yaml", "title: Shore\n");
  const dir = join(root, DIRS.get(ref)!);
  const pipelines = await reviewChainPipeline(roots);
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: pipelines, dispatcher: { dispatch: async () => [] }, budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
    review: new JournalReviewGate(key), operatorKey: key,
  });
  const file = (path: string) => join(dir, path);
  const write = (path: string, says: string) => { mkdirSync(dirname(file(path)), { recursive: true }); writeFileSync(file(path), says); };
  const says = (path: string) => (existsSync(file(path)) ? readFileSync(file(path), "utf-8") : null);
  const events = () => parseJournal(readFileSync(file(JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
  const last = (type: string) => events().filter((event) => event.type === type).at(-1)?.data as { left?: string[]; outputs?: string[]; digests?: { path: string }[]; binding?: { outputs: { path: string }[] } } | undefined;
  /** An attempt that completed with these files, as one was recorded before this was so. */
  let attempts = 0;
  const before = async (files: Record<string, string>, number?: number) => {
    const n = (attempts = number ?? attempts + 1);
    const common = { stageId: "upstream", leaseId: `old-${n}`, attemptNumber: n };
    for (const [path, text] of Object.entries(files)) { write(path, text); write(candidatePath("upstream", n, path), text); }
    const digests = Object.entries(files).map(([path, text]) => ({ path, sha256: createHash("sha256").update(text).digest("hex") }));
    await appendJournalEvent(dir, { type: "stage-leased", actor: "runtime", episode: ref, data: { ...common, ttlMs: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(), holder: "old" } });
    await appendJournalEvent(dir, { type: "stage-started", actor: "runtime", episode: ref, data: common });
    await appendJournalEvent(dir, { type: "stage-completed", actor: "runtime", episode: ref, data: { ...common, outputs: Object.keys(files), digests } });
  };
  /** The stage claimed and completed anew, by a person or the agent. */
  const complete = async (principal: "operator" | "agent", outputs: string[]) => {
    const claimed = await svc.claim(ref, "review-chain", { stage: "upstream", principal, rerun: true });
    if (!claimed.ok || claimed.value.status !== "claimed") throw new Error(JSON.stringify(claimed));
    const done = await svc.complete(ref, "review-chain", "upstream", { leaseId: claimed.value.leaseId!, outputs, principal });
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.value;
  };
  const select = async (attemptNumber: number, principal: "operator" | "agent" = "operator") => {
    const done = await svc.select(ref, "review-chain", "upstream", { attemptNumber, principal });
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.value;
  };
  return { root, dir, svc, write, says, events, last, before, complete, select };
}

describe.each(ROWS)("%s", (_what, ref, path) => {
  it.each(["agent", "operator"] as const)("is no output of a stage, whoever completes it: %s", async (principal) => {
    const s = await studio(ref);
    s.write("artifacts/upstream.md", "a take");
    s.write(path, held(path, "as it was"));
    const done = await s.complete(principal, ["artifacts/upstream.md", path]);
    expect(done).toMatchObject({ status: "failed", outputs: [] });
    expect(done.reason).toContain(path);
    expect(done.reason).toMatch(/a person's|the engine's/);
    expect(s.says(path)).toBe(held(path, "as it was"));
    expect(existsSync(join(s.dir, "attempts", "upstream", "1"))).toBe(false);
  });

  it("is left as it is by a take that names it from before, replaced, chosen or put back", async () => {
    const s = await studio(ref);
    await s.before({ "artifacts/upstream.md": "take 1", [path]: held(path, "first") });
    const since = held(path, "a person's since");
    s.write(path, since);
    // The stage made again without it.
    s.write("artifacts/upstream.md", "take 2");
    const again = await s.complete("operator", ["artifacts/upstream.md"]);
    expect(again.status).toBe("completed");
    expect(s.says(path)).toBe(since);
    expect(again.reason).toContain(path);
    expect(s.last("stage-completed")!.left).toEqual([path]);
    // The first take chosen, and the second again.
    const first = await s.select(1);
    expect(first.status).toBe("selected");
    expect([s.says("artifacts/upstream.md"), s.says(path)]).toEqual(["take 1", since]);
    expect(first.reason).toContain(path);
    expect(first.outputs).toEqual(["artifacts/upstream.md"]);
    expect(s.last("take-selected")).toMatchObject({ left: [path], binding: { outputs: [{ path: "artifacts/upstream.md" }] } });
    const second = await s.select(2);
    expect(second.status).toBe("selected");
    expect([s.says("artifacts/upstream.md"), s.says(path)]).toEqual(["take 2", since]);
    // Not there, it is not made either.
    rmSync(join(s.dir, path));
    if (path === "film.yaml") return; // with no film there is no such unit
    expect((await s.select(1)).status).toBe("selected");
    expect(s.says(path)).toBeNull();
  });
});

describe("a unit kept elsewhere, through a link its owner made (ADR-0097)", () => {
  // Each: what is linked, by its place in the library, the unit asked, and its manifests.
  const LINKED: [what: string, link: string, ref: Ref, manifests: string[]][] = [
    ["a film", "tide", FILM, ["film.yaml", "pipeline.yaml", ".workspace/metadata.json", "scenes/shore/scene.yaml", "scenes/shore/shots/close/shot.yaml"]],
    ["a scene whose film is", "tide", SCENE, ["scene.yaml", "pipeline.yaml", ".workspace/metadata.json"]],
    ["a shot whose film is", "tide", SHOT, ["shot.yaml", "pipeline.yaml"]],
    ["a scene", "tide/scenes/shore", SCENE, ["scene.yaml", "pipeline.yaml", ".workspace/metadata.json", "shots/close/shot.yaml"]],
    ["a shot", "tide/scenes/shore/shots/close", SHOT, ["shot.yaml", "pipeline.yaml"]],
    ["a shot in a folder of shots that is", "tide/scenes/shore/shots", SHOT, ["shot.yaml", "pipeline.yaml"]],
    ["an episode", "harbour/series/boats/episodes/one", EPISODE, ["episode.json", "episode.yaml", "pipeline.yaml", ".workspace/contract.json", "reviews/threads.jsonl"]],
    ["an episode whose series is", "harbour/series/boats", EPISODE, ["episode.json", "pipeline.yaml"]],
    ["an episode whose channel is", "harbour", EPISODE, ["episode.json", "pipeline.yaml"]],
  ];
  const away = (s: Awaited<ReturnType<typeof studio>>, link: string, inside: boolean) => {
    const to = inside ? join(s.root, "_elsewhere") : realpathSync(mkdtempSync(join(tmpdir(), "takes-elsewhere-")));
    if (!inside) roots.push(to);
    mkdirSync(to, { recursive: true });
    renameSync(join(s.root, link), join(to, "kept"));
    symlinkSync(join(to, "kept"), join(s.root, link));
  };
  describe.each([["out of the library", false], ["inside it", true]])("%s", (_where, inside) => {
    it.each(LINKED)("%s: no manifest is a stage's, nor touched by a take that names it", async (_what, link, ref, manifests) => {
      const s = await studio(ref);
      for (const path of manifests) if (s.says(path) === null) s.write(path, held(path, "as it was"));
      away(s, link, inside);
      const was = manifests.map(s.says);
      s.write("artifacts/upstream.md", "a take");
      const done = await s.complete("agent", ["artifacts/upstream.md", ...manifests]);
      expect(done.status).toBe("failed");
      expect(manifests.filter((path) => !done.reason!.includes(`"${path}"`))).toEqual([]);
      expect(manifests.map(s.says)).toEqual(was);
      const all = Object.fromEntries(manifests.map((path) => [path, held(path, "the stage's")]));
      await s.before({ "artifacts/upstream.md": "take", ...all }, 2);
      manifests.forEach((path, i) => { s.write(path, was[i]!); });
      s.write("artifacts/upstream.md", "take 2");
      const again = await s.complete("operator", ["artifacts/upstream.md"]);
      expect([again.status, manifests.map(s.says)]).toEqual(["completed", was]);
      expect([(await s.select(2)).status, manifests.map(s.says)]).toEqual(["selected", was]);
      expect(s.says("artifacts/upstream.md")).toBe("take");
    });
  });

  it.each([["a scene's manifest", SCENE, "scene.yaml"], ["a folder of what a scene is", SCENE, ".workspace/metadata.json"], ["an episode's", EPISODE, "episode.json"]] as const)("what %s is itself a link to is held as it", async (_what, ref, manifest) => {
    const s = await studio(ref);
    s.write("artifacts/upstream.md", "a take");
    s.write("artifacts/really.json", held("x.json", "as it was"));
    mkdirSync(dirname(join(s.dir, manifest)), { recursive: true });
    rmSync(join(s.dir, manifest), { force: true });
    symlinkSync(join(s.dir, "artifacts/really.json"), join(s.dir, manifest));
    const done = await s.complete("agent", ["artifacts/upstream.md", "artifacts/really.json"]);
    expect([done.status, done.reason?.includes("artifacts/really.json")]).toEqual(["failed", true]);
  });
});

describe("a take with a thread in it, from before", () => {
  const THREAD = "reviews/t1.json";
  it("is said once to have left a thread that the take before it has too", async () => {
    const s = await studio(EPISODE);
    await s.before({ "artifacts/upstream.md": "take 1", [THREAD]: held(THREAD, "one") });
    await s.before({ "artifacts/upstream.md": "take 2", [THREAD]: held(THREAD, "two") });
    const first = await s.select(1);
    expect(first.reason!.split(THREAD)).toHaveLength(2);
    expect(s.last("take-selected")!.left).toEqual([THREAD]);
    expect([s.says("artifacts/upstream.md"), s.says(THREAD)]).toEqual(["take 1", held(THREAD, "two")]);
  });

  it("is kept by its copy, which is no thread, and stays out of the way of what a person says since", async () => {
    const s = await studio(EPISODE);
    await s.before({ "artifacts/upstream.md": "take 1", [THREAD]: "first words" });
    s.write(THREAD, "first words, and a person's answer");
    // Beside a take a person locked, an attempt is kept and the locked one put back.
    expect((await s.select(1)).status).toBe("selected");
    s.write("artifacts/upstream.md", "take 2");
    const beside = await s.complete("agent", ["artifacts/upstream.md"]);
    expect(beside.reason).toContain("stays selected");
    expect([s.says("artifacts/upstream.md"), s.says(THREAD)]).toEqual(["take 1", "first words, and a person's answer"]);
    // A claim given back, and space freed.
    const claimed = await s.svc.claim(EPISODE, "review-chain", { stage: "upstream", principal: "operator", rerun: true });
    if (!claimed.ok) throw new Error("not claimed");
    await s.svc.complete(EPISODE, "review-chain", "upstream", { leaseId: claimed.value.leaseId!, released: true, principal: "operator" });
    await freeSpace(s.root, EPISODE, { dryRun: false, previews: true }, { origin: "human", parseYaml: (text: string) => parse(text) });
    expect(s.says(THREAD)).toBe("first words, and a person's answer");
    expect(s.says(candidatePath("upstream", 1, THREAD))).toBe("first words");
  });

  it("is left where a person had chosen the take before, and it is put back beside a new attempt", async () => {
    const s = await studio(EPISODE);
    const files = { "artifacts/upstream.md": "take 1", [THREAD]: held(THREAD, "first words") };
    await s.before(files);
    const outputs = Object.entries(files).map(([path, text]) => ({ path, sha256: createHash("sha256").update(text).digest("hex") }));
    const record = signReceipt(buildTakeSelection({ stageId: "upstream", origin: "human", actor: "runtime", attemptNumber: 1, leaseId: "old-1", outputs, episode: "harbour/boats/one", previous: null }), KEY);
    await appendJournalEvent(s.dir, { type: "take-selected", actor: "runtime", episode: EPISODE, data: { ...record } });
    s.write(THREAD, held(THREAD, "a person's answer"));
    s.write("artifacts/upstream.md", "take 2");
    const beside = await s.complete("operator", ["artifacts/upstream.md"]);
    expect(beside.reason).toContain("stays selected");
    expect(beside.reason).toContain(THREAD);
    expect([s.says("artifacts/upstream.md"), s.says(THREAD)]).toEqual(["take 1", held(THREAD, "a person's answer")]);
  });

  it("is not chosen when it holds nothing else", async () => {
    const s = await studio(EPISODE);
    await s.before({ [THREAD]: "first words" });
    s.write(THREAD, "a person's");
    s.write("artifacts/upstream.md", "take 2");
    await s.complete("operator", ["artifacts/upstream.md"]);
    const chosen = await s.select(1);
    expect(chosen.status).toBe("blocked");
    expect(chosen.reason).toContain(THREAD);
    expect([s.says("artifacts/upstream.md"), s.says(THREAD)]).toEqual(["take 2", "a person's"]);
  });
});

describe("what a stage names", () => {
  it("a folder that holds one is taken without it, and the file is not kept with the take", async () => {
    const s = await studio(SHOT);
    s.write("artifacts/upstream.md", "a take");
    s.write("artifacts/cut-record.json", "{}");
    const done = await s.complete("agent", ["artifacts"]);
    expect(done.status).toBe("completed");
    expect(s.last("stage-completed")!.digests!.map(({ path }) => path)).toEqual(["artifacts/upstream.md"]);
    expect(s.last("stage-completed")!.left).toEqual(["artifacts/cut-record.json"]);
    expect(existsSync(join(s.dir, candidatePath("upstream", 1, "artifacts/cut-record.json")))).toBe(false);
  });

  it("a folder with nothing else in it, or one that is the engine's, is refused", async () => {
    const s = await studio(EPISODE);
    s.write("reviews/t1.json", "{}");
    s.write(".cache/media/m.json", "{}");
    for (const folder of ["reviews", ".cache/media"]) {
      const done = await s.complete("agent", [folder]);
      expect([done.status, /a person's|the engine's/.test(done.reason ?? "")], folder).toEqual(["failed", true]);
    }
  });

  it.each(["artifacts/line.json", "way/t1.json", "Reviews/T2.JSON", "mine/set.yaml"])("one reached by a link, or by another spelling of its name: %s", async (path) => {
    const s = await studio(EPISODE);
    s.write("artifacts/upstream.md", "a take");
    s.write("reviews/t1.json", "{}");
    s.write("Reviews/T2.JSON", "{}");
    s.write("mine/set.yaml", "budget: none");
    symlinkSync(join(s.dir, "reviews/t1.json"), join(s.dir, "artifacts/line.json"));
    symlinkSync(join(s.dir, "reviews"), join(s.dir, "way"));
    symlinkSync(join(s.dir, "mine/set.yaml"), join(s.dir, "settings.yaml"));
    const done = await s.complete("agent", ["artifacts/upstream.md", path]);
    expect([done.status, /a person's|the engine's/.test(done.reason ?? "")]).toEqual(["failed", true]);
  });

  it.each([
    ["an episode", EPISODE, ["artifacts/episode.json", "artifacts/pipeline.yaml", "notes/.workspace/metadata.json"]],
    // In folders that are no scenes', nor shots'.
    ["a film", FILM, ["places/shore/scene.yaml", "places/shore/pipeline.yaml", "scenes/shore/drafts/close/shot.yaml", "scenes/shore/drafts/close/pipeline.yaml", "places/shore/shots/close/shot.yaml"]],
  ])("a file of the same name that is no unit's is a stage's, in %s", async (_what, ref, files) => {
    const s = await studio(ref);
    for (const n of [1, 2]) {
      for (const file of files) s.write(file, held(file, `take ${n}`));
      s.write("artifacts/upstream.md", `take ${n}`);
      expect(await s.complete("agent", ["artifacts/upstream.md", ...files])).toMatchObject({ status: "completed" });
    }
    expect((await s.select(1)).status).toBe("selected");
    expect(files.map(s.says)).toEqual(files.map((file) => held(file, "take 1")));
  });

  it("a stage of the usual files completes, and is chosen, with nothing said of any left", async () => {
    const s = await studio(EPISODE);
    for (const n of [1, 2]) { s.write("artifacts/upstream.md", `take ${n}`); expect(await s.complete("agent", ["artifacts/upstream.md"])).not.toHaveProperty("reason"); }
    expect(await s.select(1)).not.toHaveProperty("reason");
    for (const event of s.events()) expect(event.data).not.toHaveProperty("left");
  });

  const GOLD = "output/gold.mp4";
  /** An episode whose first take holds a render that a golden reference of its series names. */
  const withGold = async () => {
    const s = await studio(EPISODE);
    s.write("artifacts/upstream.md", "take 1");
    s.write(GOLD, "gold 1");
    s.write("../../templates/look/references/r.json", JSON.stringify({ episodeRef: { episode: "one" }, render: { path: GOLD } }));
    expect((await s.complete("operator", ["artifacts/upstream.md", GOLD])).status).toBe("completed");
    return s;
  };
  const both = (s: Awaited<ReturnType<typeof withGold>>) => [s.says("artifacts/upstream.md"), s.says(GOLD)];

  it.each(["agent", "operator"] as const)("a golden render of the take a person chose is put back over what the stage wrote again: %s", async (principal) => {
    const s = await withGold();
    expect((await s.select(1)).status).toBe("selected");
    s.write("artifacts/upstream.md", "take 2");
    s.write(GOLD, "gold 2");
    const beside = await s.complete(principal, ["artifacts/upstream.md", GOLD]);
    expect(beside.reason).toContain("the operator's take, attempt 1, stays selected");
    expect(both(s)).toEqual(["take 1", "gold 1"]);
    expect(beside.reason).not.toContain(GOLD);
    const takes = await s.svc.takes(EPISODE, "review-chain");
    const upstream = takes.ok && takes.value.stages.find((stage) => stage.stageId === "upstream");
    expect(upstream && upstream.drift).toEqual([]);
  });

  it("a take chosen brings back all of its files, a golden render with them, and nothing is said to be left", async () => {
    const s = await withGold();
    s.write("artifacts/upstream.md", "take 2");
    s.write(GOLD, "gold 2");
    await s.complete("operator", ["artifacts/upstream.md", GOLD]);
    for (const [attempt, files] of [[1, ["take 1", "gold 1"]], [2, ["take 2", "gold 2"]], [1, ["take 1", "gold 1"]]] as const) {
      const chosen = await s.select(attempt);
      expect(chosen).toMatchObject({ status: "selected", outputs: ["artifacts/upstream.md", GOLD] });
      expect(chosen).not.toHaveProperty("reason");
      expect(both(s)).toEqual(files);
      expect(s.last("take-selected")).not.toHaveProperty("left");
    }
    // Other bytes there, or none: the take's own are put back.
    s.write(GOLD, "other bytes");
    await s.select(1);
    expect(both(s)).toEqual(["take 1", "gold 1"]);
    rmSync(join(s.dir, GOLD));
    await s.select(1);
    expect(both(s)).toEqual(["take 1", "gold 1"]);
  });

  it("a golden render that another take does not have is not taken away, and is called what it is", async () => {
    const s = await withGold();
    s.write("artifacts/upstream.md", "take 2");
    s.write("output/new.mp4", "new");
    const again = await s.complete("operator", ["artifacts/upstream.md", "output/new.mp4"]);
    const words = (reason: string | undefined) => {
      expect(reason).toContain(GOLD);
      expect(reason).toContain("golden reference");
      expect(reason).not.toMatch(/a person's file|a record of the engine's/);
    };
    words(again.reason);
    expect(s.last("stage-completed")!.left).toEqual([GOLD]);
    expect(s.says(GOLD)).toBe("gold 1");
    await s.select(1);
    const second = await s.select(2);
    words(second.reason);
    expect(s.last("take-selected")!.left).toEqual([GOLD]);
    expect([s.says(GOLD), s.says("output/new.mp4")]).toEqual(["gold 1", "new"]);
  });
});

describe.each([["an episode", EPISODE], ["a shot", SHOT]] as const)("the cut of %s, once the engine keeps a record of it", (_what, ref) => {
  const cut = JSON.stringify({ tracks: [] });
  it.each(["agent", "operator"] as const)("is not taken away for a take without it that is chosen: %s", async (principal) => {
    const s = await studio(ref);
    await s.before({ "artifacts/upstream.md": "one" });
    await s.before({ "artifacts/upstream.md": "two", "artifacts/cut.json": cut });
    // With no record it is a file as another, and goes with its take.
    await s.select(1, principal);
    expect(s.says("artifacts/cut.json")).toBeNull();
    await s.select(2, principal);
    expect(s.says("artifacts/cut.json")).toBe(cut);
    for (const kept of ["artifacts/cut-record.json", ".cut/history/index.json"]) {
      s.write(kept, "{}");
      const chosen = await s.select(1, principal);
      expect([chosen.reason, s.last("take-selected")!.left, s.says("artifacts/upstream.md"), s.says("artifacts/cut.json")], kept).toEqual([expect.stringMatching(/artifacts\/cut\.json was left as it is: a cut that the engine keeps a record of/), ["artifacts/cut.json"], "one", cut]);
      await s.select(2, principal);
      rmSync(join(s.dir, kept));
    }
  });

  it.each(["agent", "operator"] as const)("nor for one completed without it, and a stage that makes one makes it still: %s", async (principal) => {
    const s = await studio(ref);
    await s.before({ "artifacts/upstream.md": "two", "artifacts/cut.json": cut });
    s.write("artifacts/cut-record.json", "{}");
    s.write("artifacts/upstream.md", "three");
    const done = await s.complete(principal, ["artifacts/upstream.md"]);
    expect([done.reason, s.last("stage-completed")!.left, s.says("artifacts/cut.json")]).toEqual([expect.stringMatching(/artifacts\/cut\.json was left as it is/), ["artifacts/cut.json"], cut]);
    // A stage that makes one makes it still.
    s.write("artifacts/cut.json", JSON.stringify({ tracks: [], more: true }));
    const made = await s.complete(principal, ["artifacts/upstream.md", "artifacts/cut.json"]);
    expect([made.status, s.last("stage-completed")!.left]).toEqual(["completed", undefined]);
  });
});

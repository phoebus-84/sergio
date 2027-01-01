// A unit whose "who decides" is changed while it is under way (ADR-0135):
// what a guided pipeline left in the journal, read by the automatic one the
// unit runs now, and by the guided one when it goes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import type { GateReview } from "@studio/contracts/src/gate-review.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { pipelineOf } from "../../../src/pipeline/declared.js";
import { FileSystemPipelineLoader } from "../../../src/pipeline/fs-loader.js";
import { resolvePipeline } from "../../../src/pipeline/resolver.js";
import type { Principal } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const BUILTIN = fileURLToPath(new URL("../../../../pipelines/pipelines", import.meta.url));
const KEY = "operator-key-for-tests";
const roots: string[] = [];
// What a person signs is dated by the clock: each decision here is a second after the one before it.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-10T10:00:00.000Z") }); });
afterEach(() => { vi.useRealTimers(); });
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const FILM = { channel: "a-film", series: "_", episode: "_" };
const SCENE = { channel: "a-film", series: "010-one", episode: "_" };
const SHOT = { channel: "a-film", series: "010-one", episode: "010-a" };

interface Level {
  ref: typeof FILM; guided: string; auto: string;
  /** What is done first, and asks nobody in either. */
  before: [stage: string, file: string][];
  /** The stage a person reviews in the guided pipeline, and the one built on it. */
  stage: string; file: string; next: string;
}
const LEVELS: [string, Level][] = [
  ["a film", { ref: FILM, guided: "film-project", auto: "film-project-auto", before: [], stage: "development", file: "treatment.md", next: "screenplay" }],
  ["a scene", { ref: SCENE, guided: "film-scene", auto: "film-scene-auto", before: [], stage: "direction", file: "scene-direction.md", next: "shots" }],
  ["a shot", { ref: SHOT, guided: "film-shot", auto: "film-shot-auto", before: [["plan", "shot-plan.md"]], stage: "media", file: "shot-takes.json", next: "cut" }],
  ["a scene by pipelines of the library's own", { ref: SCENE, guided: "own-asks", auto: "own-asks-nobody", before: [], stage: "words", file: "words.md", next: "picture" }],
];

/** A cut, which a completion reads as one. */
const CUT = {
  apiVersion: "studio.video/v1alpha1", kind: "CutTimeline", revision: 1,
  format: { width: 160, height: 90, fps: 24 },
  tracks: [{ id: "v1", kind: "video", clips: [{ id: "a", source: { color: "#000000" }, at: 0, duration: 24 }] }],
};
const OWN = (id: string, review: string) => `pipeline:
  id: ${id}
  version: "1.0.0"
  stages:
    - { id: words, name: Words, type: editorial, outputs: [{ contract: words.md, version: "1.0.0" }], gates: { autopilot: true, review: ${review}, retry_on_failure: 0 }, depends_on: [] }
    - { id: picture, name: Picture, type: editorial, outputs: [{ contract: picture.md, version: "1.0.0" }], gates: { autopilot: true, review: none, retry_on_failure: 0 }, depends_on: [words] }
`;

async function unit(level: Level, { key = KEY as string | null, manifests = {} as Record<string, string>, isPipelineNamed = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "who-decides-"));
  roots.push(root);
  const { ref } = level;
  await mkdir(join(root, "a-film"));
  await writeFile(join(root, "a-film", "film.yaml"), "title: A film\n");
  const dir = episodePath(root, ref.channel, ref.series, ref.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await mkdir(join(root, "pipelines"));
  await writeFile(join(root, "pipelines", "own-asks.yaml"), OWN("own-asks", "human"));
  await writeFile(join(root, "pipelines", "own-asks-nobody.yaml"), OWN("own-asks-nobody", "none"));
  await writeFile(join(root, "pipelines", "spec-asks.yaml"), OWN("spec-asks", "human").replaceAll("words", "spec"));
  await writeFile(join(root, "pipelines", "spec-asks-nobody.yaml"), OWN("spec-asks-nobody", "none").replaceAll("words", "spec"));
  await writeFile(join(root, "pipelines", "own-asks-the-agent.yaml"), OWN("own-asks-the-agent", "skill"));

  for (const [file, text] of Object.entries(manifests)) {
    await mkdir(dirname(join(root, "a-film", file)), { recursive: true });
    await writeFile(join(root, "a-film", file), text);
  }

  const serviceWith = (operatorKey: string | null) => new ExecutionService({
    libraryRoot: root, builtinPipelines: BUILTIN, isPipelineNamed, operatorKey, review: new JournalReviewGate(operatorKey),
    budget: { maySpend: async () => ok({ reserveId: "none", estimatedCost: 0 }) },
  });
  const service = serviceWith(key);
  const set = (pipeline: string) => writeFile(join(dir, "pipeline.yaml"), `pipeline: ${pipeline}\n`);
  await set(level.guided);
  const runs = () => pipelineOf(root, ref);
  const status = async (principal: Principal = "agent", pipeline = runs()) => {
    const answer = await service.status(ref, pipeline, { principal });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  };
  const report = async (stageId: string, principal: Principal = "agent", pipeline = runs()) =>
    (await status(principal, pipeline)).stages.find((stage) => stage.stageId === stageId)!;
  const claim = async (stage: string, opts: { rerun?: boolean; principal?: Principal; dryRun?: boolean } = {}, pipeline = runs()) => {
    const answer = await service.claim(ref, pipeline, { stage, ...opts });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  };
  const perform = async (stage: string, file: string, text: string, opts: { rerun?: boolean } = {}) => {
    const claimed = await claim(stage, { principal: "operator", ...opts });
    expect(claimed.status, claimed.reason).toBe("claimed");
    await writeFile(join(dir, "artifacts", file), file === "cut.json" ? JSON.stringify({ ...CUT, unit: ref, metadata: { text } }) : file.endsWith(".json") ? JSON.stringify({ text }) : text);
    const done = await service.complete(ref, runs(), stage, { leaseId: claimed.leaseId!, outputs: [`artifacts/${file}`], principal: "operator" });
    if (!done.ok) throw new Error(done.error.message);
    expect(["completed", "awaiting_review"], done.value.reason).toContain(done.value.status);
    return done.value;
  };
  const decide = async (decision: "approved" | "rejected" | "requested", principal: Principal = "operator", note = "too slow", stage = level.stage) => {
    vi.setSystemTime(Date.now() + 1000);
    const answer = await service.review(ref, runs(), stage, { decision, principal, ...(decision === "rejected" ? { note } : {}) });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  };
  const select = async (attemptNumber: number, principal: Principal) => {
    const answer = await service.select(ref, runs(), level.stage, { attemptNumber, principal });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  };
  const journal = () => readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8");
  const lines = async () => parseJournal(await journal());
  const append = (line: object) => appendFile(join(dir, JOURNAL_RELATIVE_PATH), `${JSON.stringify(line)}\n`);
  for (const [stage, file] of level.before) await perform(stage, file, "planned");
  await perform(level.stage, level.file, "the first");
  return { root, dir, runs, service, serviceWith, set, status, report, claim, perform, decide, select, journal, lines, append };
}

/** The stage after it can be taken, and every reader says the same of it. */
async function goesOn(u: Awaited<ReturnType<typeof unit>>, level: Level) {
  const stage = await u.report(level.stage);
  expect(stage).toMatchObject({ state: "completed", acceptance: { by: "nobody" } });
  expect(stage.stateReason).toBeUndefined();
  expect(await u.report(level.next)).toMatchObject({ state: "runnable" });
  expect(await u.claim(level.next, { dryRun: true })).toMatchObject({ status: "would-run" });
}
/** The stage after it is held by the rejection, and the status says why and what frees it. */
async function isHeld(u: Awaited<ReturnType<typeof unit>>, level: Level, says: RegExp = /was rejected: too slow.*until it is run again \(a rerun\) and gives something else/) {
  for (const principal of ["agent", "operator"] as const) {
    expect(await u.report(level.stage, principal)).toMatchObject({ state: "completed", stateReasonCode: "review", stateReason: expect.stringMatching(says) });
    expect(await u.report(level.next, principal)).toMatchObject({ state: "blocked", stateReasonCode: "review", stateReason: expect.stringMatching(says) });
    expect(await u.claim(level.next, { principal })).toMatchObject({ status: "blocked", reasonCode: "review", reason: expect.stringMatching(says) });
  }
}

describe.each(LEVELS)("%s changed to ask nobody while it is under way", (_name, level) => {
  it("goes on from a stage a person approved", async () => {
    const u = await unit(level);
    expect(await u.decide("approved")).toMatchObject({ status: "approved" });
    await u.set(level.auto);
    await goesOn(u, level);
  });

  it("goes on from a stage that waited for its review, and nobody is asked", async () => {
    const u = await unit(level);
    expect(await u.report(level.stage)).toMatchObject({ state: "awaiting_review" });
    await u.set(level.auto);
    await goesOn(u, level);
    const before = await u.journal();
    expect(await u.decide("approved")).toMatchObject({ status: "blocked", reason: `"${level.stage}" declares no review, so there is nothing to decide` });
    expect(await u.journal()).toBe(before);
  });

  it("is held by a person's rejection until the stage is run again and completed", async () => {
    const u = await unit(level);
    expect(await u.decide("rejected")).toMatchObject({ status: "rejected" });
    await u.set(level.auto);
    await isHeld(u, level);
    const again = await u.claim(level.stage, { rerun: true });
    expect(again).toMatchObject({ status: "claimed" });
    // Taken again is not completed again: given back, the rejection holds as it did.
    await u.service.complete(level.ref, level.auto, level.stage, { leaseId: again.leaseId!, released: true });
    await isHeld(u, level);
    expect(await u.perform(level.stage, level.file, "the second", { rerun: true })).toMatchObject({ status: "completed" });
    await goesOn(u, level);
  });

  it("goes back to asking as before: the same output keeps its yes, and what was done unasked waits for one", async () => {
    const u = await unit(level);
    await u.decide("approved");
    const before = await u.journal();
    await u.set(level.auto);
    await u.status();
    await u.set(level.guided);
    expect(await u.report(level.stage)).toMatchObject({ state: "completed" });
    expect((await u.report(level.next, "operator")).state).toBe("runnable");
    // The rule is in how the records are read: reading wrote none.
    expect(await u.journal()).toBe(before);

    await u.set(level.auto);
    await u.perform(level.stage, level.file, "the second", { rerun: true });
    await goesOn(u, level);
    await u.set(level.guided);
    expect(await u.report(level.stage)).toMatchObject({ state: "awaiting_review" });
    expect(await u.claim(level.next, { principal: "operator" })).toMatchObject({ status: "blocked", reasonCode: "review" });
    expect(await u.decide("approved")).toMatchObject({ status: "approved" });
    expect((await u.report(level.next, "operator")).state).toBe("runnable");
  });
});

// Every shipped variant of a level to every other, at every stage something is
// built on: what holds is told by what the pipeline the unit runs now asks.
const VARIANTS: [string, typeof FILM, string[]][] = [
  ["a film", FILM, ["film-project", "film-project-auto"]],
  ["a scene", SCENE, ["film-scene", "film-scene-auto"]],
  ["a shot", SHOT, ["film-shot", "film-shot-auto", "film-shot-directed"]],
];
/** The engine's own pipelines, read from their folder alone: no library is asked. */
const engines = new FileSystemPipelineLoader([BUILTIN]);
const SHIPPED = new Map(await Promise.all(VARIANTS.flatMap(([, , all]) => all).map(async (id) =>
  [id, (await resolvePipeline(engines, id)).stages.map(({ definition }) => definition)] as const)));
const asks = (pipeline: string, id: string) => SHIPPED.get(pipeline)!.find((stage) => stage.id === id)!.gates.review !== "none";
const PAIRS = VARIANTS.flatMap(([name, ref, all]) => all.flatMap((from) => all.filter((to) => to !== from).flatMap((to) => {
  const stages = SHIPPED.get(from)!;
  return stages.flatMap(({ id }, at) => {
    const next = stages.find((stage) => stage.dependsOn.includes(id) && stage.dependsOn.every((on) => stages.findIndex((one) => one.id === on) <= at));
    if (!next) return [];
    return (asks(from, id) ? ["approved", "requested", "rejected"] : ["done"]).map((left) => ({ name, ref, from, to, id, at, next, left }));
  });
})));

it("every pair of variants of a level is tried, at more than one stage", () => {
  const tried = (from: string, to: string) => new Set(PAIRS.filter((pair) => pair.from === from && pair.to === to).map(({ id }) => id)).size;
  for (const [, , all] of VARIANTS) for (const from of all) for (const to of all) if (to !== from) expect(tried(from, to), `${from} to ${to}`).toBeGreaterThan(1);
});

describe("a unit from one shipped variant to another is held by what the new one asks, and by a rejection until the stage gives something else", () => {
  it.each(PAIRS)("$name, $from to $to: $id $left", async ({ ref, from, to, id, at, next, left }) => {
    const before = SHIPPED.get(from)!;
    const first = before[0]!.id;
    const file = (one: string) => before.find((stage) => stage.id === one)!.produces[0]!.label;
    const u = await unit({ ref, guided: from, auto: to, before: [], stage: first, file: file(first), next: next.id });
    for (const { id: one } of before.slice(0, at + 1)) {
      if (one !== first) await u.perform(one, file(one), "made");
      if (!asks(from, one) || (one === id && left === "requested")) continue;
      const decision = one === id && left === "rejected" ? "rejected" : "approved";
      expect(await u.decide(decision, "operator", "too slow", one)).toMatchObject({ status: decision });
    }
    await u.set(to);
    const goes = async () => {
      expect(await u.report(id, "operator")).toMatchObject({ state: "completed" });
      // What comes next may need another stage too, done unasked and asked about now.
      if (next.dependsOn.some((on) => on !== id && asks(to, on) && !asks(from, on))) return;
      expect(await u.claim(next.id, { principal: "operator", dryRun: true })).toMatchObject({ status: "would-run" });
    };
    if (asks(to, id) ? left === "approved" : left !== "rejected") return goes();
    expect(await u.report(id, "operator")).toMatchObject({ state: asks(to, id) ? "awaiting_review" : "completed" });
    expect(await u.claim(next.id, { principal: "operator" })).toMatchObject({ status: "blocked", reasonCode: "review" });
    if (asks(to, id)) expect(await u.decide("approved", "operator", "", id)).toMatchObject({ status: "approved" });
    else await u.perform(id, file(id), "made again", { rerun: true });
    await goes();
  });
});

const SHOT_LEVEL = LEVELS[2]![1];
const OWN_LEVEL = LEVELS[3]![1];

describe("what a rejection is ended by, where nobody is asked", () => {
  it("not by a request for a review, whoever makes it", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    expect(await u.decide("approved", "agent")).toMatchObject({ status: "requested" });
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
  });

  it("by a person's approval given after it", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    await u.decide("approved");
    await u.set(SHOT_LEVEL.auto);
    await goesOn(u, SHOT_LEVEL);
  });

  it("not by an approval that nothing shows to be a person's, nor by an earlier one written again", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("approved");
    await u.decide("rejected");
    const approval = (await u.lines()).find((line) => line.type === "approval-granted")!;
    await u.append(approval);
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
    const { signature: _signature, ...unsigned } = approval.data as Record<string, unknown>;
    await u.append({ ...approval, data: { ...unsigned, at: "2099-01-01T00:00:00.000Z" } });
    await isHeld(u, SHOT_LEVEL);
    await u.append({ ...approval, data: { ...unsigned, origin: "agent" } });
    await isHeld(u, SHOT_LEVEL);
  });

  it("not by a person's genuine approval of another unit, later than it", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    const rejection = (await u.lines()).find((line) => line.type === "approval-rejected")!.data as Record<string, unknown>;
    const { note: _note, signature: _signature, ...rest } = rejection;
    const approvalOf = (episode: string) => {
      const data = signReceipt({ ...rest, decision: "approved", episode, at: "2026-01-11T10:00:00.000Z" } as unknown as GateReview, KEY);
      return { type: "approval-granted", at: data.at, actor: "runtime", episode: SHOT, data };
    };
    await u.set(SHOT_LEVEL.auto);
    await u.append(approvalOf("a-film/010-one/020-b"));
    await isHeld(u, SHOT_LEVEL);
    // The same one of this unit ends it: it is the unit alone that did not count.
    await u.append(approvalOf("a-film/010-one/010-a"));
    await goesOn(u, SHOT_LEVEL);
  });

  it("not by its line being given another decision", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    const lines = (await u.lines()).map((line) => JSON.stringify(line.type === "approval-rejected" ? { ...line, data: { ...line.data, decision: "approved" } } : line));
    await writeFile(join(u.dir, JOURNAL_RELATIVE_PATH), `${lines.join("\n")}\n`);
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
  });

  it("not by running it again to the very same files, once or twice", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    await u.set(SHOT_LEVEL.auto);
    for (let i = 0; i < 2; i += 1) {
      await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the first", { rerun: true });
      await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*made since, and gives nothing else in place of what was rejected.*until it is run again \(a rerun\) and gives something else/);
    }
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the second", { rerun: true });
    await goesOn(u, SHOT_LEVEL);
    // Those files again, by a later attempt: they were said no to.
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the first", { rerun: true });
    await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*until a take made since that gives something else in place of what was rejected is chosen/);
  });

  const TAKES = "shot-takes.json";
  it.each<[string, Record<string, string>, boolean]>([
    ["the same two files", { [TAKES]: '"a"', "wide.md": "b" }, false],
    ["one of them by another name", { [TAKES]: '"a"', "close.md": "b" }, false],
    ["one of them left out", { [TAKES]: '"a"' }, false],
    ["a third put beside them", { [TAKES]: '"a"', "wide.md": "b", "notes.md": "c" }, false],
    ["the bytes of the one in the other, and one left out", { [TAKES]: '"a"', "wide.md": '"a"' }, false],
    ["one of them changed", { [TAKES]: '"a"', "wide.md": "c" }, true],
    ["one of them left out, and another file made", { [TAKES]: '"a"', "close.md": "c" }, true],
    ["both changed", { [TAKES]: '"c"', "wide.md": "d" }, true],
  ])("two files rejected, then %s", async (_how, files, frees) => {
    const u = await unit(SHOT_LEVEL);
    const make = async (made: Record<string, string>) => {
      const claimed = await u.claim(SHOT_LEVEL.stage, { principal: "operator", rerun: true });
      for (const [file, text] of Object.entries(made)) await writeFile(join(u.dir, "artifacts", file), text);
      const outputs = Object.keys(made).map((file) => `artifacts/${file}`);
      const done = await u.service.complete(SHOT, pipelineOf(u.root, SHOT), SHOT_LEVEL.stage, { leaseId: claimed.leaseId!, outputs, principal: "operator" });
      expect(done.ok && ["completed", "awaiting_review"].includes(done.value.status), JSON.stringify(done)).toBe(true);
    };
    await make({ [TAKES]: '"a"', "wide.md": "b" });
    await u.decide("rejected");
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
    await make(files);
    if (frees) await goesOn(u, SHOT_LEVEL);
    else await isHeld(u, SHOT_LEVEL, /made since, and gives nothing else in place of what was rejected/);
  });

  it("not by going back to what was rejected first, and no rejected take is said to be the way out", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the second", { rerun: true });
    await u.decide("rejected", "operator", "too dark");
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL, /was rejected: too dark.* until it is run again/);
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the first", { rerun: true });
    await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*made since, and gives nothing else in place of what was rejected\. It holds until it is run again/);
    expect((await u.report(SHOT_LEVEL.stage)).stateReason).not.toMatch(/is chosen/);
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the third", { rerun: true });
    await goesOn(u, SHOT_LEVEL);
    // Now there is one to choose.
    await u.select(2, "agent");
    await isHeld(u, SHOT_LEVEL, /was rejected: too dark.*until a take made since that gives something else in place of what was rejected is chosen/);
  });

  it("by any completion after it, where it names no files to compare", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    const lines = (await u.lines()).map((line) => JSON.stringify(line.type === "approval-rejected" ? { ...line, data: { ...line.data, binding: { planHash: "0".repeat(64) } } } : line));
    await writeFile(join(u.dir, JOURNAL_RELATIVE_PATH), `${lines.join("\n")}\n`);
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the first", { rerun: true });
    await goesOn(u, SHOT_LEVEL);
  });

  it.each(["approval-granted", "approval-requested"])("not by its line being given the type %s", async (type) => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    const lines = (await u.lines()).map((line) => JSON.stringify(line.type === "approval-rejected" ? { ...line, type } : line));
    await writeFile(join(u.dir, JOURNAL_RELATIVE_PATH), `${lines.join("\n")}\n`);
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL);
  });

  it("holds the same for a reader that has no operator key", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    await u.set(SHOT_LEVEL.auto);
    const answer = await u.serviceWith(null).claim(SHOT_LEVEL.ref, SHOT_LEVEL.auto, { stage: SHOT_LEVEL.next });
    expect(answer).toMatchObject({ ok: true, value: { status: "blocked", reasonCode: "review" } });
  });

  it("not by a new attempt kept beside the take a person holds, until that one is chosen", async () => {
    const u = await unit(SHOT_LEVEL);
    expect(await u.select(1, "operator")).toMatchObject({ status: "selected" });
    await u.decide("rejected");
    await u.set(SHOT_LEVEL.auto);
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the second", { rerun: true });
    // The stage stands on what was rejected.
    await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*until a person chooses a take made since that gives something else in place of what was rejected/);
    expect(await u.select(2, "agent")).toMatchObject({ status: "blocked" });
    expect(await u.select(2, "operator")).toMatchObject({ status: "selected" });
    await goesOn(u, SHOT_LEVEL);
  });

  it("and it holds again when the take that was rejected is put back", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("rejected");
    await u.set(SHOT_LEVEL.auto);
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the second", { rerun: true });
    await goesOn(u, SHOT_LEVEL);
    expect(await u.select(1, "agent")).toMatchObject({ status: "selected" });
    await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*until a take made since that gives something else in place of what was rejected is chosen/);
  });
});

describe("a person's own choice of a take", () => {
  it("of an earlier one, approved in its time, does not end the rejection of a later one", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("approved");
    await u.perform(SHOT_LEVEL.stage, SHOT_LEVEL.file, "the second", { rerun: true });
    await u.decide("rejected");
    expect(await u.select(1, "operator")).toMatchObject({ status: "selected" });
    await u.set(SHOT_LEVEL.auto);
    await isHeld(u, SHOT_LEVEL, /was rejected: too slow.*gives something else in place of what was rejected, and a person chooses that: a person chose the take it stands on/);
  });
});

describe("the agent's own decisions, where nobody is asked", () => {
  it("its rejection holds as a person's does, and its later approval ends it", async () => {
    const level = { ...OWN_LEVEL, guided: "own-asks-the-agent" };
    const u = await unit(level);
    await u.decide("rejected", "agent");
    await u.set(level.auto);
    await isHeld(u, level);
    await u.set(level.guided);
    await u.decide("approved", "agent");
    await u.set(level.auto);
    await goesOn(u, level);
    // A person's is not answered by the agent's.
    await u.set(level.guided);
    await u.decide("rejected");
    await u.decide("approved", "agent");
    await u.set(level.auto);
    await isHeld(u, level);
  });
});

describe("two rejections, or an approval before one", () => {
  const level = { ...OWN_LEVEL, guided: "own-asks-the-agent" };

  it("a person's holds under a later one of the agent's that was answered", async () => {
    const u = await unit(level);
    await u.decide("rejected");
    await u.decide("rejected", "agent", "not in focus");
    await u.decide("approved", "agent");
    await u.set(level.auto);
    await isHeld(u, level);
  });

  it("the agent's approval given before its rejection does not answer it", async () => {
    const u = await unit(level);
    await u.decide("approved", "agent");
    await u.decide("rejected", "agent");
    await u.set(level.auto);
    await isHeld(u, level);
  });
});

describe("a declaration that cannot be read lets go of no review", () => {
  /** A shot directed by a person, its plan waiting for them, asked by a pipeline that whoever asks has named. */
  const DIRECTED: Level = { ref: SHOT, guided: "film-shot-directed", auto: "film-shot", before: [], stage: "plan", file: "shot-plan.md", next: "media" };
  const strict = async (u: Awaited<ReturnType<typeof unit>>, level: Level, pipeline: string, file: string) => {
    // Said of the stage and of the next one: the file, from the library's top, and what frees it.
    const says = expect.stringContaining(`"${file}" is there and could not be read, so what the library asks is not known: every review on record holds until that is mended or taken away`);
    expect(await u.report(level.stage, "operator", pipeline)).toMatchObject({ state: "completed", stateReasonCode: "review", stateReason: says });
    expect(await u.report(level.next, "operator", pipeline)).toMatchObject({ stateReason: says });
    expect(JSON.stringify(await u.status("operator", pipeline))).not.toContain(u.root);
    for (const principal of ["agent", "operator"] as const) {
      expect((await u.report(level.next, principal, pipeline)).state).toBe("blocked");
      expect(await u.claim(level.next, { principal }, pipeline)).toMatchObject({ status: "blocked" });
    }
    expect(await u.claim(level.next, { principal: "operator" }, pipeline)).toMatchObject({ reasonCode: "review", reason: expect.stringContaining("is awaiting review") });
  };

  it("goes on when nothing is declared, by the level's default", async () => {
    const u = await unit(DIRECTED);
    await rm(join(u.dir, "pipeline.yaml"));
    expect(await u.claim("media", { principal: "operator" }, "film-shot")).toMatchObject({ status: "claimed" });
  });

  it.each<[string, (file: string) => Promise<unknown>]>([
    ["does not parse", (file) => writeFile(file, "pipeline: [film-shot")],
    ["names what is no pipeline", (file) => writeFile(file, "pipeline: Film Shot\n")],
    ["is a folder", async (file) => { await rm(file); await mkdir(file); }],
    ["is a link to nothing", async (file) => { await rm(file); await symlink("gone.yaml", file); }],
  ])("the unit's pipeline.yaml %s", async (_how, broken) => {
    const u = await unit(DIRECTED, { isPipelineNamed: true });
    await broken(join(u.dir, "pipeline.yaml"));
    await strict(u, DIRECTED, "film-shot", "a-film/scenes/010-one/shots/010-a/pipeline.yaml");
  });

  it("one of the level above, where the unit has none of its own", async () => {
    const u = await unit(DIRECTED, { isPipelineNamed: true });
    await rm(join(u.dir, "pipeline.yaml"));
    await mkdir(join(u.root, "a-film", "scenes", "010-one", "pipeline.yaml"));
    await strict(u, DIRECTED, "film-shot", "a-film/scenes/010-one/pipeline.yaml");
  });

  it.each([["the unit's own", "scenes/010-one/shots/010-a"], ["its scene's", "scenes/010-one"], ["its film's", "."]])("and where nobody names one, %s is not taken for the default: nothing is told or taken by another", async (_whose, level) => {
    const u = await unit(DIRECTED);
    await rm(join(u.dir, "pipeline.yaml"));
    await mkdir(join(u.root, "a-film", level, "pipeline.yaml"));
    const says = new RegExp(`^${join("a-film", level, "pipeline.yaml")} is there and cannot be read: .*until a person mends it, or takes it away$`);
    await expect(u.status("operator", "film-shot")).rejects.toThrow(says);
    for (const principal of ["agent", "operator"] as const) await expect(u.claim("plan", { principal }, "film-shot")).rejects.toThrow(says);
    expect(() => u.runs()).toThrow(says);
  });

  it.each<[string, (file: string) => Promise<unknown>]>([
    ["does not parse", (file) => writeFile(file, "pipeline: [")],
    ["does not hold to the schema", (file) => writeFile(file, "pipeline: { id: film-shot-auto, stages: 3 }\n")],
    ["lost its id", (file) => writeFile(file, "pipeline: { version: 1.0.0 }\n")],
    ["is empty", (file) => writeFile(file, "")],
  ])("a library's own manifest of an id the engine has too, which asks a person, that %s", async (_how, broken) => {
    const level: Level = { ref: SHOT, guided: "film-shot-auto", auto: "film-shot-auto", before: [["plan", "shot-plan.md"]], stage: "media", file: "shot-takes.json", next: "cut" };
    const own = join("scenes", "010-one", "pipelines");
    const u = await unit(level, { manifests: { [join(own, "film-shot-auto.yaml")]: (await readFile(join(BUILTIN, "film-shot.yaml"), "utf-8")).replace("id: film-shot", "id: film-shot-auto") } });
    expect(await u.report("media")).toMatchObject({ state: "awaiting_review" });
    await broken(join(u.root, "a-film", own, "film-shot-auto.yaml"));
    await strict(u, level, "film-shot-auto", "a-film/scenes/010-one/pipelines/film-shot-auto.yaml");
  });

  /** One that cannot even be opened may say anything of any id: nothing is told, run or decided by the engine's of its name, whoever asks and names it. */
  const refused = async (u: Awaited<ReturnType<typeof unit>>, level: Level, file: string) => {
    const says = new RegExp(`^${file} is there and cannot be read: .*Whether it says what "${level.auto}" asks is not known, so nothing is run by it until a person mends it, or takes it away$`);
    await expect(u.status("operator")).rejects.toThrow(says);
    for (const principal of ["agent", "operator"] as const) await expect(u.claim(level.next, { principal })).rejects.toThrow(says);
    await expect(u.decide("approved")).rejects.toThrow(says);
  };

  it.each<[string, (file: string) => Promise<unknown>]>([
    ["is a folder", async (file) => { await rm(file); await mkdir(file); }],
    ["is a link to nothing", async (file) => { await rm(file); await symlink("gone.yaml", file); }],
    ["is a link to another that asks nobody", async (file) => { await rm(file); await symlink(join(BUILTIN, "film-shot-auto.yaml"), file); }],
    ["is longer than one may be", async (file) => writeFile(file, `${await readFile(file, "utf-8")}# ${"x".repeat(2 ** 20)}\n`)],
  ])("a library's own manifest of an id the engine has too, which asks a person, that %s: nothing is run until it is mended, and then the review that waited is decided", async (_how, broken) => {
    const level: Level = { ref: SHOT, guided: "film-shot-auto", auto: "film-shot-auto", before: [["plan", "shot-plan.md"]], stage: "media", file: "shot-takes.json", next: "cut" };
    const own = join("scenes", "010-one", "pipelines", "film-shot-auto.yaml");
    const text = (await readFile(join(BUILTIN, "film-shot.yaml"), "utf-8")).replace("id: film-shot", "id: film-shot-auto");
    for (const isPipelineNamed of [false, true]) {
      const u = await unit(level, { manifests: { [own]: text }, isPipelineNamed });
      const file = join(u.root, "a-film", own);
      expect(await u.report("media")).toMatchObject({ state: "awaiting_review" });
      await broken(file);
      await refused(u, level, `a-film/${own}`);
      await rm(file, { recursive: true });
      await writeFile(file, text);
      expect(await u.decide("approved")).toMatchObject({ status: "approved" });
      expect(await u.claim("cut")).toMatchObject({ status: "claimed" });
    }
  });

  it("one that cannot be opened farther than the unit's own, which extends none that may be it, keeps nobody from it", async () => {
    const level: Level = { ref: SHOT, guided: "film-shot-auto", auto: "film-shot-auto", before: [["plan", "shot-plan.md"]], stage: "media", file: "shot-takes.json", next: "cut" };
    const text = (await readFile(join(BUILTIN, "film-shot.yaml"), "utf-8")).replace("id: film-shot", "id: film-shot-auto");
    const u = await unit(level, { manifests: { [join("scenes", "010-one", "pipelines", "film-shot-auto.yaml")]: text } });
    await mkdir(join(u.root, "pipelines", "another.yaml"), { recursive: true });
    expect(await u.report("media")).toMatchObject({ state: "awaiting_review" });
    // Of the engine's, which is farther than any of the library's, it may be the one.
    await writeFile(join(u.root, "a-film", "scenes", "010-one", "pipelines", "film-shot-auto.yaml"), await readFile(join(BUILTIN, "film-shot-auto.yaml"), "utf-8"));
    await refused(u, level, "pipelines/another.yaml");
  });

  it("one that cannot be opened beside the unit's own, in one folder, may be of its id too: which of the two is read is not known", async () => {
    const level: Level = { ref: SHOT, guided: "film-shot-auto", auto: "film-shot-auto", before: [["plan", "shot-plan.md"]], stage: "media", file: "shot-takes.json", next: "cut" };
    const own = join("scenes", "010-one", "pipelines");
    const text = (await readFile(join(BUILTIN, "film-shot.yaml"), "utf-8")).replace("id: film-shot", "id: film-shot-auto");
    const u = await unit(level, { manifests: { [join(own, "film-shot-auto.yaml")]: text } });
    expect(await u.report("media")).toMatchObject({ state: "awaiting_review" });
    const other = join(u.root, "a-film", own, "another.yaml");
    await mkdir(other);
    await refused(u, level, `a-film/${own}/another.yaml`);
    await rm(other, { recursive: true });
    expect(await u.report("media")).toMatchObject({ state: "awaiting_review" });
  });

  it.each<[string, (folder: string) => Promise<unknown>]>([
    ["is a file", (folder) => writeFile(folder, "not a folder")],
    ["is a link to nothing", (folder) => symlink("gone", folder)],
  ])("a pipelines folder that cannot be listed: it %s", async (_how, broken) => {
    const u = await unit(SHOT_LEVEL);
    await broken(join(u.root, "a-film", "pipelines"));
    await u.set(SHOT_LEVEL.auto);
    await refused(u, SHOT_LEVEL, "a-film/pipelines");
  });

  it("holds an approval and a rejection too, by whichever manifest, and says so until the file is taken away", async () => {
    for (const left of ["approved", "rejected"] as const) {
      const u = await unit(SHOT_LEVEL);
      await u.decide(left);
      await u.set(SHOT_LEVEL.auto);
      const other = join(u.root, "pipelines", "another.yaml");
      await writeFile(other, "pipeline: [");
      const says = expect.stringMatching(/"pipelines\/another\.yaml" is there and could not be read/);
      expect(await u.report("media")).toMatchObject({ state: "completed", stateReason: says });
      expect(await u.claim("cut")).toMatchObject({ status: "blocked", reasonCode: "review", reason: says });
      if (left === "rejected") await u.perform("media", SHOT_LEVEL.file, "the second", { rerun: true });
      await rm(other);
      await goesOn(u, SHOT_LEVEL);
    }
  });

  it("says nothing of such a file where another pipeline than the unit's is named", async () => {
    const u = await unit(SHOT_LEVEL);
    await writeFile(join(u.root, "pipelines", "another.yaml"), "pipeline: [");
    expect((await u.claim("cut", {}, SHOT_LEVEL.auto)).reason).toBe('"cut" cannot run: "media" is awaiting review');
  });

  it("a file beside the manifests that is no pipeline, or that a system or an editor left there, changes nothing", async () => {
    const u = await unit(SHOT_LEVEL);
    await writeFile(join(u.root, "pipelines", "notes.yaml"), "format: tiny\n");
    await writeFile(join(u.root, "pipelines", "._own-asks.yaml"), Buffer.from([0, 5, 22, 7, 0, 2, 0, 0]));
    await symlink("somebody@a-machine.4242", join(u.root, "pipelines", ".#own-asks.yaml"));
    await u.set(SHOT_LEVEL.auto);
    await goesOn(u, SHOT_LEVEL);
  });
});

describe("a spec, where nobody is asked", () => {
  const SPEC: Level = { ref: SHOT, guided: "spec-asks", auto: "spec-asks-nobody", before: [], stage: "spec", file: "spec.md", next: "picture" };

  it("approved before, holds nothing", async () => {
    const u = await unit(SPEC);
    await u.decide("approved");
    await u.set(SPEC.auto);
    await goesOn(u, SPEC);
  });

  it("sent back by a person, waits for a person's approval, and running it again does not free it (ADR-0107)", async () => {
    const u = await unit(SPEC);
    await u.decide("rejected");
    await u.set(SPEC.auto);
    await u.perform(SPEC.stage, SPEC.file, "the second", { rerun: true });
    expect(await u.report("spec")).toMatchObject({ state: "awaiting_review", acceptance: { by: "person" } });
    expect(await u.claim("picture", { principal: "operator" })).toMatchObject({ status: "blocked", reasonCode: "review" });
    expect(await u.decide("approved")).toMatchObject({ status: "approved" });
    await goesOn(u, SPEC);
  });
});

describe("a stage that does ask", () => {
  it("is asked of still when a pipeline the unit does not run is named", async () => {
    const u = await unit(SHOT_LEVEL);
    for (const principal of ["agent", "operator"] as const) {
      expect(await u.claim(SHOT_LEVEL.next, { principal }, SHOT_LEVEL.auto)).toMatchObject({ status: "blocked", reasonCode: "review" });
      expect((await u.report(SHOT_LEVEL.next, principal, SHOT_LEVEL.auto)).state).toBe("blocked");
    }
  });

  it("is asked again when who reviews it changed since it was approved", async () => {
    const u = await unit(OWN_LEVEL);
    await u.decide("approved");
    await u.set("own-asks-the-agent");
    expect(await u.report("words")).toMatchObject({ state: "awaiting_review", stateReason: expect.stringContaining("the stage definition changed since it was approved") });
    expect(await u.claim("picture")).toMatchObject({ status: "blocked", reasonCode: "review" });
  });

  it("keeps the yes for its take in the pipeline that asks at every step", async () => {
    const u = await unit(SHOT_LEVEL);
    await u.decide("approved");
    await u.set("film-shot-directed");
    expect(await u.report("media")).toMatchObject({ state: "completed" });
    // The plan was done unasked, and is asked of now.
    expect(await u.report("plan")).toMatchObject({ state: "awaiting_review" });
  });
});

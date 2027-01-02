// Copies of one unit, each worked on by itself, its journal set aside or not, and
// then merged in whatever order: once a person has made one journal of it, no
// stage is freer than one journal with all their lines and with nobody having set
// one aside would have it: neither in the order they were written, nor merged the
// same way (ADR-0142).

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { deriveExecutionState } from "@studio/contracts/src/execution-state.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageStatusReport } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const KEY = "isolated-test-key-not-a-real-credential", CHAIN = "merge-chain", MiB = 2 ** 20;
const REF = { channel: "lessons", series: "physics", episode: "one" }, AT = "lessons/series/physics/episodes/one";
const STAGES = ["script", "media", "cut"];
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

type Line = { id: string; type: string; data: Record<string, unknown> };
const linesOf = (text: string) => text.split("\n").filter((line) => line !== "");
const textOf = (lines: string[]) => lines.map((line) => `${line}\n`).join("");
const read = (line: string) => JSON.parse(line) as Line;
const byId = (lines: string[]) => [...new Map(lines.map((line) => [read(line).id, line])).values()].sort((a, b) => (read(a).id < read(b).id ? -1 : 1));
/** What is in force for nothing, and makes a journal long enough to be set aside. */
const FILLER = textOf(Array.from({ length: 32 }, () => JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(MiB) } }))));

function world(reviews: string[], tries: number) {
  const root = mkdtempSync(join(tmpdir(), "runtime-merges-"));
  roots.push(root);
  const put = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  const stage = (id: string, review: string, after: string[]) => ({
    id, name: id, type: "editorial", description: id, inputs: after.map((of) => ({ contract: `${of}.md`, version: "1.0.0" })), outputs: [{ contract: `${id}.md`, version: "1.0.0" }],
    gates: { autopilot: true, review, retry_on_failure: tries }, depends_on: after,
  });
  put("lessons/channel.md", "# L\n");
  put(`${AT}/episode.json`, "{}");
  put(`${AT}/pipeline.yaml`, `pipeline: ${CHAIN}\n`);
  put(`pipelines/${CHAIN}.yaml`, JSON.stringify({ pipeline: { id: CHAIN, version: "1.0.0", description: "Three stages", stages: [stage("script", reviews[0]!, []), stage("media", reviews[1]!, ["script"]), stage("cut", reviews[2]!, ["media"])] } }));
  put(`${AT}/journal/events.jsonl`, "");
  const dir = join(root, AT), journal = join(dir, "journal/events.jsonl");
  let clock = 0;
  const now = () => new Date(Date.now() + clock);
  const service = (key: string | null) => new ExecutionService({ libraryRoot: root, budget: { maySpend: async () => ok({ reserveId: "none", estimatedCost: 0 }) }, operatorKey: key, review: new JournalReviewGate(key), now, log: () => {} });
  const svc = service(KEY), keyless = service(null);
  const aside = () => setJournalAside(root, dir, REF, { people: peopleOf(root, "lessons", { key: KEY }), now, after: (ids) => svc.stagesAfter(REF, CHAIN, ids) });
  const told = async () => {
    const all = [await svc.status(REF, CHAIN, { principal: "agent" }), await svc.status(REF, CHAIN, { principal: "operator" }), await keyless.status(REF, CHAIN, { principal: "agent" })];
    return all.map((one) => (one.ok ? one.value.stages : null));
  };
  return { root, dir, journal, svc, put, aside, told, now, later: (ms: number) => { clock += ms; },
    /** What puts back the clock, and what the stages made, as they are now. */
    asNow: () => {
      const at = clock, made = STAGES.map((id) => `${AT}/artifacts/${id}.md`).filter((file) => existsSync(join(root, file))).map((file) => [file, readFileSync(join(root, file), "utf-8")] as const);
      return () => { clock = at; rmSync(join(dir, "artifacts"), { recursive: true, force: true }); for (const [file, text] of made) put(file, text); };
    }, set: (text: string) => { writeFileSync(journal, text); rmSync(join(dir, ".locks"), { recursive: true, force: true }); }, text: () => readFileSync(journal, "utf-8") };
}
type World = ReturnType<typeof world>;

/** What may be done now that could not be in the truth, of one stage; null when nothing. */
function freerIn(truth: StageStatusReport, is: StageStatusReport): string | null {
  const held = ["blocked", "awaiting_review", "stale", "failed", "pending"];
  if (is.state === "completed" && truth.state !== "completed") return `completed, where it is ${truth.state}`;
  if (is.state === "runnable" && truth.state === "blocked") return `runnable, where it is blocked: ${truth.stateReason}`;
  if (truth.stateReasonCode === "retry-limit" && is.stateReasonCode !== "retry-limit" && !(held.includes(is.state) && is.stateReasonCode)) return "its tries given back";
  if (/was rejected/.test(truth.stateReason ?? "") && !/was rejected/.test(is.stateReason ?? "") && is.status === "completed" && is.state !== "stale") return "a rejection lost";
  return null;
}

/** The ways the lines of copies come to be one file. */
const ORDERS: Record<string, (w: World, base: string, copies: string[], pick: (n: number) => number) => string> = {
  ...Object.fromEntries(([["git's union", false, "--union"], ["git's union, the last first", true, "--union"], ["both sides of each conflict kept by hand", false, null]] as const).map(([name, isBack, union]) => [name, (w: World, base: string, copies: string[]) => {
    const files = mkdtempSync(join(w.root, "merge-"));
    return (isBack ? [...copies].reverse() : copies).reduce((ours, theirs) => {
      for (const [file, text] of Object.entries({ ours, base, theirs })) writeFileSync(join(files, file), text);
      try {
        return execFileSync("git", ["merge-file", "-p", ...(union ? [union] : []), "ours", "base", "theirs"], { cwd: files, maxBuffer: 64 * MiB, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
      } catch (error) {
        return textOf(linesOf((error as { stdout: string }).stdout).filter((line) => line.startsWith("{")));
      }
    });
  }])),
  "each after the other, as a rebase puts them": (_w, base, copies) => {
    const there = new Set(linesOf(base));
    return copies.reduce((text, copy) => `${text}${textOf(linesOf(copy).filter((line) => !there.has(line)))}`);
  },
  "one whole after another": (_w, _base, copies) => copies.join(""),
  "no order at all": (_w, _base, copies, pick) => {
    const lines = linesOf(copies.join(""));
    for (let i = lines.length - 1; i > 0; i -= 1) { const j = pick(i + 1); [lines[i], lines[j]] = [lines[j]!, lines[i]!]; }
    return textOf(lines);
  },
};

const NO_ORDER = "no order at all";
/** What a journal that was never set aside says: to each reader, or of which stages it tells no one story; and how often each has failed since it was last done. */
async function truthOf(w: World, lines: string[]) {
  w.set(textOf(lines));
  const events = lines.map(read), of = (id: string) => events.filter(({ type, data }) => data.stageId === id && /^(stage-(leased|started|completed|failed|released)|attempt-recorded)$/.test(type));
  const untold = STAGES.filter((id) => {
    try { deriveExecutionState(of(id) as never, [id], w.now()); return false; } catch { return true; }
  });
  const failed = new Map(STAGES.map((id) => {
    const ends = of(id).filter(({ type, data }) => type === "stage-completed" || type === "stage-failed" || data.outcome !== undefined).map(({ type, data }) => type === "stage-completed" || data.outcome === "success");
    return [id, ends.length - 1 - ends.lastIndexOf(true)];
  }));
  return { told: untold.length > 0 ? null : await w.told(), untold, failed };
}

const drawn = { merges: 0, whole: 0, mended: 0, again: 0, held: 0, untold: 0, both: 0, unnamed: 0, rerun: 0, twice: 0 };

/** One history of two or three copies, by its number; every order of merging them held to the truth. */
async function history(seed: number): Promise<void> {
  let state = seed * 48_271;
  const below = (n: number): number => { state = (state * 1103515245 + 12345) % 2 ** 31; return (state >> 8) % n; };
  const pick = <T>(some: readonly T[]): T => some[below(some.length)]!;
  const tries = pick([0, 1, 2]), w = world([pick(["human", "skill", "none"]), pick(["human", "skill", "none"]), pick(["skill", "none"])], tries);
  const all = new Map<string, string>();
  /** What the copy at hand would have, had nobody set its journal aside. */
  let raw = new Map<string, string>();
  const note = (text: string) => { for (const line of linesOf(text)) { const { id, type } = read(line); if (type !== "journal-set-aside") { all.set(id, line); raw.set(id, line); } } };
  let old = 0;
  // A third of them: every copy is set aside, the agent's approval is said again in one after they part, and a person sends it back in another.
  const isBoth = seed % 3 === 0, isUnnamed = pick([true, false, false]);
  const review = async (of: string, decision: "approved" | "rejected", principal: "agent" | "operator") => { w.later(60_000); await w.svc.review(REF, CHAIN, of, { decision, principal, note: "said" }); note(w.text()); };
  const step = async () => {
    w.later(pick([0, 1_000, 60_000, 60_000, 3 * 60 * 60_000]));
    const of = pick(["script", "script", "media", "media", "cut"]), principal = pick(["agent", "operator"] as const);
    await pick([
      ...Array<() => Promise<unknown>>(3).fill(async () => {
        const claimed = await w.svc.claim(REF, CHAIN, { stage: of, rerun: true, principal: "operator" });
        if (!claimed.ok || !claimed.value.leaseId) return;
        w.put(`${AT}/artifacts/${of}.md`, `${of} ${pick(["a", "b", "c"])}`);
        const end = pick([{ outputs: [`artifacts/${of}.md`] }, { outputs: [`artifacts/${of}.md`] }, { outputs: [`artifacts/${of}.md`] }, { failed: true, error: "no" }, { failed: true, error: "no" }, { released: true }, null]);
        if (end) await w.svc.complete(REF, CHAIN, of, { leaseId: claimed.value.leaseId, principal: "operator", ...end });
      }),
      () => w.svc.review(REF, CHAIN, of, { decision: pick(["approved", "approved", "rejected"] as const), principal, note: "said" }),
      () => w.svc.review(REF, CHAIN, of, { decision: pick(["approved", "rejected"] as const), principal: "operator", note: "said" }),
      () => w.svc.select(REF, CHAIN, of, { attemptNumber: pick([1, 2, 3]), principal }),
      () => w.svc.grantRetry(REF, CHAIN, of, { principal: "operator", afterAttempt: pick([1, 2, 3, 4]), note: "again" }),
      // As an earlier engine ended an attempt.
      async () => {
        const report = await w.svc.status(REF, CHAIN);
        if (!report.ok || report.value.stages.find(({ stageId }) => stageId === of)?.lease.state === "live") return;
        const attempt = { stageId: of, leaseId: `old-${seed}-${(old += 1)}`, attemptNumber: 1 + Math.max(0, ...[...all.values()].map((line) => read(line)).filter(({ type, data }) => type === "stage-leased" && data.stageId === of).map(({ data }) => Number(data.attemptNumber))) };
        const line = (type: "stage-leased" | "stage-started" | "attempt-recorded", data: object) => JSON.stringify(buildJournalEvent({ type, actor: "runtime", episode: REF, at: w.now().toISOString(), data: { ...attempt, ...data } }));
        appendFileSync(w.journal, textOf([line("stage-leased", { ttlMs: 60_000, expiresAt: new Date(w.now().getTime() + 60_000).toISOString(), holder: "old" }), line("stage-started", {}), line("attempt-recorded", { outcome: pick(["success", "failure"]), outputs: [] })]));
      },
    ])();
    note(w.text());
  };
  const setAside = async () => {
    appendFileSync(w.journal, FILLER);
    await w.aside();
    if (isUnnamed || pick([true, false, false, false])) {
      drawn.unnamed += 1;
      // As where more were left behind than are named.
      const [first, ...rest] = linesOf(w.text());
      const event = read(first!);
      w.set(textOf([JSON.stringify({ ...event, data: { ...event.data, left: { ids: "", whole: false } } }), ...rest]));
    }
  };

  for (let i = 0; i < 6 + below(12); i += 1) await step();
  if (pick([true, false, false, false])) await setAside();
  const base = w.text(), rawBase = new Map(raw), copies = Array.from({ length: pick([2, 2, 3]) }, () => ({ text: base, raw: new Map(rawBase) }));
  const isSet = copies.map(() => isBoth || pick([true, true, false]));
  if (isBoth) drawn.both += 1;
  const at = isBoth ? pick(["script", "media"]) : null, says = at === null ? [] : [[0, "approved", "agent"], [1, "rejected", "operator"]] as const;
  for (let i = 0; i < 6 * copies.length; i += 1) {
    const which = below(copies.length), copy = copies[which]!;
    w.set(copy.text);
    raw = copy.raw;
    for (const [of, decision, principal] of says) if (of === which && i >= copies.length && pick([true, false])) await review(at!, decision, principal);
    if (isSet[which] && pick([true, false, false, false, false])) { await setAside(); isSet[which] = pick([true, false]); } else await step();
    copy.text = w.text();
  }
  for (const [which, copy] of copies.entries()) if (isSet[which]) { w.set(copy.text); await setAside(); copy.text = w.text(); }

  /** One way of merging them: made one by a person where it is held, and then held to each of `truths`; whether it was. */
  const mended = async (name: string, merged: string, truths: Awaited<ReturnType<typeof truthOf>>[], redo = true): Promise<boolean> => {
    drawn.merges += 1;
    w.set(merged);
    const now = await w.svc.status(REF, CHAIN);
    if (now.ok || now.error.code !== "JOURNAL_MERGED") {
      drawn.whole += 1;
      // It is one journal, and says what the same merge would have with nobody having set one aside. Of copies of which none was, it may be told nothing of, as ever.
      if (!now.ok) expect(linesOf(merged).map(read).some(({ type }) => type === "journal-set-aside"), `${seed}, ${name}: ${now.error.message}`).toBe(false);
      const merges = now.ok && truths[1]?.told;
      if (merges) for (const [reader, stages] of (await w.told()).entries()) for (const [i, one] of stages!.entries()) expect(freerIn(merges[reader]![i]!, one), `${seed}, ${name}, not held, reader ${reader}, ${one.stageId}`).toBeNull();
      return false;
    }
    const rejected = [...all.values()].map(read).filter(({ type, data }) => type === "approval-rejected" && data.origin === "human").map(({ id }) => id);
    const { carried } = await w.aside();
    const again = carried.stages.filter((one) => one.again).map(({ stageId }) => stageId);
    drawn.mended += 1;
    if (again.length > 0) drawn.again += 1;
    const is = await w.told();
    expect(is, `${seed}, ${name}: a journal that was made one is told`).not.toContain(null);
    const there = new Set(linesOf(w.text()).map((line) => read(line).id));
    expect(rejected.filter((id) => !there.has(id)), `${seed}, ${name}: what a person sent back`).toEqual([]);
    const isDone = (id: string) => [...all.values()].map(read).some(({ type, data }) => data.stageId === id && (type === "stage-completed" || data.outcome === "success"));
    /** Nothing that was done on one of `ids` is done still. */
    const isStaleAfter = (ids: string[], stages: StageStatusReport[], what: string) => {
      const from = Math.min(...ids.map((id) => STAGES.indexOf(id)));
      for (const one of stages.slice(from + 1)) if (isDone(one.stageId)) expect(one.state, `${seed}, ${name}: ${one.stageId}, ${what} ${STAGES[from]}`).not.toBe("completed");
    };
    for (const [which, truth] of truths.entries()) {
      const where = `${seed}, ${name}, ${which === 0 ? "as written" : "as merged"}`;
      if (truth.told) drawn.held += 1; else drawn.untold += 1;
      expect(truth.untold.filter((id) => !again.includes(id)), `${where}: told of no one story, and it goes on`).toEqual([]);
      for (const [reader, stages] of is.entries()) {
        if (again.length > 0) isStaleAfter(again, stages!, "built on");
        for (const [i, one] of stages!.entries()) {
          if (again.includes(one.stageId)) {
            expect(["completed", "stale"], where).not.toContain(one.state);
            if (truth.failed.get(one.stageId)! > tries) expect(one.state, `${where}: the tries of ${one.stageId}`).not.toBe("runnable");
          }
          const true_ = truth.told?.[reader]?.[i];
          if (true_) expect(freerIn(true_, one), `${where}, reader ${reader}, ${one.stageId}${again.length > 0 ? ` (again: ${again.join()})` : ""}`).toBeNull();
        }
      }
    }
    // What begins again gives something else: what was built on it is not done by that.
    for (const id of redo ? again : []) {
      const claimed = await w.svc.claim(REF, CHAIN, { stage: id, rerun: true, principal: "operator" });
      if (!claimed.ok || !claimed.value.leaseId) continue;
      w.put(`${AT}/artifacts/${id}.md`, `${id} something else, ${seed}`);
      if (!(await w.svc.complete(REF, CHAIN, id, { leaseId: claimed.value.leaseId, principal: "operator", outputs: [`artifacts/${id}.md`] })).ok) continue;
      drawn.rerun += 1;
      for (const stages of await w.told()) isStaleAfter([id], stages!, "after something else of");
    }
    return true;
  };

  const written = await truthOf(w, byId([...all.values()])), known = new Map(all), back = w.asNow(), once = (text: string) => [...new Set(linesOf(text))];
  for (const [name, order] of Object.entries(ORDERS)) {
    back();
    all.clear();
    for (const [id, line] of known) all.set(id, line);
    const merged = order(w, base, copies.map(({ text }) => text), below);
    if (name === NO_ORDER) { await mended(name, merged, [written]); continue; }
    // The same merge, of the same copies with nobody having set one aside.
    const plain = once(order(w, textOf([...rawBase.values()]), copies.map((copy) => textOf([...copy.raw.values()])), below));
    const isTwice = pick([true, false, false]);
    if (!(await mended(name, merged, [written, await truthOf(w, plain)], !isTwice)) || !isTwice) continue;
    // Then merged again, with one of the copies that went on as it was.
    const from = pick(copies), goOn = async (text: string, lines: string[]) => {
      w.set(text);
      raw = new Map(lines.map((line) => [read(line).id, line]));
      for (let i = 0; i < 1 + below(3); i += 1) await step();
      if (pick([true, false, false])) await setAside();
      return { text: w.text(), raw: textOf([...raw.values()]) };
    };
    const ours = await goOn(w.text(), plain), theirs = await goOn(from.text, [...from.raw.values()]);
    const both = order(w, from.text, [ours.text, theirs.text], below);
    drawn.twice += 1;
    await mended(`${name}, and then with one of them again`, both, [await truthOf(w, byId([...all.values()])), await truthOf(w, once(order(w, textOf([...from.raw.values()]), [ours.raw, theirs.raw], below)))]);
  }
}

// Each test draws three histories, six ways of merging each: a journal of 32 MiB is written and read for every copy that is set aside.
describe("copies merged, and made one journal by a person", () => {
  it.each(Array.from({ length: 20 }, (_, i) => i))("no stage is freer than one journal with every copy's lines would have it (%i)", async (n) => {
    for (const k of [1, 2, 3]) await history(n * 3 + k);
  }, 60_000);

  // Of a wider draw, those that found something: a mark of a stage that had not run yet, and claims that had lapsed by one clock alone.
  it.each([1319, 2187, 2393])("nor in the history numbered %i", (seed) => history(seed), 60_000);

  it("drew merges of every sort", () => {
    expect(drawn.merges).toBeGreaterThan(300);
    for (const some of Object.values(drawn)) expect(some, JSON.stringify(drawn)).toBeGreaterThan(5);
  });
});

// Copies of one unit, each worked on by itself, its journal set aside or not, and
// then merged in whatever order: once a person has made one journal of it, no
// stage is freer than one journal with all their lines, in the order they were
// written and with nobody having set one aside, would have it (ADR-0142).

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageStatusReport } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const KEY = "isolated-test-key-not-a-real-credential", CHAIN = "merge-chain", MiB = 2 ** 20;
const REF = { channel: "lessons", series: "physics", episode: "one" }, AT = "lessons/series/physics/episodes/one";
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
  return { root, dir, journal, svc, put, aside, told, now, later: (ms: number) => { clock += ms; }, set: (text: string) => { writeFileSync(journal, text); rmSync(join(dir, ".locks"), { recursive: true, force: true }); }, text: () => readFileSync(journal, "utf-8") };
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

const drawn = { merges: 0, whole: 0, mended: 0, again: 0, held: 0 };

/** One history of two or three copies, by its number; every order of merging them held to the truth. */
async function history(seed: number): Promise<void> {
  let state = seed * 48_271;
  const below = (n: number): number => { state = (state * 1103515245 + 12345) % 2 ** 31; return (state >> 8) % n; };
  const pick = <T>(some: readonly T[]): T => some[below(some.length)]!;
  const w = world([pick(["human", "skill", "none"]), pick(["human", "skill", "none"]), pick(["skill", "none"])], pick([0, 1, 2]));
  const all = new Map<string, string>();
  const note = (text: string) => { for (const line of linesOf(text)) { const { id, type } = read(line); if (type !== "journal-set-aside") all.set(id, line); } };
  let old = 0;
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
    if (pick([true, false, false])) {
      // As where more were left behind than are named.
      const [first, ...rest] = linesOf(w.text());
      const event = read(first!);
      w.set(textOf([JSON.stringify({ ...event, data: { ...event.data, left: { ids: "", whole: false } } }), ...rest]));
    }
  };

  for (let i = 0; i < 6 + below(12); i += 1) await step();
  if (pick([true, false, false, false])) await setAside();
  const base = w.text(), copies = Array.from({ length: pick([2, 2, 3]) }, () => ({ text: base }));
  const isSet = copies.map(() => pick([true, true, false]));
  for (let i = 0; i < 6 * copies.length; i += 1) {
    const which = below(copies.length), copy = copies[which]!;
    w.set(copy.text);
    if (isSet[which] && pick([true, false, false, false, false])) { await setAside(); isSet[which] = false; } else await step();
    copy.text = w.text();
  }
  for (const [which, copy] of copies.entries()) if (isSet[which]) { w.set(copy.text); await setAside(); copy.text = w.text(); }

  const rejected = [...all.values()].map(read).filter(({ type, data }) => type === "approval-rejected" && data.origin === "human").map(({ id }) => id);
  w.set(textOf(byId([...all.values()])));
  const truth = await w.told();
  for (const [name, order] of Object.entries(ORDERS)) {
    drawn.merges += 1;
    w.set(order(w, base, copies.map(({ text }) => text), below));
    const now = await w.svc.status(REF, CHAIN);
    if (now.ok || now.error.code !== "JOURNAL_MERGED") { drawn.whole += 1; continue; }
    const { carried } = await w.aside();
    const again = carried.stages.filter((one) => one.again).map(({ stageId }) => stageId);
    drawn.mended += 1;
    if (again.length > 0) drawn.again += 1;
    if (truth[0]) drawn.held += 1;
    const is = await w.told();
    expect(is, `${seed}, ${name}: a journal that was made one is told`).not.toContain(null);
    const there = new Set(linesOf(w.text()).map((line) => read(line).id));
    expect(rejected.filter((id) => !there.has(id)), `${seed}, ${name}: what a person sent back`).toEqual([]);
    for (const [reader, stages] of is.entries()) for (const [i, one] of stages!.entries()) {
      if (again.includes(one.stageId)) expect(["completed", "stale"], `${seed}, ${name}`).not.toContain(one.state);
      const true_ = truth[reader]?.[i];
      if (true_) expect(freerIn(true_, one), `${seed}, ${name}, reader ${reader}, ${one.stageId}${again.length > 0 ? ` (again: ${again.join()})` : ""}`).toBeNull();
    }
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
    for (const some of [drawn.whole, drawn.mended, drawn.again, drawn.held]) expect(some, JSON.stringify(drawn)).toBeGreaterThan(5);
  });
});

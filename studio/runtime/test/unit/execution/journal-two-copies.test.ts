// What docs/running.md has a person do of a unit's journal that two copies were
// merged in by git: the commands it says, run as they are, and what comes of them
// (ADR-0142).

import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readBudget, reserveSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import { ok } from "../../../src/result.js";

const KEY = "isolated-test-key-not-a-real-credential", CHAIN = "two-copies", REF = { channel: "lessons", series: "physics", episode: "one" };
const J = "series/physics/episodes/one/journal/events.jsonl";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const SECTION = readFileSync(new URL("../../../../../docs/running.md", import.meta.url), "utf-8").split("### A journal that two copies were merged in\n")[1]!.split("\n## ")[0]!;
const COMMANDS = /```sh\n([\s\S]*?)```/.exec(SECTION)![1]!;

it.each([["both set aside, the one that is here kept", true, false], ["both set aside, the other one kept", true, true], ["one set aside, and that one kept", false, false]] as const)("%s: the unit goes on with what both spent, and what was sent back in the other copy is told to be given again", async (_what, isBoth, isOther) => {
  const root = mkdtempSync(join(tmpdir(), "runtime-copies-")), channel = join(root, "lessons"), dir = join(channel, dirname(dirname(J))), journal = join(channel, J);
  roots.push(root);
  const put = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  put("lessons/channel.md", "# L\n");
  put("lessons/.gitattributes", "**/journal/*.jsonl merge=union\n");
  put(`lessons/${dirname(dirname(J))}/episode.json`, "{}");
  put(`pipelines/${CHAIN}.yaml`, JSON.stringify({ pipeline: { id: CHAIN, version: "1.0.0", description: "One stage", stages: [{ id: "spec", name: "spec", type: "editorial", description: "spec", inputs: [], outputs: [{ contract: "spec.md", version: "1.0.0" }], gates: { autopilot: true, review: "human", retry_on_failure: 2 }, depends_on: [] }] } }));
  mkdirSync(dirname(journal), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=one", "-c", "user.email=one@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: channel, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
  const commit = () => { git("add", "-A"); git("commit", "-q", "-m", "work"); };
  /** As a program that has just begun reads it. */
  const service = () => new ExecutionService({ libraryRoot: root, budget: { maySpend: async () => ok({ reserveId: "none", estimatedCost: 0 }) }, operatorKey: KEY, review: new JournalReviewGate(KEY), log: () => {} });
  const spec = async () => { const all = await service().status(REF, CHAIN); return all.ok ? all.value.stages[0]! : all.error; };
  const pay = async (micros: number, isSettled = true) => {
    const { reserveId } = await reserveSpend(dir, { root, episode: REF, capability: "image.generate", provider: "one", estimate: { currency: "USD", micros } }) as { reserveId: string };
    if (isSettled) await settleSpend(dir, { root, episode: REF, reserveId, cost: { currency: "USD", micros }, basis: "provider" });
  };
  const done = async (text: string) => {
    const claimed = await service().claim(REF, CHAIN, { stage: "spec", rerun: true, principal: "operator" });
    if (!claimed.ok || !claimed.value.leaseId) throw new Error(JSON.stringify(claimed));
    put(`lessons/${dirname(dirname(J))}/artifacts/spec.md`, text);
    await service().complete(REF, CHAIN, "spec", { leaseId: claimed.value.leaseId, principal: "operator", outputs: ["artifacts/spec.md"] });
  };
  const review = (decision: "approved" | "rejected") => service().review(REF, CHAIN, "spec", { decision, principal: "operator", note: "said" });
  const aside = async () => {
    appendFileSync(journal, `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(2 ** 20) } }))}\n`.repeat(31));
    await setJournalAside(root, dir, REF, { people: peopleOf(root, "lessons", { key: KEY }) });
  };

  git("init", "-q", "-b", "main");
  await pay(100);
  await done("first");
  await done("again");
  await review("approved");
  commit();
  git("checkout", "-q", "-b", "theirs");
  await pay(1_000);
  await pay(7, false);
  await review("rejected");
  if (isBoth) await aside();
  commit();
  git("checkout", "-q", "main");
  await pay(15);
  await aside();
  await pay(3);
  commit();
  git("merge", "-q", "-m", "both", "theirs");
  // A unit that is held is still paid for: a call that was under way ends, and another is paid.
  const { open: [late] } = await readBudget(dir, { root });
  await settleSpend(dir, { root, episode: REF, reserveId: late!.reserveId, cost: { currency: "USD", micros: 7 }, basis: "provider" });
  await pay(5_000);
  await pay(9, false);
  const whole = await readBudget(dir, { root });
  expect([whole.spentMicros, whole.reservedMicros, whole.counts.open]).toEqual([6_125, 9, 1]);

  const told = await spec();
  // What git makes of one set aside and one that is not is most often one journal already.
  if (isBoth) expect(told).toMatchObject({ code: "JOURNAL_MERGED", message: expect.stringContaining(`"A journal that two copies were merged in", in docs/running.md`) });
  // Nothing is paid between the copy of the journal and the one written anew.
  expect(SECTION.indexOf("Stop the gateway and every tool on the channel first")).toBeGreaterThan(-1);
  expect(SECTION.indexOf("Stop the gateway and every tool on the channel first")).toBeLessThan(SECTION.indexOf("```sh"));
  const run = COMMANDS.replace(/^J=.*$/m, `J=${J}`).replace("KEEP=HEAD^1 OTHER=HEAD^2", isOther ? "KEEP=HEAD^2 OTHER=HEAD^1" : "KEEP=HEAD^1 OTHER=HEAD^2");
  expect(run).toContain(`J=${J}\nKEEP=HEAD^${isOther ? 2 : 1}`);
  // What a person sent back in the copy that is not kept is shown by them.
  expect(execFileSync("sh", ["-ec", run.replace(/^grep .*$/m, (line) => `${line.split("#")[0]} || true`)], { cwd: channel, encoding: "utf-8" }).includes("approval-rejected")).toBe(!isOther);
  expect(git("status", "--porcelain").trim()).toBe(`M ${J}`);

  for (const isKept of [true, false]) {
    if (!isKept) for (const name of readdirSync(dirname(journal))) if (name.startsWith("events-")) rmSync(join(dirname(journal), name));
    const { spentMicros, reservedMicros, counts } = await readBudget(dir, { root });
    expect([spentMicros, reservedMicros, counts.open]).toEqual([6_125, 9, 1]);
    // Of the copy that is kept, what was decided holds; what the other one sent back does not, and is given again.
    expect(await spec()).toMatchObject(isOther ? { stateReason: expect.stringMatching(/was rejected/) } : { state: "completed" });
  }
  const events = parseJournal(readFileSync(journal, "utf-8"), { strict: true });
  expect(events[0]!.type).toBe("journal-set-aside");
  expect(new Set(events.map(({ id }) => id)).size).toBe(events.length);
  if (!isOther) {
    expect(await review("rejected")).toMatchObject({ ok: true });
    expect(await spec()).toMatchObject({ stateReason: expect.stringMatching(/was rejected/) });
  }
  await done("once more");
  for (const name of ["keep", "other", "now", "spent"]) expect(existsSync(join(channel, `${name}.jsonl`)), name).toBe(false);
}, 30_000);

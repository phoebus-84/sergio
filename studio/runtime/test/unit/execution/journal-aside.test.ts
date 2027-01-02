// A full journal set aside: what every stage is, which take it stands on, what was
// decided and what holds it are the same after it, an attempt is numbered past
// every one there was, and nothing is freer for the agent (ADR-0142).

import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { sentBack } from "@studio/contracts/src/spec-hold.mjs";
import { verifyReceipt } from "@studio/contracts/src/receipt.mjs";
import { accept, decidedBy, listBy, newKey, putList } from "../../../../contracts/test/lib/shared-channel.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import type { ExecutionServiceOptions } from "../../../src/execution/types.js";
import { isUnderWay } from "../../../src/pipeline/who-decides.js";
import { ok, type Result } from "../../../src/result.js";

const OTHER_KEY = "another-isolated-test-key-not-a-real-credential", KEY = "isolated-test-key-not-a-real-credential", MiB = 2 ** 20, CHAIN = "aside-chain";
const UNITS = {
  "an episode": { channel: "lessons", series: "physics", episode: "one" },
  "a film's shot": { channel: "tide", series: "shore", episode: "one" },
};
const FOLDERS = { "an episode": "lessons/series/physics/episodes/one", "a film's shot": "tide/scenes/shore/shots/one" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const stage = (id: string, review: string, after: string[] = [], autopilot = true) => ({
  id, name: id, type: "editorial", description: id, inputs: after.map((of) => ({ contract: `${of}.md`, version: "1.0.0" })), outputs: autopilot ? [{ contract: `${id}.md`, version: "1.0.0" }] : [], gates: { autopilot, review, retry_on_failure: 0 }, depends_on: after,
});
const pipeline = (reviews: Partial<Record<"spec" | "media" | "cut", string>> = {}) => JSON.stringify({ pipeline: { id: CHAIN, version: "1.0.0", description: "Three stages", stages: [
  stage("spec", reviews.spec ?? "human"), stage("media", reviews.media ?? "skill", ["spec"]), stage("cut", reviews.cut ?? "none", ["media"]), stage("attended", "none", [], false),
] } });

/** `named`: under another name, as it had before it was renamed. */
function unit(what: keyof typeof UNITS, text = pipeline(), named?: string) {
  const root = mkdtempSync(join(tmpdir(), "runtime-aside-"));
  roots.push(root);
  const put = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  for (const [file, body] of Object.entries({
    "lessons/channel.md": "# L\n", "lessons/series/physics/episodes/one/episode.json": "{}",
    "tide/film.yaml": "title: T\n", "tide/scenes/shore/scene.yaml": "title: S\n", "tide/scenes/shore/shots/one/shot.yaml": "title: O\n", [`pipelines/${CHAIN}.yaml`]: text,
  })) put(file, body);
  const ref = { ...UNITS[what], ...(named ? { episode: named } : {}) }, dir = named ? join(dirname(join(root, FOLDERS[what])), named) : join(root, FOLDERS[what]);
  mkdirSync(join(dir, "journal"), { recursive: true });
  const journal = join(dir, "journal", "events.jsonl");
  let clock = 0;
  const service = (more: Partial<ExecutionServiceOptions> = {}) => new ExecutionService({
    libraryRoot: root, budget: { maySpend: async () => ok({ reserveId: "none", estimatedCost: 0 }) }, operatorKey: KEY, review: new JournalReviewGate(KEY), now: () => new Date(Date.now() + clock), ...more,
  });
  const svc = service();
  const events = () => parseJournal(readFileSync(journal, "utf-8"), { strict: true });
  let made = 0;
  const claim = async (of: string, more = {}) => value(await svc.claim(ref, CHAIN, { stage: of, rerun: true, principal: "operator", ...more }));
  const done = async (of: string, body = `${of} ${(made += 1)}`) => {
    const { leaseId, attemptNumber, reason } = await claim(of);
    expect(leaseId, reason).toBeTypeOf("string");
    put(`${dir.slice(root.length + 1)}/artifacts/${of}.md`, body);
    const outcome = value(await svc.complete(ref, CHAIN, of, { leaseId: leaseId!, outputs: [`artifacts/${of}.md`], principal: "operator" }));
    return { ...outcome, attemptNumber };
  };
  const failed = async (of: string) => value(await svc.complete(ref, CHAIN, of, { leaseId: (await claim(of)).leaseId!, failed: true, error: "it broke", principal: "operator" }));
  const review = async (of: string, decision: "approved" | "rejected" | "requested", principal: "agent" | "operator" = "operator") => value(await svc.review(ref, CHAIN, of, { decision, principal, ...(decision === "rejected" ? { note: "no" } : {}) }));
  const fill = (to = 31 * MiB) => {
    if (!existsSync(journal)) writeFileSync(journal, "");
    for (let left = to - statSync(journal).size; left > 0; left -= 1_000_000) appendFileSync(journal, `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, data: { change: "written", path: "a", kind: "file", previous: null, origin: "human", pad: "x".repeat(Math.max(1, Math.min(1_000_000, left))) } }))}\n`);
  };
  /** The same with another operator key than the one before. */
  const withKey = (key: string | null) => service({ operatorKey: key, review: new JournalReviewGate(key) });
  const setAside = (more = {}) => setJournalAside(root, dir, ref, { people: peopleOf(root, ref.channel, { key: KEY }), now: () => new Date(Date.now() + clock), ...more });
  const aside = (more = {}) => { fill(); return setAside(more); };
  /** What each caller is told of every stage, and of the take it stands on. */
  const told = async () => {
    const takes = value(await svc.takes(ref, CHAIN));
    return {
      other: value(await withKey(OTHER_KEY).status(ref, CHAIN, { principal: "operator" })).stages,
      agent: value(await svc.status(ref, CHAIN, { principal: "agent" })).stages, person: value(await svc.status(ref, CHAIN, { principal: "operator" })).stages,
      keyless: value(await service({ operatorKey: null, review: new JournalReviewGate(null) }).status(ref, CHAIN, { principal: "agent" })).stages,
      takes: takes.stages.map(({ stageId, selected, drift, reviewOf }) => ({ stageId, selected, drift, reviewOf })), underWay: isUnderWay(dir),
      held: [KEY, OTHER_KEY, null].map((key) => existsSync(journal) ? sentBack(events(), { unit: Object.values(ref).join("/"), people: peopleOf(root, ref.channel, { key, warn: () => {} }) }) : null),
    };
  };
  return { root, ref, dir, journal, svc, service, withKey, put, events, claim, done, failed, review, fill, aside, setAside, told, later: (ms: number) => { clock += ms; } };
}
function value<T>(result: Result<T, unknown>): T {
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return (result as { value: T }).value;
}
type Unit = ReturnType<typeof unit>;

describe.each(Object.keys(UNITS) as (keyof typeof UNITS)[])("%s", (what) => {
  it("numbers an attempt one past the highest there was, and not by how many lines tell of: the kept copy of an older take stays", async () => {
    const u = unit(what, pipeline({ spec: "none" }));
    for (let i = 1; i <= 3; i += 1) expect((await u.done("spec")).attemptNumber).toBe(i);
    const copy = (n: number) => join(u.dir, "attempts/spec", String(n), "artifacts/spec.md");
    const third = readFileSync(copy(3), "utf-8");
    // As a journal is that does not tell of the first two.
    writeFileSync(u.journal, u.events().filter(({ data }) => (data as { attemptNumber: number }).attemptNumber === 3).map((event) => `${JSON.stringify(event)}\n`).join(""));
    expect((await u.done("spec")).attemptNumber).toBe(4);
    expect(readFileSync(copy(3), "utf-8")).toBe(third);
    expect(existsSync(copy(4))).toBe(true);
  });

  /** Each way a unit may stand, and what is done next, which is answered as it would have been. */
  const STANDS: Record<string, (u: Unit) => Promise<unknown>> = {
    "nothing claimed yet": async () => {},
    "a stage claimed": (u) => u.claim("spec"),
    "a claim given back": async (u) => u.svc.complete(u.ref, CHAIN, "spec", { leaseId: (await u.claim("spec")).leaseId!, released: true, principal: "operator" }),
    "a claim that lapsed": async (u) => { await u.claim("spec"); u.later(3 * 60 * 60_000); },
    "a stage that waits for a person": (u) => u.done("spec"),
    "a stage approved": async (u) => { await u.done("spec"); await u.review("spec", "approved"); },
    "a stage sent back": async (u) => { await u.done("spec"); await u.review("spec", "rejected"); },
    "one sent back, done again and not yet decided": async (u) => { await u.done("spec"); await u.review("spec", "rejected"); await u.done("spec"); },
    "one approved and then changed on the disk": async (u) => { await u.done("spec"); await u.review("spec", "rejected"); await u.done("spec"); await u.review("spec", "approved"); writeFileSync(join(u.dir, "artifacts/spec.md"), "by hand"); },
    "one approved again after it was sent back": async (u) => { for (const how of ["approved", "rejected", "approved"] as const) { await u.done("spec"); await u.review("spec", how); u.later(1_000); } },
    "an agent's approval of its own stage": async (u) => { await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); await u.review("media", "approved", "agent"); await u.done("cut"); },
    "an agent's rejection of its own stage": async (u) => { await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); await u.review("media", "rejected", "agent"); },
    "a stage done twice, and the first take chosen by a person": async (u) => { for (let i = 0; i < 3; i += 1) await u.done("spec"); value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "operator" })); },
    "a take chosen and the stage run again beside it": async (u) => { for (let i = 0; i < 2; i += 1) await u.done("spec"); value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "operator" })); await u.done("spec"); await u.review("spec", "approved"); },
    "a stage that is stale": async (u) => { await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); await u.review("media", "approved", "agent"); await u.done("cut"); await u.done("spec"); await u.review("spec", "approved"); expect(value(await u.svc.status(u.ref, CHAIN)).stages.filter(({ state }) => state === "stale").map(({ stageId }) => stageId)).toEqual(["media", "cut"]); },
    "a take chosen again with another key than before": async (u) => {
      for (let i = 0; i < 2; i += 1) await u.done("spec");
      value(await u.withKey(OTHER_KEY).select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "operator" }));
      await u.done("spec");
      value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "agent" }));
    },
    "a take chosen again after the unit was renamed": async (u) => {
      const was = unit(what, pipeline(), "before");
      for (let i = 0; i < 2; i += 1) await was.done("spec");
      value(await was.svc.select(was.ref, CHAIN, "spec", { attemptNumber: 1, principal: "operator" }));
      rmSync(u.dir, { recursive: true });
      cpSync(was.dir, u.dir, { recursive: true });
      await u.done("spec");
      value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "agent" }));
    },
    "what was sent back twice, of which the first is there again, where nobody is asked now": async (u) => {
      await u.done("spec"); await u.review("spec", "approved");
      for (const text of ["one", "two"]) { await u.done("media", text); await u.review("media", "rejected", "agent"); }
      await u.done("media", "one");
      u.put(`pipelines/${CHAIN}.yaml`, pipeline({ media: "none" }));
      writeFileSync(join(u.dir, "pipeline.yaml"), `pipeline: ${CHAIN}\n`);
      expect(value(await u.svc.status(u.ref, CHAIN)).stages.find(({ stageId }) => stageId === "media")!.stateReason).toMatch(/was rejected: no/);
    },
    "the same, answered by a person, which who holds no key cannot tell": async (u) => {
      await u.done("spec"); await u.review("spec", "approved");
      for (const text of ["one", "two"]) { await u.done("media", text); await u.review("media", "rejected", "agent"); }
      await u.review("media", "approved");
      await u.done("media", "one");
      u.put(`pipelines/${CHAIN}.yaml`, pipeline({ media: "none" }));
      writeFileSync(join(u.dir, "pipeline.yaml"), `pipeline: ${CHAIN}\n`);
      const { keyless, person } = await u.told();
      expect([keyless, person].map((stages) => stages.find(({ stageId }) => stageId === "media")!.stateReason ?? null)).toEqual([expect.stringMatching(/was rejected: no/), null]);
    },
    "sent back by the agent, approved by it and then by a person, where nobody is asked now": async (u) => {
      await u.done("spec"); await u.review("spec", "approved"); await u.done("media");
      await u.review("media", "rejected", "agent"); await u.review("media", "approved", "agent"); await u.review("media", "approved");
      u.put(`pipelines/${CHAIN}.yaml`, pipeline({ media: "none" }));
      writeFileSync(join(u.dir, "pipeline.yaml"), `pipeline: ${CHAIN}\n`);
      expect((await u.told()).keyless.find(({ stageId }) => stageId === "media")!.stateReason).toBeUndefined();
    },
    "a take chosen with one key and another with the next: each key is shown its own": async (u) => {
      for (let i = 0; i < 2; i += 1) await u.done("spec");
      value(await u.withKey(OTHER_KEY).select(u.ref, CHAIN, "spec", { attemptNumber: 1, principal: "operator" }));
      value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 2, principal: "operator" }));
      const { person, other } = await u.told();
      expect([person, other].map((stages) => stages.find(({ stageId }) => stageId === "spec")!.take)).toMatchObject([{ attemptNumber: 2, locked: true }, { attemptNumber: 1, locked: true }]);
    },
    "a spec sent back, approved with one key and again with the next: each key is shown that it holds no more": async (u) => {
      await u.done("spec");
      for (const [svc, decision] of [[u.svc, "rejected"], [u.withKey(OTHER_KEY), "approved"], [u.svc, "approved"]] as const) {
        u.later(1_000);
        value(await svc.review(u.ref, CHAIN, "spec", { decision, principal: "operator", ...(decision === "rejected" ? { note: "no" } : {}) }));
      }
      expect((await u.told()).held).toEqual([null, null, null]);
    },
    "a stage that failed once": (u) => u.failed("spec"),
    "a stage that failed as often as it may": async (u) => { await u.done("spec"); for (let i = 0; i < 3; i += 1) await u.failed("spec"); },
    "one try more granted": async (u) => { await u.done("spec"); await u.done("spec"); for (let i = 0; i < 3; i += 1) await u.failed("spec"); expect(value(await u.svc.grantRetry(u.ref, CHAIN, "spec", { principal: "operator", afterAttempt: 7, note: "mended" })).status).toBe("retry_granted"); },
  };
  it.each(Object.entries(STANDS))("%s: each stage is told as it was, to the agent, to a person and to who holds no key, twice over", async (_stands, make) => {
    const u = unit(what);
    for (let i = 0; i < 2; i += 1) await u.done("spec", "earlier"); // a history that is in force no more
    await u.review("spec", "approved");
    await make(u);
    u.fill();
    const before = await u.told();
    for (let round = 0; round < 2; round += 1) {
      const numbers = u.events();
      const { aside } = await u.aside();
      expect(await u.told()).toEqual(before);
      const now = u.events();
      expect(now[0]!.type).toBe("journal-set-aside");
      // What a person signed is there as it was, and shown by their key.
      for (const event of now.slice(1)) {
        expect(numbers).toContainEqual(event);
        if ((event.data as { signature?: string }).signature) expect([KEY, OTHER_KEY].some((key) => verifyReceipt(event.data as object, key))).toBe(true);
      }
      expect(readFileSync(join(u.dir, aside.file)).length).toBe(aside.bytes);
      expect(statSync(u.journal).size).toBeLessThan(MiB);
    }
    // What comes next is what would have: the same claims are taken or refused, and the next number is past them all.
    const claimed = value(await u.svc.claim(u.ref, CHAIN, { stage: "spec", rerun: true, principal: "agent" }));
    const was = before.agent.find(({ stageId }) => stageId === "spec")!;
    const mayRun = was.status !== "running" && !(was.status === "failed" && _stands.includes("as often"));
    expect(claimed.status, claimed.reason).toBe(mayRun ? "claimed" : "blocked");
    if (claimed.status === "claimed") expect(claimed.attemptNumber).toBe(was.attempts + 1);
  }, 60_000);

  it.each(["before the limit was reached", "once it was", "after a try more was granted", "after that one was used", "after the claim it was for was given back"])("the limit of a stage's tries, and a try more that was signed, hold as they would have: set aside %s", async (when) => {
    /** One history, and what comes of it: with its journal set aside at the moment, and with it left as it is. */
    const course = async (isSetAside: boolean) => {
      const u = unit(what), said: unknown[] = [];
      const moment = async (now: string) => { if (isSetAside && now === when) await u.aside(); };
      const tried = async (then: "fails" | "is given back") => {
        const { status, reasonCode, attemptNumber, leaseId } = value(await u.svc.claim(u.ref, CHAIN, { stage: "spec", principal: "agent" }));
        said.push([status, reasonCode, attemptNumber]);
        if (leaseId) said.push(value(await u.svc.complete(u.ref, CHAIN, "spec", { leaseId, principal: "agent", ...(then === "fails" ? { failed: true, error: "it broke" } : { released: true }) })).status);
      };
      for (let i = 0; i < 2; i += 1) await u.done("spec");
      await u.failed("spec");
      await moment("before the limit was reached");
      await tried("fails");
      await moment("once it was");
      await tried("fails");
      const status = async () => value(await u.svc.status(u.ref, CHAIN, { principal: "agent" })).stages.find(({ stageId }) => stageId === "spec")!;
      const stands = await status();
      said.push([stands.state, stands.attempts]);
      said.push(value(await u.svc.grantRetry(u.ref, CHAIN, "spec", { principal: "operator", afterAttempt: stands.attempts, note: "mended" })).status);
      await moment("after a try more was granted");
      if (when.startsWith("after the claim")) { await tried("is given back"); await moment("after the claim it was for was given back"); }
      await tried("fails");
      await moment("after that one was used");
      // It was for one try, and no line of it gives another.
      await tried("fails");
      await tried("fails");
      const signed = u.events().filter(({ type }) => type === "stage-retry-granted");
      for (const { data } of signed) expect(verifyReceipt(data as object, KEY)).toBe(true);
      return said;
    };
    const left = await course(false);
    expect(left.slice(-2)).toEqual([["blocked", expect.anything(), undefined], ["blocked", expect.anything(), undefined]]);
    expect(await course(true)).toEqual(left);
  }, 60_000);

  /** Nothing goes on in `u`, by whoever asks, and its journal is not set aside, whatever its length: each says why, and changes nothing. */
  const held = async (u: Unit) => {
    const was = readFileSync(u.journal), there = readdirSync(join(u.dir, "journal"));
    const error = { code: "JOURNAL_MERGED", message: expect.stringMatching(/two copies of the channel were merged.*"A journal that two copies were merged in", in docs\/running.md/) };
    for (const principal of ["agent", "operator"] as const) {
      expect(await u.svc.status(u.ref, CHAIN, { principal })).toMatchObject({ ok: false, error });
      for (const of of ["spec", "media"]) expect(await u.svc.claim(u.ref, CHAIN, { stage: of, rerun: true, principal })).toMatchObject({ ok: false, error });
      // Of a stage that declares no review there is nothing to decide, and that is said first.
      const decided = await u.svc.review(u.ref, CHAIN, "spec", { decision: "approved", principal });
      expect(decided).toMatchObject(decided.ok ? { value: { status: "blocked", reason: expect.stringMatching(/declares no review/) } } : { error });
    }
    for (const dryRun of [true, false]) await expect(u.setAside({ dryRun })).rejects.toMatchObject(error);
    expect(readFileSync(u.journal).equals(was)).toBe(true);
    expect(readdirSync(join(u.dir, "journal"))).toEqual(there);
  };

  /** What two copies of the unit do, each on its own, once one of them has set its journal aside: by `seed`, or as it is said. */
  const COPIES: Record<string, { ours: (u: Unit) => Promise<unknown>; theirs: (u: Unit) => Promise<unknown>; isBoth?: boolean }> = {
    "neither doing more": { ours: async () => {}, theirs: async () => {} },
    "one having gone on with the old journal": { ours: async () => {}, theirs: async (u) => { await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); } },
    "a person having sent it back in the new one": { ours: async (u) => { await u.review("spec", "rejected"); }, theirs: async (u) => { await u.done("media"); } },
    "both having done the stage again": { ours: async (u) => { await u.done("spec"); await u.review("spec", "rejected"); }, theirs: async (u) => { await u.done("spec"); await u.review("spec", "approved"); } },
    "both being at work on it": { ours: (u) => u.claim("spec"), theirs: (u) => u.claim("spec") },
  };
  const walked = (seed: number) => {
    let state = seed * 7_919;
    const pick = <T>(some: readonly T[]): T => { state = (state * 1103515245 + 12345) % 2 ** 31; return some[(state >> 8) % some.length]!; };
    return async (u: Unit) => {
      for (let step = 0; step < 8; step += 1) {
        u.later(pick([0, 1_000, 60_000]));
        const of = pick(["spec", "spec", "media"]), principal = pick(["agent", "operator"] as const);
        await pick([
          async () => {
            const claimed = await u.svc.claim(u.ref, CHAIN, { stage: of, rerun: true, principal });
            if (!claimed.ok || !claimed.value.leaseId) return;
            u.put(`${u.dir.slice(u.root.length + 1)}/artifacts/${of}.md`, `${of} ${seed} ${step}`);
            await u.svc.complete(u.ref, CHAIN, of, { leaseId: claimed.value.leaseId, principal, ...pick([{ outputs: [`artifacts/${of}.md`] }, { outputs: [`artifacts/${of}.md`] }, { failed: true, error: "it broke" }]) });
          },
          () => u.svc.review(u.ref, CHAIN, of, { decision: pick(["approved", "rejected"] as const), principal }),
          () => u.svc.select(u.ref, CHAIN, of, { attemptNumber: pick([1, 2, 3, 4]), principal }),
        ])();
      }
    };
  };
  for (const seed of [1, 2, 3, 4, 5, 6]) COPIES[`${seed % 2 ? "both set aside, " : ""}each on a walk of its own (${seed})`] = { ours: walked(seed), theirs: walked(seed + 100), isBoth: seed % 2 === 1 };

  // 31 MiB of a journal are written, and read, some thirty times here.
  it.each(Object.entries(COPIES))("two copies merged by git, %s: what is told is what one journal with both their lines would say; where that cannot be, the unit is held, and its journal not set aside", async (_copies, { ours, theirs, isBoth }) => {
    const u = unit(what), line = (text: string) => text.split("\n").filter((one) => one !== "");
    for (let i = 0; i < 2; i += 1) { await u.done("spec", `first ${i}`); await u.review("spec", i === 0 ? "rejected" : "approved"); }
    u.fill();
    const base = readFileSync(u.journal, "utf-8"), files = join(u.root, "merged");
    mkdirSync(files);
    const before = isBoth ? 1 + (await u.aside()).carried.lines : line(base).length;
    await theirs(u);
    const other = readFileSync(u.journal, "utf-8");
    writeFileSync(u.journal, base);
    const { aside, carried: { lines } } = await u.aside();
    await ours(u);
    const own = readFileSync(u.journal, "utf-8");
    const added = { ours: line(own).slice(1 + lines), theirs: line(other).slice(before) };
    for (const [first, second] of [["ours", "theirs"], ["theirs", "ours"]] as const) {
      const texts = { ours: own, theirs: other };
      for (const [name, text] of [["a", texts[first]], ["base", base], ["b", texts[second]]] as const) writeFileSync(join(files, name), text);
      const merged = execFileSync("git", ["merge-file", "-p", "--union", "a", "base", "b"], { cwd: files, maxBuffer: 2 ** 28, encoding: "utf-8" });
      // As it would be had nobody set one aside: the old journal, and what each added, in the order of the file.
      writeFileSync(u.journal, `${base}${[...added[first], ...added[second]].map((one) => `${one}\n`).join("")}`);
      const asItStands = (await u.svc.status(u.ref, CHAIN)).ok ? await u.told() : null;
      for (const isKept of [true, false]) {
        writeFileSync(u.journal, merged);
        const kept = join(u.dir, aside.file), text = readFileSync(kept);
        if (!isKept) rmSync(kept);
        const now = await u.svc.status(u.ref, CHAIN);
        if (!now.ok) {
          await held(u);
          writeFileSync(kept, text);
          continue;
        }
        if (asItStands) expect(await u.told()).toEqual(asItStands);
        // And it goes on: the next claim is taken, and numbered past all there were.
        const highest = Math.max(...[...line(base), ...added.ours, ...added.theirs].map((one) => JSON.parse(one) as { type: string; data: { stageId?: string; attemptNumber?: number } }).filter(({ type, data }) => type === "stage-leased" && data.stageId === "spec").map(({ data }) => data.attemptNumber!));
        u.later(3 * 60 * 60_000);
        const claimed = value(await u.svc.claim(u.ref, CHAIN, { stage: "spec", rerun: true, principal: "operator" }));
        if (claimed.status !== "claimed") expect(claimed.reasonCode, claimed.reason).toBe("retry-limit");
        else expect(claimed.attemptNumber).toBe(highest + 1);
        u.later(-3 * 60 * 60_000);
        rmSync(join(u.dir, ".locks"), { recursive: true, force: true }); // of a claim that the journal put back does not have
        writeFileSync(kept, text);
      }
    }
  }, 60_000);

  /** Two copies of `u` that each do what is said, from where it is; what each has then, and where both began. */
  const copiesOf = async (u: Unit, ...each: (() => Promise<unknown>)[]) => {
    const base = readFileSync(u.journal, "utf-8"), texts: string[] = [];
    for (const work of each) {
      writeFileSync(u.journal, base);
      rmSync(join(u.dir, ".locks"), { recursive: true, force: true });
      await work();
      texts.push(readFileSync(u.journal, "utf-8"));
    }
    rmSync(join(u.dir, ".locks"), { recursive: true, force: true });
    return { base, texts };
  };
  const stageOf = async (u: Unit, id: string) => value(await u.svc.status(u.ref, CHAIN)).stages.find(({ stageId }) => stageId === id)!;
  const git = (u: Unit, base: string, ours: string, theirs: string) => {
    for (const [name, text] of Object.entries({ ours, base, theirs })) writeFileSync(join(u.root, name), text);
    return execFileSync("git", ["merge-file", "-p", "--union", "ours", "base", "theirs"], { cwd: u.root, maxBuffer: 2 ** 28, encoding: "utf-8" });
  };
  const line = (type: "stage-leased" | "stage-started" | "stage-released" | "stage-failed" | "attempt-recorded", u: Unit, data: Record<string, unknown>) => `${JSON.stringify(buildJournalEvent({ type, actor: "runtime", episode: u.ref, data }))}\n`;

  it("what a person sent back on another copy holds, however many lines were left behind, and so does one from a clock that was behind", async () => {
    const u = unit(what);
    await u.done("spec");
    const many = Array.from({ length: 1_700 }, (_, i) => { const of = { stageId: "spec", leaseId: `l${i}`, attemptNumber: i + 2 }; return line("stage-leased", u, { ...of, ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }) + line("stage-started", u, of) + line("stage-released", u, of); });
    appendFileSync(u.journal, many.join(""));
    await u.done("spec");
    await u.review("spec", "approved");
    u.later(1_000);
    // The other copy's is written before this one's journal is set aside.
    const { base, texts: [theirs, ours] } = await copiesOf(u, () => u.review("spec", "rejected"), () => u.aside());
    expect(JSON.parse(ours!.slice(0, ours!.indexOf("\n"))).data.left).toEqual({ ids: "", whole: false });
    const late = theirs!.slice(base.length);
    writeFileSync(u.journal, `${ours}${late}`);
    // Nothing is guessed of a line that is not named: what a person decided is in force, however old it looks.
    expect((await stageOf(u, "spec")).stateReason).toMatch(/was rejected: no/);
    expect((await stageOf(u, "media")).state).toBe("blocked");
    // But a line of an attempt that was left behind is known by its number.
    appendFileSync(u.journal, many[3]!);
    await held(u);
  }, 30_000);

  it("what was left behind and is back is told by its number where it has no name, though the clock of who set the journal aside was behind", async () => {
    const u = unit(what, pipeline({ spec: "none" }));
    await u.done("spec"); await u.done("spec", "again"); await u.review("spec", "rejected");
    const { base, texts: [ours] } = await copiesOf(u, () => u.aside());
    const [first, ...rest] = ours!.trimEnd().split("\n"), data = { ...(JSON.parse(first!) as { data: object }).data, left: { ids: "", whole: false } };
    const behind = [JSON.stringify({ ...JSON.parse(first!) as object, id: `evt_0${"0".repeat(25)}`, data }), ...rest];
    writeFileSync(u.journal, `${behind.join("\n")}\n`);
    expect((await u.svc.status(u.ref, CHAIN)).ok).toBe(true);
    writeFileSync(u.journal, `${[...behind, ...base.trimEnd().split("\n").filter((one) => !rest.includes(one))].join("\n")}\n`);
    await held(u);
  });

  it("where both copies set theirs aside, and an approval from before meets what a person sent back, the unit is held, whichever is first in the file", async () => {
    const u = unit(what);
    await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); await u.review("media", "approved", "agent");
    const approve = () => u.review("media", "approved", "agent"), reject = () => u.review("media", "rejected");
    for (const [ours, theirs] of [[[approve, reject], []], [[reject], [approve]]] as const) {
      const { base, texts: [a, b] } = await copiesOf(u, async () => { for (const work of ours) await work(); await u.aside(); }, async () => { for (const work of theirs) await work(); await u.aside(); });
      for (const [first, second] of [[a!, b!], [b!, a!]] as const) for (const text of [git(u, base, first, second), `${first}${second}`]) {
        writeFileSync(u.journal, text);
        await held(u);
      }
      writeFileSync(u.journal, base);
    }
  }, 30_000);

  it("where both copies were at work on a stage nobody reviews, and what was built on it was done, the unit is held, whichever is first in the file", async () => {
    const u = unit(what, pipeline({ spec: "none", media: "skill" }));
    for (const of of ["spec", "media", "cut"]) { await u.done(of); if (of === "media") await u.review(of, "approved", "agent"); }
    const { base, texts: [a, b] } = await copiesOf(u, async () => { await u.aside(); await u.claim("spec"); }, async () => { await u.aside(); await u.done("spec", "theirs"); });
    for (const [first, second] of [[a!, b!], [b!, a!]] as const) {
      writeFileSync(u.journal, git(u, base, first, second));
      await held(u);
    }
  }, 30_000);

  it("with the clock put back before a claim that was taken once another had lapsed, nothing is told and nothing set aside, and it is the clock that is named; put right, all goes on", async () => {
    const u = unit(what, pipeline({ spec: "none" })), hours = 6 * 60 * 60_000;
    const lapsed = async () => { await u.claim("spec"); u.later(hours); await u.done("spec"); };
    const isBehind = async () => {
      u.later(-hours);
      const was = readFileSync(u.journal);
      expect(await u.svc.status(u.ref, CHAIN)).toMatchObject({ ok: false, error: { code: "REPLAY_INVALID" } });
      u.fill();
      for (const dryRun of [true, false]) await expect(u.setAside({ dryRun })).rejects.toMatchObject({ code: "JOURNAL_STAGE_UNTOLD", details: { stageId: "spec" }, message: expect.stringMatching(/the clock is behind them, set it right and ask again/) });
      writeFileSync(u.journal, was);
      u.later(hours);
      return u.told();
    };
    await lapsed();
    await isBehind();
    // The same once it was set aside: it is no merge.
    await u.aside();
    await lapsed();
    const before = await isBehind();
    await u.aside();
    expect(await u.told()).toEqual(before);
  });

  it("a stage that an earlier engine ended last is stale after as before", async () => {
    const u = unit(what, pipeline({ spec: "none", media: "none" }));
    await u.done("spec"); await u.done("media"); await u.done("spec", "changed");
    const of = { stageId: "media", leaseId: "old", attemptNumber: 2 };
    appendFileSync(u.journal, line("stage-leased", u, { ...of, ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }) + line("stage-started", u, of) + line("attempt-recorded", u, { ...of, outcome: "success", outputs: [] }));
    const before = await u.told();
    expect(before.agent.find(({ stageId }) => stageId === "media")!.state).toBe("stale");
    await u.aside();
    expect(await u.told()).toEqual(before);
  });

  it("a stage that was stale before it ever ran is so after as before, once an earlier engine ends it", async () => {
    const u = unit(what, pipeline({ spec: "none", media: "none" }));
    await u.done("spec"); await u.done("spec", "changed");
    const of = { stageId: "media", leaseId: "old", attemptNumber: 1 };
    const ended = line("stage-leased", u, { ...of, ttlMs: 1, expiresAt: "2099-01-01T00:00:00.000Z", holder: "h" }) + line("stage-started", u, of) + line("attempt-recorded", u, { ...of, outcome: "success", outputs: [] });
    const { texts: [left, aside] } = await copiesOf(u, async () => {}, () => u.aside());
    const [was, is] = [await (async () => { writeFileSync(u.journal, left! + ended); return u.told(); })(), await (async () => { writeFileSync(u.journal, aside! + ended); return u.told(); })()];
    expect(was.agent.find(({ stageId }) => stageId === "media")!.state).toBe("stale");
    expect(is.agent).toEqual(was.agent);
  });

  it("a line that was left behind and is back without its claim holds the unit", async () => {
    const u = unit(what, pipeline({ spec: "none" }));
    await u.done("spec"); await u.done("spec");
    const end = u.events().find(({ type }) => type === "stage-completed");
    await u.aside();
    appendFileSync(u.journal, `${JSON.stringify(end)}\n`);
    await held(u);
  });

  it("a take that is in a journal set aside alone is not chosen, and that is what is said of it", async () => {
    const u = unit(what, pipeline({ spec: "none" }));
    for (let i = 0; i < 3; i += 1) await u.done("spec");
    const { aside } = await u.aside();
    const choose = async (attemptNumber: number) => value(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber, principal: "operator" }));
    expect(await choose(1)).toMatchObject({ status: "blocked", reason: expect.stringContaining(`attempt 1 of "spec" is in a journal that was set aside (${aside.file}), and can be chosen no more: what it made is under attempts/spec/1/`) });
    expect((await choose(9)).reason).toMatch(/has no candidate from attempt 9: it never completed/);
  });

  it("is under way for as long as it is there, whatever was carried", async () => {
    const u = unit(what);
    u.fill();
    expect(isUnderWay(u.dir)).toBe(false);
    await u.aside();
    expect(u.events()).toHaveLength(1);
    expect(isUnderWay(u.dir)).toBe(true);
  });

  /** Steps taken at random, the same at each run of the test: what nobody thought to list. */
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("whatever a person and the agent did of it, in any order: told as it was (%i)", async (seed) => {
    let state = seed * 7919;
    const pick = <T>(some: readonly T[]): T => { state = (state * 1103515245 + 12345) % 2 ** 31; return some[(state >> 8) % some.length]!; };
    const u = unit(what, pipeline({ spec: pick(["human", "skill", "none"]), media: pick(["human", "skill", "none"]) }));
    const other = u.withKey(OTHER_KEY); // the key there was before, or the one there is now
    const any = (of: string) => u.svc.claim(u.ref, CHAIN, { stage: of, rerun: true, principal: "operator" }).then((answer) => (answer.ok ? answer.value.leaseId : undefined));
    for (let step = 0; step < 40; step += 1) {
      const of = pick(["spec", "spec", "media", "cut"]), principal = pick(["agent", "operator"] as const);
      u.later(pick([0, 1_000, 60_000, 60_000, 3 * 60 * 60_000]));
      await pick([
        async () => {
          const leaseId = await any(of);
          if (!leaseId) return;
          u.put(`${FOLDERS[what]}/artifacts/${of}.md`, `${of} ${pick(["a", "b", step])}`);
          const end = pick([{ outputs: [`artifacts/${of}.md`] }, { outputs: [`artifacts/${of}.md`] }, { failed: true, error: "no" }, { released: true }, null]);
          if (end) await u.svc.complete(u.ref, CHAIN, of, { leaseId, principal: "operator", ...end });
        },
        () => pick([u.svc, u.svc, other]).review(u.ref, CHAIN, of, { decision: pick(["approved", "rejected", "requested"] as const), principal }),
        () => pick([u.svc, u.svc, other]).review(u.ref, CHAIN, of, { decision: pick(["approved", "rejected"] as const), principal: "operator" }),
        () => pick([u.svc, u.svc, other]).select(u.ref, CHAIN, of, { attemptNumber: pick([1, 2, 3]), principal }),
        () => u.svc.grantRetry(u.ref, CHAIN, of, { principal: "operator", afterAttempt: pick([1, 2, 3, 4, 5]), note: "again" }),
      ])();
    }
    u.fill();
    // One where nothing was begun is under way from then on, by the first line alone.
    const before = { ...await u.told(), underWay: true };
    await u.aside();
    expect(await u.told()).toEqual(before);
    const carried = u.events().length;
    await u.aside();
    expect(await u.told()).toEqual(before);
    expect(u.events().length).toBeLessThanOrEqual(carried);
  }, 60_000);
});

describe("a channel that several people decide in", () => {
  /** The last line, a decision by who holds `key`, signed so that whoever has the list can check it, and not by their receipt alone. */
  const openly = (u: Pick<Unit, "journal">, key: string, list: Parameters<typeof decidedBy>[2]) => {
    const lines = readFileSync(u.journal, "utf-8").trimEnd().split("\n"), at = lines.findIndex((_, i) => lines.slice(i).every((one) => !/"type":"approval-/.test(one)));
    const index = at < 0 ? lines.length - 1 : at - 1, event = JSON.parse(lines[index]!) as { data: Record<string, unknown> };
    const { signature: _own, ...said } = event.data;
    lines[index] = JSON.stringify({ ...event, data: decidedBy(said, key, list) });
    writeFileSync(u.journal, `${lines.join("\n")}\n`);
  };
  /** A unit, and who reads it: Ada, who made the channel's list; Bea and Cal, who are in it; Eve, who holds a key of their own and has accepted no list; who holds no key; and the agent. */
  const shared = (what: keyof typeof UNITS, text?: string) => {
    const u = unit(what, text), keys = mkdtempSync(join(tmpdir(), "runtime-aside-keys-"));
    roots.push(keys);
    const [ada, bea, cal, eve] = [newKey(keys), newKey(keys), newKey(keys), newKey(keys)];
    const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }, { key: cal, name: "Cal" }]);
    putList(u.root, u.ref.channel, list);
    for (const key of [ada, bea, cal]) accept(u.root, key, [[u.ref.channel, list]]);
    const of = (key: string | null) => u.service({ operatorKey: key, review: new JournalReviewGate(key), log: () => {} });
    const told = async () => Object.fromEntries(await Promise.all(Object.entries({ ada, bea, cal, eve, nobody: null, agent: ada }).map(async ([who, key]) => {
      const [status, takes] = [await of(key).status(u.ref, CHAIN, { principal: key && who !== "agent" ? "operator" : "agent" }), await of(key).takes(u.ref, CHAIN)];
      return [who, [status, value(takes).stages.map(({ stageId, selected, drift, reviewOf }) => ({ stageId, selected, drift, reviewOf }))]];
    })));
    const aside = (key: string) => { u.fill(); return u.setAside({ people: peopleOf(u.root, u.ref.channel, { key, warn: () => {} }) }); };
    /** Cal approves it, as whoever has the list can check. */
    const approvedByCal = async (stageId: string) => {
      value(await of(cal).review(u.ref, CHAIN, stageId, { decision: "approved", principal: "operator" }));
      openly(u, cal, list);
    };
    return { ...u, ada, bea, cal, eve, of, told, aside, approvedByCal };
  };
  type Told = Record<string, [{ ok: true; value: { stages: { stageId: string; state: string; stateReason?: string }[] } }, unknown]>;
  const mediaOf = (told: unknown, who: string) => (told as Told)[who]![0].value.stages.find(({ stageId }) => stageId === "media")!;

  it.each(Object.keys(UNITS) as (keyof typeof UNITS)[])("%s: who does not know whose an approval is goes by the agent's before it, after its journal is set aside by another as before", async (what) => {
    const u = shared(what, pipeline({ spec: "none" }));
    await u.done("spec"); await u.done("media"); await u.review("media", "approved", "agent");
    await u.approvedByCal("media");
    const before = await u.told();
    expect([mediaOf(before, "ada").state, mediaOf(before, "eve").state]).toEqual(["completed", "completed"]);
    await u.aside(u.ada);
    expect(await u.told()).toEqual(before);
  }, 30_000);

  it.each(Object.keys(UNITS) as (keyof typeof UNITS)[])("%s: and what the agent sent back, which that approval answers for the others alone, is sent back still", async (what) => {
    const u = shared(what, pipeline({ spec: "none" }));
    await u.done("spec");
    for (const text of ["one", "two"]) { await u.done("media", text); await u.review("media", "rejected", "agent"); }
    await u.approvedByCal("media");
    await u.done("media", "one");
    u.put(`pipelines/${CHAIN}.yaml`, pipeline({ spec: "none", media: "none" }));
    writeFileSync(join(u.dir, "pipeline.yaml"), `pipeline: ${CHAIN}\n`);
    const before = await u.told();
    expect([mediaOf(before, "ada").stateReason ?? null, mediaOf(before, "eve").stateReason]).toEqual([null, expect.stringMatching(/was rejected/)]);
    await u.aside(u.ada);
    expect(await u.told()).toEqual(before);
  }, 30_000);

  // The last three found something: what a reader with a key of their own went by was left behind.
  it.each([1, 2, 3, 4, 5, 13, 36, 54])("whoever of them sets it aside: told as it was to each, and to who holds no key (%i)", async (seed) => {
    let state = seed * 104_729;
    const pick = <T>(some: readonly T[]): T => { state = (state * 1103515245 + 12345) % 2 ** 31; return some[(state >> 8) % some.length]!; };
    const u = unit("an episode", pipeline({ spec: pick(["human", "skill", "none"]), media: pick(["human", "skill", "none"]) }));
    const keys = mkdtempSync(join(tmpdir(), "runtime-aside-keys-"));
    roots.push(keys);
    const [ada, bea, eve] = [newKey(keys), newKey(keys), newKey(keys)];
    const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }]);
    const of = (key: string | null) => u.service({ operatorKey: key, review: new JournalReviewGate(key), log: () => {} });
    const isSharedAt = pick([0, 12, 24]);
    for (let step = 0; step < 36; step += 1) {
      if (step === isSharedAt) { putList(u.root, "lessons", list); accept(u.root, bea, [["lessons", list]]); }
      const key = pick([ada, ada, bea, eve]), svc = of(key), stageId = pick(["spec", "spec", "media"]);
      u.later(pick([0, 1_000, 60_000]));
      await pick([
        async () => {
          const claimed = await svc.claim(u.ref, CHAIN, { stage: stageId, rerun: true, principal: "operator" });
          if (!claimed.ok || !claimed.value.leaseId) return;
          u.put(`${FOLDERS["an episode"]}/artifacts/${stageId}.md`, `${stageId} ${step}`);
          await svc.complete(u.ref, CHAIN, stageId, { leaseId: claimed.value.leaseId, principal: "operator", outputs: [`artifacts/${stageId}.md`] });
        },
        () => svc.review(u.ref, CHAIN, stageId, { decision: pick(["approved", "rejected"] as const), principal: "agent" }),
        async () => {
          const said = await svc.review(u.ref, CHAIN, stageId, { decision: pick(["approved", "rejected"] as const), principal: "operator" });
          if (said.ok && ["approved", "rejected"].includes(said.value.status) && step >= isSharedAt && pick([true, false])) openly(u, key, list);
        },
        () => svc.select(u.ref, CHAIN, stageId, { attemptNumber: pick([1, 2, 3, 4]), principal: pick(["operator", "operator", "agent"] as const) }),
      ])();
    }
    u.fill();
    const told = async () => Promise.all([ada, bea, eve, null].map(async (key) => {
      const [status, takes] = [await of(key).status(u.ref, CHAIN, { principal: key ? "operator" : "agent" }), await of(key).takes(u.ref, CHAIN)];
      return [status, value(takes).stages.map(({ stageId, selected, drift, reviewOf }) => ({ stageId, selected, drift, reviewOf }))];
    }));
    const before = await told();
    await u.aside({ people: peopleOf(u.root, "lessons", { key: pick([ada, bea]), warn: () => {} }) });
    expect(await told()).toEqual(before);
  }, 60_000);
});

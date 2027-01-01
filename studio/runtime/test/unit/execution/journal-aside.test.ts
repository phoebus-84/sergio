// A full journal set aside: what every stage is, which take it stands on, what was
// decided and what holds it are the same after it, an attempt is numbered past
// every one there was, and nothing is freer for the agent (ADR-0142).

import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { sentBack } from "@studio/contracts/src/spec-hold.mjs";
import { verifyReceipt } from "@studio/contracts/src/receipt.mjs";
import { accept, listBy, newKey, putList } from "../../../../contracts/test/lib/shared-channel.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import type { ExecutionServiceOptions } from "../../../src/execution/types.js";
import { isUnderWay } from "../../../src/pipeline/who-decides.js";
import { ok, type Result } from "../../../src/result.js";

const KEY = "isolated-test-key-not-a-real-credential", MiB = 2 ** 20, CHAIN = "aside-chain";
const UNITS = {
  "an episode": { channel: "lessons", series: "physics", episode: "one" },
  "a film's shot": { channel: "tide", series: "shore", episode: "one" },
};
const FOLDERS = { "an episode": "lessons/series/physics/episodes/one", "a film's shot": "tide/scenes/shore/shots/one" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const stage = (id: string, review: string, after: string[] = [], autopilot = true) => ({
  id, name: id, type: "editorial", description: id, inputs: [], outputs: [], gates: { autopilot, review, retry_on_failure: 0 }, depends_on: after,
});
const pipeline = (reviews: Partial<Record<"spec" | "media" | "cut", string>> = {}) => JSON.stringify({ pipeline: { id: CHAIN, version: "1.0.0", description: "Three stages", stages: [
  stage("spec", reviews.spec ?? "human"), stage("media", reviews.media ?? "skill", ["spec"]), stage("cut", reviews.cut ?? "none", ["media"]), stage("attended", "none", [], false),
] } });

function unit(what: keyof typeof UNITS, text = pipeline()) {
  const root = mkdtempSync(join(tmpdir(), "runtime-aside-"));
  roots.push(root);
  const put = (file: string, body: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
  for (const [file, body] of Object.entries({
    "lessons/channel.md": "# L\n", "lessons/series/physics/episodes/one/episode.json": "{}",
    "tide/film.yaml": "title: T\n", "tide/scenes/shore/scene.yaml": "title: S\n", "tide/scenes/shore/shots/one/shot.yaml": "title: O\n", [`pipelines/${CHAIN}.yaml`]: text,
  })) put(file, body);
  const ref = UNITS[what], dir = join(root, FOLDERS[what]);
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
  const aside = (more = {}) => { fill(); return setJournalAside(root, dir, ref, { people: peopleOf(root, ref.channel, { key: KEY }), now: () => new Date(Date.now() + clock), ...more }); };
  /** What each caller is told of every stage, and of the take it stands on. */
  const told = async () => {
    const takes = value(await svc.takes(ref, CHAIN));
    return {
      agent: value(await svc.status(ref, CHAIN, { principal: "agent" })).stages, person: value(await svc.status(ref, CHAIN, { principal: "operator" })).stages,
      keyless: value(await service({ operatorKey: null, review: new JournalReviewGate(null) }).status(ref, CHAIN, { principal: "agent" })).stages,
      takes: takes.stages.map(({ stageId, selected, drift, reviewOf }) => ({ stageId, selected, drift, reviewOf })), underWay: isUnderWay(dir),
      held: [KEY, null].map((key) => existsSync(journal) ? sentBack(events(), { unit: Object.values(ref).join("/"), people: peopleOf(root, ref.channel, { key, warn: () => {} }) }) : null),
    };
  };
  return { root, ref, dir, journal, svc, service, put, events, claim, done, failed, review, fill, aside, told, later: (ms: number) => { clock += ms; } };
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
    "a stage that is stale": async (u) => { await u.done("spec"); await u.review("spec", "approved"); await u.done("media"); await u.review("media", "approved", "agent"); await u.done("cut"); await u.done("spec"); await u.review("spec", "approved"); },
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
        if ((event.data as { signature?: string }).signature) expect(verifyReceipt(event.data as object, KEY)).toBe(true);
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

  it("merged with another copy of the one set aside, it is said as that to whoever asks, and nothing of it goes on", async () => {
    const u = unit(what, pipeline({ media: "none" }));
    for (let i = 0; i < 3; i += 1) await u.done("spec");
    await u.review("spec", "rejected");
    u.fill();
    const old = readFileSync(u.journal, "utf-8");
    await u.aside();
    const own = readFileSync(u.journal, "utf-8");
    for (const [first, then] of [[old, own], [own, old]] as const) {
      writeFileSync(u.journal, `${first}${then}`);
      const merged = { ok: false, error: { code: "JOURNAL_MERGED", message: expect.stringMatching(/two copies of the channel were merged.*A person mends the journal: the one that was set aside is journal\/events-/) } };
      for (const principal of ["agent", "operator"] as const) {
        expect(await u.svc.status(u.ref, CHAIN, { principal })).toEqual(merged);
        for (const of of ["spec", "media"]) expect(await u.svc.claim(u.ref, CHAIN, { stage: of, rerun: true, principal })).toEqual(merged);
        expect(await u.svc.review(u.ref, CHAIN, "spec", { decision: "approved", principal })).toEqual(merged);
        expect(await u.svc.select(u.ref, CHAIN, "spec", { attemptNumber: 3, principal })).toEqual(merged);
      }
      expect(isUnderWay(u.dir)).toBe(true);
    }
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
    const pick = <T>(some: readonly T[]): T => { state = (state * 1103515245 + 12345) % 2 ** 31; return some[state % some.length]!; };
    const u = unit(what, pipeline({ spec: pick(["human", "skill", "none"]), media: pick(["human", "skill", "none"]) }));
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
        () => u.svc.review(u.ref, CHAIN, of, { decision: pick(["approved", "rejected", "requested"] as const), principal }),
        () => u.svc.review(u.ref, CHAIN, of, { decision: pick(["approved", "rejected"] as const), principal: "operator" }),
        () => u.svc.select(u.ref, CHAIN, of, { attemptNumber: pick([1, 2, 3]), principal }),
        () => u.svc.grantRetry(u.ref, CHAIN, of, { principal: "operator", afterAttempt: pick([1, 2, 3, 4, 5]), note: "again" }),
      ])();
    }
    u.fill();
    const before = await u.told();
    await u.aside();
    expect(await u.told()).toEqual(before);
    const carried = u.events().length;
    await u.aside();
    expect(await u.told()).toEqual(before);
    expect(u.events().length).toBeLessThanOrEqual(carried);
  }, 60_000);
});

describe("a channel that several people decide in", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("whoever of them sets it aside: told as it was to each, and to who holds no key (%i)", async (seed) => {
    let state = seed * 104_729;
    const pick = <T>(some: readonly T[]): T => { state = (state * 1103515245 + 12345) % 2 ** 31; return some[state % some.length]!; };
    const u = unit("an episode");
    const keys = mkdtempSync(join(tmpdir(), "runtime-aside-keys-"));
    roots.push(keys);
    const [ada, bea, eve] = [newKey(keys), newKey(keys), newKey(keys)];
    const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }]);
    const of = (key: string | null) => u.service({ operatorKey: key, review: new JournalReviewGate(key), log: () => {} });
    const isSharedAt = pick([0, 12, 24]);
    for (let step = 0; step < 36; step += 1) {
      if (step === isSharedAt) { putList(u.root, "lessons", list); accept(u.root, bea, [["lessons", list]]); }
      const svc = of(pick([ada, ada, bea, eve])), stageId = pick(["spec", "spec", "media"]);
      u.later(pick([0, 1_000, 60_000]));
      await pick([
        async () => {
          const claimed = await svc.claim(u.ref, CHAIN, { stage: stageId, rerun: true, principal: "operator" });
          if (!claimed.ok || !claimed.value.leaseId) return;
          u.put(`${FOLDERS["an episode"]}/artifacts/${stageId}.md`, `${stageId} ${step}`);
          await svc.complete(u.ref, CHAIN, stageId, { leaseId: claimed.value.leaseId, principal: "operator", outputs: [`artifacts/${stageId}.md`] });
        },
        () => svc.review(u.ref, CHAIN, stageId, { decision: pick(["approved", "rejected"] as const), principal: "operator" }),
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

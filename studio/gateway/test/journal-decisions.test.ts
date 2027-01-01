// A person's yes and no are recorded in a unit whose journal is full: what is kept
// at its end takes them, and nothing that the agent sends.

import { afterEach, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway } from "../src/server.js";
import { reserveSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_COUNTED } from "@studio/contracts/src/journal.mjs";

const ends: (() => unknown)[] = [];
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end(); });

type Who = "agent" | "person";
const ASKS = readFileSync(new URL("../../pipelines/pipelines/film-shot.yaml", import.meta.url), "utf-8").replace("id: film-shot", "id: film-shot-own").replaceAll("review: none", "review: human").replace("autopilot: false", "autopilot: true");
const UNIT = "/api/channels/tide/series/shore/episodes/one", AT = "tide/scenes/shore/shots/one";
const MiB = 2 ** 20;

/** A film's shot whose plan waits for a person, its gateway, and its journal. */
async function waiting(more: string[] = []) {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "gw-decides-")));
  ends.push(() => rmSync(box, { recursive: true, force: true }));
  const at = (...parts: string[]) => join(box, "library", ...parts);
  const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
  for (const [file, text] of Object.entries({ "tide/film.yaml": "title: Tide\n", "tide/pipelines/own.yaml": ASKS, "tide/pipeline.yaml": "shots: film-shot-own\n", "tide/scenes/shore/scene.yaml": "title: Shore\n", [`${AT}/shot.yaml`]: "title: One\n" })) put(file, text);
  const config = loadConfig();
  config.token.file = join(box, "token");
  config.operatorKey.file = join(box, "operator-key");
  config.libraryRoots = [at()];
  config.logging.level = "fatal";
  const agent = resolveToken(config.token);
  const { app } = await createGateway(config, agent);
  ends.push(() => app.close());
  const keys = { agent, person: readFileSync(config.operatorKey.file, "utf-8").trim() };
  const ask = async (who: Who, method: "GET" | "POST", url: string, payload?: object) => (await app.inject({ method, url: `${UNIT}/${url}`, headers: { authorization: `Bearer ${keys[who]}` }, ...(payload ? { payload } : {}) })).json();
  const leaseId = (await ask("agent", "POST", "stages/plan/claim", {})).outcome.leaseId as string;
  put(`${AT}/artifacts/shot-plan.md`, "# Plan\n");
  for (const file of more) put(`${AT}/${file}`, "x");
  expect((await ask("agent", "POST", "stages/plan/complete", { leaseId, outputs: ["artifacts/shot-plan.md", ...more] })).outcome.status).toBe("awaiting_review");
  const plan = async () => ((await ask("person", "GET", "status")).data.stages as { stageId: string; state: string; stateReason?: string; reviewOf: string }[]).find(({ stageId }) => stageId === "plan")!;
  const journal = at(AT, "journal/events.jsonl");
  const grow = (bytes: number) => {
    const line = (pad: number) => `${JSON.stringify({ type: "file-changed", data: { pad: "x".repeat(pad) } })}\n`;
    const empty = line(0).length;
    for (let left = bytes - statSync(journal).size; left > empty; left = bytes - statSync(journal).size) appendFileSync(journal, line(Math.min(1_000_000, left - empty)));
  };
  return { ask, plan, grow, journal, root: at(), dir: at(AT) };
}

it.each([["approve", "approved", "completed"], ["reject", "rejected", "awaiting_review"]] as const)("a person's %s is recorded with the journal full, and the agent adds nothing to it", async (how, status, state) => {
  const { ask, plan, grow, journal } = await waiting();
  const { reviewOf } = await plan();
  grow(63.8 * MiB);
  const size = () => statSync(journal).size;
  const was = size();
  for (const [what, body] of [["stages/plan/claim", { rerun: true }], ["stages/media/claim", {}], ["stages/plan/approve", { note: "mine", reviewOf }], ["stages/plan/approve", { request: true, note: "please" }], ["stages/plan/reject", { note: "mine", reviewOf }], ["execute", {}]] as const) {
    const answer = await ask("agent", "POST", what, body);
    expect(["claimed", "approved", "rejected", "completed"], `${what}: ${JSON.stringify(answer)}`).not.toContain(answer.outcome?.status);
    expect(size(), what).toBe(was);
  }
  const decided = await ask("person", "POST", `stages/plan/${how}`, { note: "said", reviewOf });
  expect(decided.outcome, JSON.stringify(decided)).toMatchObject({ status });
  expect(size()).toBeGreaterThan(was);
  expect(await plan()).toMatchObject({ state });
  // The work that comes after it is new: it waits, and says why.
  const next = await ask("agent", "POST", "stages/media/claim", {});
  expect(next.outcome.status).toBe("blocked");
  if (how === "approve") expect(next.outcome.reason).toMatch(/its journal is full/);
}, 20_000);

it("a claim under way is given back or done by the agent in no full journal", async () => {
  const { ask, plan, grow, journal } = await waiting();
  const { reviewOf } = await plan();
  expect((await ask("person", "POST", "stages/plan/approve", { note: "yes", reviewOf })).outcome.status).toBe("approved");
  const leaseId = (await ask("agent", "POST", "stages/media/claim", {})).outcome.leaseId as string;
  grow(63.8 * MiB);
  const was = statSync(journal).size;
  for (const body of [{ leaseId, released: true, reason: "x" }, { leaseId, failed: true, error: "x" }]) {
    const answer = await ask("agent", "POST", "stages/media/complete", body);
    expect(JSON.stringify(answer)).toMatch(/its journal is full/);
    expect(statSync(journal).size).toBe(was);
  }
}, 20_000);

it("a decision that not even what is kept would hold is refused, and says the journal is full", async () => {
  const { ask, plan, grow, journal } = await waiting();
  const { reviewOf } = await plan();
  grow(64 * MiB - 200);
  const was = statSync(journal).size;
  for (const how of ["approve", "reject"]) expect((await ask("person", "POST", `stages/plan/${how}`, { note: "said", reviewOf })).outcome).toMatchObject({ status: "blocked", reason: expect.stringMatching(/its journal is full/) });
  expect(statSync(journal).size).toBe(was);
}, 20_000);

it.each([64, 3])("what was put aside can be closed, %i reservations, after a person decided as long as the journal takes it", async (count) => {
  const folder = `artifacts/${"d".repeat(120)}`;
  const { ask, plan, grow, journal, root, dir } = await waiting(Array.from({ length: 1_500 }, (_, i) => `${folder}/${i}.txt`));
  const episode = { channel: "tide", series: "shore", episode: "one" };
  const open: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const reserved = await reserveSpend(dir, { root, episode, capability: "image", provider: "one", estimate: { currency: "USD", micros: 10 } });
    if (reserved.ok) open.push(reserved.reserveId);
  }
  expect(open).toHaveLength(count);
  const { reviewOf } = await plan();
  const decide = async (i: number) => (await ask("person", "POST", `stages/plan/${i % 2 === 0 ? "reject" : "approve"}`, { note: `said ${i}`, reviewOf })).outcome;
  // What such a decision weighs, which the work it names makes long.
  const before = statSync(journal).size;
  expect(await decide(0)).toMatchObject({ status: "rejected" });
  const long = statSync(journal).size - before;
  expect(long).toBeGreaterThan(300_000);
  // It lands where what is counted for each of them is left after it, and not where a part of that would go.
  const kept = count * 32 * 1024;
  grow(JOURNAL_COUNTED - kept - long - 2_000);
  expect(await decide(1)).toMatchObject({ status: "approved" });
  expect(await decide(2)).toMatchObject({ status: "blocked", reason: expect.stringMatching(/its journal is full/) });
  // Room for every one of them, each as long as it may be. That all of them go in it is held in contracts (journal-room.test.mjs), which reads the journal without a gateway.
  expect(64 * MiB - statSync(journal).size).toBeGreaterThanOrEqual(count * 32 * 1024);
  for (const reserveId of open.slice(0, 3)) expect(await settleSpend(dir, { root, episode, reserveId, cost: { currency: "USD", micros: 10 }, basis: "provider", detail: { said: "x".repeat(15_000) } })).toEqual({ ok: true });
  expect(statSync(journal).size).toBeLessThanOrEqual(64 * MiB);
}, 20_000);

it("a decision said again, as it stands, adds no line and is answered as the first was; another is a decision of its own", async () => {
  const { ask, plan, journal } = await waiting();
  const { reviewOf } = await plan();
  const say = async (how: string, note: string) => { const before = statSync(journal).size; const { outcome } = await ask("person", "POST", `stages/plan/${how}`, { note, reviewOf }); return [outcome.status, outcome.outputs, statSync(journal).size > before]; };
  for (const [how, status] of [["reject", "rejected"], ["approve", "approved"]] as const) {
    expect(await say(how, "said")).toEqual([status, ["artifacts/shot-plan.md"], true]);
    for (let i = 0; i < 2; i += 1) expect(await say(how, "said")).toEqual([status, ["artifacts/shot-plan.md"], false]);
    expect(await say(how, "said otherwise")).toEqual([status, ["artifacts/shot-plan.md"], true]);
  }
  // One that no longer stands is said anew.
  expect(await say("reject", "said")).toEqual(["rejected", ["artifacts/shot-plan.md"], true]);
}, 20_000);

it("a decision does not take a part of what is counted for what is put aside", async () => {
  const { ask, plan, grow, journal, root, dir } = await waiting();
  const reserved = await reserveSpend(dir, { root, episode: { channel: "tide", series: "shore", episode: "one" }, capability: "image", provider: "one", estimate: { currency: "USD", micros: 10 } });
  expect(reserved.ok).toBe(true);
  const { reviewOf } = await plan();
  grow(64 * MiB - 20_000);
  const was = statSync(journal).size;
  expect((await ask("person", "POST", "stages/plan/approve", { note: "yes", reviewOf })).outcome).toMatchObject({ status: "blocked", reason: expect.stringMatching(/its journal is full/) });
  expect(statSync(journal).size).toBe(was);
}, 20_000);

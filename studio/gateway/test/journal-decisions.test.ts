// A person's yes and no are recorded in a unit whose journal is full: what is kept
// at its end takes them, and nothing that the agent sends.

import { afterEach, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway } from "../src/server.js";

const ends: (() => unknown)[] = [];
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end(); });

type Who = "agent" | "person";
const ASKS = readFileSync(new URL("../../pipelines/pipelines/film-shot.yaml", import.meta.url), "utf-8").replace("id: film-shot", "id: film-shot-own").replaceAll("review: none", "review: human").replace("autopilot: false", "autopilot: true");
const UNIT = "/api/channels/tide/series/shore/episodes/one", AT = "tide/scenes/shore/shots/one";
const MiB = 2 ** 20;

/** A film's shot whose plan waits for a person, its gateway, and its journal. */
async function waiting() {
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
  expect((await ask("agent", "POST", "stages/plan/complete", { leaseId, outputs: ["artifacts/shot-plan.md"] })).outcome.status).toBe("awaiting_review");
  const plan = async () => ((await ask("person", "GET", "status")).data.stages as { stageId: string; state: string; stateReason?: string; reviewOf: string }[]).find(({ stageId }) => stageId === "plan")!;
  const journal = at(AT, "journal/events.jsonl");
  const grow = (bytes: number) => {
    const line = (pad: number) => `${JSON.stringify({ type: "file-changed", data: { pad: "x".repeat(pad) } })}\n`;
    const empty = line(0).length;
    for (let left = bytes - statSync(journal).size; left > empty; left = bytes - statSync(journal).size) appendFileSync(journal, line(Math.min(1_000_000, left - empty)));
  };
  return { ask, plan, grow, journal };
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

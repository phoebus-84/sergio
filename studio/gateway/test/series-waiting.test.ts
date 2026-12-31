// Which stages wait for a person (ADR-0098), held to what the gateway itself
// refuses: every state a stage can be in, attended or not, held or not, is
// brought about through the real routes, and `waiting` is compared with what a
// claim by the agent is told. What the agent is refused because only a person
// can clear it waits for a person; nothing else does.

import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import type { StageStatusReport } from "@studio/contracts/bindings/ts/production-answers.ts";
import type { SeriesWaiting } from "@studio/contracts/bindings/ts/series-answers.ts";
import { registerProductionRoutes } from "../src/routes/production.js";
import { registerSeriesRoutes } from "../src/routes/series.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import { makeExecutionService } from "../src/runtime/service.js";
import { seriesWaiting } from "../src/runtime/series-waiting.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const SERIES = "/api/channels/harbour/series/tides";
const stageYaml = (id: string, on: string[], attended: boolean, review: string, paid = false) =>
  `    - { id: ${id}, name: "${id}", type: ${paid ? "capability, capability: image.generate" : "editorial"}, description: "x", inputs: [${on.map((each) => `{ contract: ${each}.md, version: "1.0.0" }`).join(", ")}], outputs: [{ contract: ${id}.md, version: "1.0.0" }], gates: { autopilot: ${!attended}, review: ${review} }, depends_on: [${on.join(", ")}] }\n`;

/** `brief`, reviewed; `work` after it, the stage under test; `after` it. */
async function studio(attended: boolean, options: { review?: string; paid?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gw-waiting-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const series = join(root, "harbour", "series", "tides");
  const dir = join(series, "episodes", "one");
  for (const folder of ["artifacts", "journal"]) mkdirSync(join(dir, folder), { recursive: true });
  mkdirSync(join(series, "pipelines"));
  writeFileSync(join(series, "pipelines", "by-hand.yaml"), `pipeline:\n  id: by-hand\n  version: "1.0.0"\n  description: "x"\n  capabilities: [{ id: image.generate, version: "1.0.0" }]\n  stages:\n${
    stageYaml("brief", [], false, "human")}${stageYaml("work", ["brief"], attended, options.review ?? "none", options.paid)}${stageYaml("after", ["work"], attended, "none")}`);
  writeFileSync(join(series, "pipeline.yaml"), "pipeline: by-hand\n");
  const app = Fastify();
  app.addHook("preHandler", async (req) => { (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  registerProductionRoutes(app, {} as unknown as RuntimeClient, new FileSystemWorkspaceService([root]), { libraryRoot: root, operatorKey: "k" });
  registerSeriesRoutes(app, { root, operatorKey: "k" });
  await app.ready();
  cleanups.push(() => app.close());
  const ask = async (method: "GET" | "POST", url: string, by: "operator" | "agent", payload?: object) => {
    const response = await app.inject({ method, url, headers: { "x-test-principal": by }, ...(payload ? { payload } : {}) });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  const act = (stage: string, what: string, body: object = {}, by: "operator" | "agent" = "operator") => ask("POST", `${SERIES}/episodes/one/stages/${stage}/${what}`, by, body);
  let made = 0;
  const run = async (stage: string, end: object = {}, by: "operator" | "agent" = "operator") => {
    const { outcome } = await act(stage, "claim", { rerun: true }, by);
    expect(outcome.status, JSON.stringify(outcome)).toBe("claimed");
    writeFileSync(join(dir, "artifacts", `${stage}.md`), `# ${stage} ${made += 1}\n`);
    return (await act(stage, "complete", { outputs: [`artifacts/${stage}.md`], ...end, leaseId: outcome.leaseId }, by)).outcome;
  };
  /** What a person is shown to decide on: a decision without it is refused (ADR-0099). */
  const shown = async (stage: string) => ({ reviewOf: (await ask("GET", `${SERIES}/episodes/one/status`, "operator")).data.stages.find((each: StageStatusReport) => each.stageId === stage).reviewOf as string });
  const approved = async (stage: string) => { await run(stage); await act(stage, "approve", await shown(stage)); };
  const redone = async (stage: string) => {
    // One that is accepted already has no reviewOf in its status: the takes give it.
    const { reviewOf } = (await ask("GET", `${SERIES}/episodes/one/takes`, "operator")).stages.find((each: { stageId: string }) => each.stageId === stage);
    await act(stage, "reject", { note: "again", reviewOf });
    await approved(stage);
  };
  return { root, series, dir, ask, act, run, shown, approved, redone };
}
type Studio = Awaited<ReturnType<typeof studio>>;

const FAIL = { failed: true, error: "no", outputs: undefined };
/** Bring `work` to a state, by the routes. */
const REACHED: Record<string, { state: string; code?: string; options?: Parameters<typeof studio>[1]; reach: (s: Studio) => Promise<unknown> }> = {
  "pending, before a stage that is not done": { state: "pending", reach: async () => {} },
  "held by the review of the stage before": { state: "blocked", reach: (s) => s.run("brief") },
  "nothing holds it": { state: "runnable", reach: (s) => s.approved("brief") },
  "claimed by a person": { state: "running", reach: async (s) => { await s.approved("brief"); await s.act("work", "claim"); } },
  "failed once": { state: "failed", reach: async (s) => { await s.approved("brief"); await s.run("work", FAIL); } },
  "failed as often as it may": { state: "failed", code: "retry-limit", reach: async (s) => { await s.approved("brief"); for (let i = 0; i < 3; i += 1) await s.run("work", FAIL); } },
  "over its budget": {
    state: "blocked", code: "budget", options: { paid: true },
    reach: async (s) => {
      await s.approved("brief");
      writeFileSync(join(s.series, "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 10\n");
      const spent = (type: "spend-reserved" | "spend-settled", data: object) => appendFileSync(join(s.dir, JOURNAL_RELATIVE_PATH), `${JSON.stringify(buildJournalEvent({ type, actor: "pi", episode: { channel: "harbour", series: "tides", episode: "one" }, data: { reserveId: "r", ...data } }))}\n`);
      spent("spend-reserved", { capability: "image.generate", provider: "fal", estimate: { currency: "USD", micros: 10 } });
      spent("spend-settled", { cost: { currency: "USD", micros: 10 }, basis: "provider" });
    },
  },
  "done": { state: "completed", reach: async (s) => { await s.approved("brief"); await s.run("work"); } },
  "waiting for its review": { state: "awaiting_review", options: { review: "human" }, reach: async (s) => { await s.approved("brief"); await s.run("work"); } },
  "stale, and nothing else holds it": { state: "stale", reach: async (s) => { await s.approved("brief"); await s.run("work"); await s.run("after"); await s.redone("brief"); } },
  "stale, reviewed": { state: "stale", options: { review: "human" }, reach: async (s) => { await s.approved("brief"); await s.approved("work"); await s.redone("brief"); } },
};
const CLEARED_BY_A_PERSON = ["attendance", "retry-limit", "budget"];

describe("what waits for a person", () => {
  for (const attended of [true, false]) {
    for (const [how, { state, code, options, reach }] of Object.entries(REACHED)) {
      it(`${attended ? "a stage only a person takes" : "a stage the agent takes"}, ${how}: as the routes say`, async () => {
        const s = await studio(attended, options);
        await reach(s);
        const statuses = {} as Record<"operator" | "agent", StageStatusReport[]>;
        for (const by of ["operator", "agent"] as const) statuses[by] = (await s.ask("GET", `${SERIES}/episodes/one/status`, by)).data.stages;
        const work = statuses.operator.find((stage) => stage.stageId === "work")!;
        expect([work.state, ...(code ? [work.stateReasonCode] : [])], JSON.stringify(work)).toEqual([state, ...(code ? [code] : [])]);

        // Every stage of the episode: those before and after stand somewhere too.
        const expected: string[] = [];
        for (const stage of statuses.operator) {
          let kind: string | null = null;
          if (stage.state === "awaiting_review") kind = "review";
          else if (stage.state === "running") kind = stage.attended && !stage.lease.forAgent ? "holder" : null;
          else if (stage.state !== "completed" && stage.state !== "pending") {
            // What is asked again is refused to the agent for what only a person can clear, or it is the agent's.
            // And a person who asks is not told to see to another stage first.
            const told = async (by: "operator" | "agent") => (await s.act(stage.stageId, "claim", { rerun: true, dryRun: true }, by)).outcome as { status: string; reasonCode?: string };
            const [agent, person] = [await told("agent"), await told("operator")];
            const elsewhere = ["dependencies", "review", "stale-upstream"].includes(person.reasonCode ?? "");
            if (agent.status === "blocked" && CLEARED_BY_A_PERSON.includes(agent.reasonCode ?? "") && !elsewhere) kind = agent.reasonCode!;
          }
          if (kind) expected.push(`${stage.stageId} ${kind}`);
        }
        for (const by of ["operator", "agent"] as const) {
          const { waiting, unread }: SeriesWaiting = await s.ask("GET", `${SERIES}/waiting`, by);
          expect(unread).toEqual([]);
          expect(waiting.map(({ stage, kind }) => `${stage.stageId} ${kind}`), by).toEqual(expected);
          for (const { stage, since } of waiting) {
            expect(stage).toEqual(statuses[by].find((each) => each.stageId === stage.stageId));
            expect(since, stage.stageId).not.toBeNull();
          }
        }
      });
    }
  }

  it("a claim a person took for the agent is the agent's, and one that ran out waits since it did", async () => {
    const s = await studio(true);
    await s.approved("brief");
    await s.act("work", "claim", { forAgent: true });
    expect((await s.ask("GET", `${SERIES}/waiting`, "operator")).waiting).toEqual([]);

    const other = await studio(true);
    await other.approved("brief");
    const expiresAt = new Date(Date.now() - 60_000).toISOString();
    const lapsed = { stageId: "work", leaseId: "gone", attemptNumber: 1 };
    for (const [type, data] of [["stage-leased", { ...lapsed, ttlMs: 1000, expiresAt, holder: "x" }], ["stage-started", lapsed]] as const) {
      appendFileSync(join(other.dir, JOURNAL_RELATIVE_PATH), `${JSON.stringify(buildJournalEvent({ type, actor: "gateway", episode: { channel: "harbour", series: "tides", episode: "one" }, data }))}\n`);
    }
    expect((await other.ask("GET", `${SERIES}/waiting`, "operator")).waiting).toMatchObject([{ kind: "attendance", since: expiresAt, stage: { stageId: "work", lease: { state: "expired" } } }]);
  });

  it("a stage after one that a rejection holds, where nobody is asked now, does not wait for a person, whoever asks", async () => {
    const s = await studio(true);
    await s.run("brief");
    await s.act("brief", "reject", { note: "again", ...(await s.shown("brief")) });
    const file = join(s.series, "pipelines", "by-hand.yaml");
    writeFileSync(file, readFileSync(file, "utf-8").replace("review: human", "review: none"));
    for (const by of ["operator", "agent"] as const) {
      expect((await s.ask("GET", `${SERIES}/waiting`, by)).waiting).toEqual([]);
    }
    await s.run("brief");
    for (const by of ["operator", "agent"] as const) {
      expect((await s.ask("GET", `${SERIES}/waiting`, by)).waiting).toMatchObject([{ kind: "attendance", stage: { stageId: "work" } }]);
    }
  });

  it("reads each episode's status once, whatever waits in it, and only those the page needs", async () => {
    const s = await studio(true);
    await s.approved("brief");
    for (const name of ["two", "three", "four"]) mkdirSync(join(s.series, "episodes", name));
    const real = makeExecutionService(() => {}, s.root, "k");
    const asked: string[] = [];
    const service = { status: (...args: Parameters<typeof real.status>) => { asked.push(args[0].episode); return real.status(...args); } };
    for (const principal of ["operator", "agent"] as const) {
      asked.length = 0;
      const answer = await seriesWaiting({ root: s.root, channel: "harbour", series: "tides", service, principal });
      expect(asked).toEqual(["four", "one", "three", "two"]);
      expect(answer.episodesRead).toBe(4);
    }
    asked.length = 0;
    await seriesWaiting({ root: s.root, channel: "harbour", series: "tides", service, principal: "operator", after: "one#" });
    expect(asked).toEqual(["three", "two"]);
  });
});

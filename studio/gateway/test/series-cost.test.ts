// What the two reads of a series cost, and how long they hold the gateway
// (ADR-0098): 200 episodes, each with a journal and a stage that waits. Every
// bound is a ratio to a quiet measure of the same run, never a time.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { writeEditTimeline } from "@studio/episode";
import { specEpisode } from "@studio/episode/testing";
import type { RuntimeClient } from "../src/runtime/client.js";
import { registerJournalRoutes } from "../src/routes/journal.js";
import { registerProductionRoutes } from "../src/routes/production.js";
import { registerSeriesRoutes } from "../src/routes/series.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const EPISODES = 200;
const LINES = 150;
const SERIES = "/api/channels/harbour/series/tides";
const nameOf = (i: number) => `e${String(i).padStart(3, "0")}`;

let root: string;
const apps: FastifyInstance[] = [];

/** A gateway's routes over the library, its journals not read yet. */
async function gateway() {
  const app = Fastify();
  const workspace = new FileSystemWorkspaceService([root]);
  registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
  // A journals' reader for each, as of two gateways: neither has what the other read.
  registerJournalRoutes(app, { root });
  registerSeriesRoutes(app, { root, operatorKey: "k" });
  await app.ready();
  apps.push(app);
  return app;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gw-series-cost-"));
  for (let i = 0; i < EPISODES; i += 1) {
    const episode = { channel: "harbour", series: "tides", episode: nameOf(i) };
    const dir = join(root, "harbour", "series", "tides", "episodes", episode.episode);
    for (const folder of ["artifacts", "journal"]) mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, "episode.json"), JSON.stringify({ title: `Episode ${i}` }));
    writeFileSync(join(dir, "artifacts", "script.md"), "# Script\n");
    const said = (type: Parameters<typeof buildJournalEvent>[0]["type"], data: Record<string, unknown>) => `${JSON.stringify(buildJournalEvent({ type, actor: "runtime", episode, data }))}\n`;
    let journal = "";
    for (let n = 0; n < LINES; n += 1) journal += said("file-changed", { change: "written", path: `notes/${n}.md`, kind: "file", previous: null, origin: "agent" });
    const stage = { stageId: "script", leaseId: "l", attemptNumber: 1 };
    journal += said("stage-leased", { ...stage, ttlMs: 1000, expiresAt: new Date().toISOString(), holder: "x" });
    journal += said("stage-started", stage) + said("stage-completed", { ...stage, outputs: [] });
    appendFileSync(join(dir, "journal", "events.jsonl"), journal);
  }
}, 60_000);
afterAll(async () => {
  for (const app of apps) await app.close();
  rmSync(root, { recursive: true, force: true });
});

const middle = (of: number[]) => [...of].sort((a, b) => a - b)[Math.floor(of.length / 2)]!;

/** Ask, and say how long it took and the longest the loop was held meanwhile. */
async function timed(work: () => Promise<unknown>) {
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1);
  const start = performance.now();
  await work();
  const ms = performance.now() - start;
  longest = Math.max(longest, performance.now() - last);
  clearInterval(beat);
  return { ms, longest };
}
const get = async (app: FastifyInstance, url: string) => {
  const response = await app.inject({ method: "GET", url });
  expect(response.statusCode, response.body.slice(0, 300)).toBe(200);
  return response.json() as Record<string, unknown[]>;
};

/** Asked of every fifth episode, one after another: what a page is made of, asked alone. */
async function eachAlone(app: FastifyInstance, route: string) {
  const took = [];
  for (let i = 0; i < EPISODES; i += 5) took.push(await timed(() => get(app, `${SERIES}/episodes/${nameOf(i)}/${route}`)));
  return { ms: middle(took.map((t) => t.ms)), longest: Math.max(...took.map((t) => t.longest)) };
}
const atRest = () => timed(() => new Promise((resolve) => setTimeout(resolve, 500)));

describe(`a series of ${EPISODES} episodes`, () => {
  // Measured on four processors: 0.7 of the statuses asked in turn (1.8 s), the longest hold 1.3 to 1.9 times the quiet
  // one's (4 ms); with eight programs each holding a processor 0.8 and 1.1; with another suite started beside it, 2.8 and 1.6.
  it("what waits costs what its episodes' statuses do, and holds the gateway no longer than one of them", async () => {
    const app = await gateway();
    await eachAlone(app, "status");
    const before = await eachAlone(app, "status");
    const rest = await atRest();
    let answer: Record<string, unknown[]> = {};
    const all = await timed(async () => { answer = await get(app, `${SERIES}/waiting?limit=200`); });
    const page = await timed(() => get(app, `${SERIES}/waiting?limit=10`));
    const after = await eachAlone(app, "status");
    expect(answer.waiting).toHaveLength(EPISODES);
    const one = Math.max(before.ms, after.ms);
    const held = Math.max(before.longest, after.longest, rest.longest);
    const found = { whole: all.ms / (EPISODES * one), page: page.ms / (11 * one), hold: all.longest / held, ms: all.ms, longest: all.longest };
    if (process.env.SAY_COST) console.log(JSON.stringify(found));
    expect(found.whole, JSON.stringify(found)).toBeLessThan(6);
    // A page reads the episodes it needs, and one more to know there is another.
    expect(found.page, JSON.stringify(found)).toBeLessThan(6);
    expect(found.hold, JSON.stringify(found)).toBeLessThan(10);
  }, 60_000);

  // An episode made from its spec is compiled to know its stages, in one go.
  // Measured: 30 of them cost 0.9 of their statuses asked in turn (2.8 s), the longest hold 1.0 times one's own (104 ms).
  it("what waits in a series of episodes made from specs holds the gateway no longer than one's status", async () => {
    const SPECS = 30;
    const names = Array.from({ length: SPECS }, (_, i) => nameOf(i));
    for (const episode of names) {
      const ref = { channel: "harbour", series: "poetry", episode };
      const dir = join(root, "harbour", "series", "poetry", "episodes", episode);
      mkdirSync(dir, { recursive: true });
      specEpisode(dir, ref);
      writeFileSync(join(dir, "pipeline.yaml"), "pipeline: series-production\n");
      writeEditTimeline(dir, { episodeRef: ref });
    }
    const app = await gateway();
    const url = "/api/channels/harbour/series/poetry";
    const alone: { ms: number; longest: number }[] = [];
    let state: unknown;
    for (const episode of names) alone.push(await timed(async () => { state = await get(app, `${url}/episodes/${episode}/status`); }));
    expect(JSON.stringify(state)).toContain("pva_layout_sheet");
    const all = await timed(async () => { expect(await get(app, `${url}/waiting`)).toMatchObject({ episodesRead: SPECS, unread: [], waiting: [] }); });
    const held = Math.max(...alone.map((t) => t.longest));
    const found = { whole: all.ms / alone.reduce((sum, t) => sum + t.ms, 0), hold: all.longest / held, ms: all.ms, longest: all.longest };
    if (process.env.SAY_COST) console.log(JSON.stringify(found));
    expect(found.whole, JSON.stringify(found)).toBeLessThan(6);
    expect(found.hold, JSON.stringify(found)).toBeLessThan(5);
  }, 120_000);

  // Measured the same way: 0.2 of the episodes' own journals first read in turn (0.3 s), a page after it 0.1 of that, the
  // longest hold 0.3 to 1.0 times the quiet one's (3 to 5 ms); on the busy machine 0.2, 0.1 and 0.6.
  it("the journal costs what its episodes' journals do the first time, a page after it far less, and holds the gateway no longer", async () => {
    const alone = await eachAlone(await gateway(), "journal?limit=50");
    const app = await gateway();
    const rest = await atRest();
    const first = await timed(() => get(app, `${SERIES}/journal?limit=50`));
    const again = [];
    for (let i = 0; i < 10; i += 1) again.push(await timed(() => get(app, `${SERIES}/journal?limit=50`)));
    const after = await eachAlone(await gateway(), "journal?limit=50");
    const one = Math.max(alone.ms, after.ms);
    const held = Math.max(alone.longest, after.longest, rest.longest);
    const longest = Math.max(first.longest, ...again.map((t) => t.longest));
    const found = { first: first.ms / (EPISODES * one), again: middle(again.map((t) => t.ms)) / first.ms, hold: longest / held, ms: first.ms, longest };
    if (process.env.SAY_COST) console.log(JSON.stringify(found));
    expect(found.first, JSON.stringify(found)).toBeLessThan(4);
    expect(found.again, JSON.stringify(found)).toBeLessThan(0.7);
    expect(found.hold, JSON.stringify(found)).toBeLessThan(10);
  }, 60_000);
});

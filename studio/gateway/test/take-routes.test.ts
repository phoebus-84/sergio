// ---------------------------------------------------------------------------
// /takes and /select over HTTP (avg-qr4.6)
// ---------------------------------------------------------------------------
// The same composition review-routes.test.ts uses: a throwaway library, a
// decoy AVG_LIBRARY_ROOT, the shipped manifest, and a hook standing in for
// the auth middleware so a test header decides the principal. `illustrations`
// is performed for real, twice, through `/execute`, with different asset
// bytes each time, so there are two candidates to choose between.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { reconcileTurn, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerProductionRoutes } from "../src/routes/production.js";
import { EventPublisher } from "../src/events/publisher.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const KEY = "operator-key-for-take-routes-test";
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const STAGE = "illustrations";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

let seedCounter = 0;
async function seedCompleted(dir: string, stageId: string) {
  const leaseId = `seeded-${stageId}-${seedCounter++}`;
  const common = { episode: REF, actor: "runtime" as const };
  await appendJournalEvent(dir, {
    type: "stage-leased", ...common,
    data: {
      stageId, leaseId, attemptNumber: 1, ttlMs: 600_000,
      expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed",
    },
  });
  await appendJournalEvent(dir, { type: "stage-started", ...common, data: { stageId, leaseId, attemptNumber: 1 } });
  await appendJournalEvent(dir, { type: "stage-completed", ...common, data: { stageId, leaseId, attemptNumber: 1, outputs: [] } });
}

async function appWithTwoTakes() {
  const root = await mkdtemp(join(tmpdir(), "gw-take-route-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await mkdir(join(dir, "assets", "images"), { recursive: true });
  const decoy = await mkdtemp(join(tmpdir(), "gw-decoy-env-"));
  roots.push(decoy);
  vi.stubEnv("AVG_LIBRARY_ROOT", decoy);

  const app = Fastify();
  app.addHook("preHandler", async (req) => {
    (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerPersonWrites(app, root);
  // What the agent does by itself once the handler is about to run.
  const meanwhile: { work: (() => Promise<void>) | null } = { work: null };
  app.addHook("preHandler", async () => { await meanwhile.work?.(); });
  const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
  registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: KEY });
  await app.ready();

  for (const id of ["brief", "script", "art-direction"]) await seedCompleted(dir, id);
  for (const bytes of ["first illustration", "second illustration"]) {
    // The adapter adopts an asset only where no frame exists yet, so the
    // previous frame goes first — as it would for a fresh render.
    await rm(join(dir, "artifacts", "frames", "s1.png"), { force: true });
    await writeFile(join(dir, "assets", "images", "s1.png"), bytes);
    // The second is a rerun of a stage that waits for its review, asked for (#235).
    const res = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload: { rerun: true } });
    if (res.json().outcome?.status !== "awaiting_review") {
      throw new Error(`setup failed: ${res.body}`);
    }
  }
  return { app, dir, root, meanwhile };
}

const frame = (dir: string) => readFile(join(dir, "artifacts", "frames", "s1.png"), "utf-8");

describe("GET /takes", () => {
  it("lists the stage's candidates and its selected take", async () => {
    const { app } = await appWithTwoTakes();
    const res = await app.inject({ method: "GET", url: `${BASE}/takes` });
    await app.close();
    expect(res.statusCode).toBe(200);
    const stage = res.json().stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect(stage.selected).toMatchObject({ attemptNumber: 2, origin: "policy", locked: false });
    expect(stage.candidates.map((c: { attemptNumber: number }) => c.attemptNumber)).toEqual([1, 2]);
    expect(stage.drifted).toEqual([]);
    expect(stage.drift).toEqual([]);
  });

  it("says a changed file of the take apart from a missing one, in the takes and the status (#232)", async () => {
    const { app, dir } = await appWithTwoTakes();
    await writeFile(join(dir, "artifacts", "frames", "s1.png"), "edited by hand");
    // An edit comes after its take; said so, as a file's time is kept coarser than the journal's.
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, "artifacts", "frames", "s1.png"), later, later);
    const changed = (await app.inject({ method: "GET", url: `${BASE}/takes` })).json()
      .stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect(changed.drift).toEqual([{ path: "artifacts/frames/s1.png", kind: "changed" }]);
    const status = (await app.inject({ method: "GET", url: `${BASE}/status` })).json()
      .data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect(status.take.drift).toEqual([{ path: "artifacts/frames/s1.png", kind: "changed" }]);

    await rm(join(dir, "artifacts", "frames", "s1.png"));
    const missing = (await app.inject({ method: "GET", url: `${BASE}/status` })).json()
      .data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    await app.close();
    expect(missing.take.drift).toEqual([{ path: "artifacts/frames/s1.png", kind: "missing" }]);
  });
});

describe("POST /stages/:stage/select", () => {
  it("puts the operator's choice in place and locks it against an agent", async () => {
    const { app, dir } = await appWithTwoTakes();
    const chosen = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/select`,
      headers: { "x-test-principal": "operator" }, payload: { attempt: 1, expected: 2 },
    });
    expect(chosen.json().outcome.status).toBe("selected");
    expect(await frame(dir)).toBe("first illustration");

    const agent = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: { attempt: 2 },
    });
    await app.close();
    expect(agent.json().outcome.status).toBe("blocked");
    expect(agent.json().outcome.reason).toMatch(/only the operator can change it/);
    expect(await frame(dir)).toBe("first illustration");
  });

  it("refuses a selection made against a take that is no longer selected", async () => {
    const { app, dir } = await appWithTwoTakes();
    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: { attempt: 1, expected: 1 },
    });
    await app.close();
    expect(res.json().outcome.status).toBe("blocked");
    expect(res.json().outcome.reason).toMatch(/changed since it was read/);
    expect(await frame(dir)).toBe("second illustration");
  });

  it("refuses a body with no attempt", async () => {
    const { app } = await appWithTwoTakes();
    const res = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: {} });
    await app.close();
    expect(res.statusCode).toBe(400);
  });
});

describe("the event stream, when a take is chosen (#244)", () => {
  it("says which take a stage now stands on, though its state did not move", async () => {
    const { app, dir } = await appWithTwoTakes();
    const root = dir.slice(0, dir.length - join(REF.channel, "series", REF.series, "episodes", REF.episode).length - 1);
    const bus = new EventBus();
    const seen: GatewayEvent[] = [];
    bus.subscribe({ send: (e) => void seen.push(e), close: () => {}, isAlive: () => true });
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: KEY });
    await publisher.pollForEpisode(REF);

    const chosen = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/select`,
      headers: { "x-test-principal": "operator" }, payload: { attempt: 1, expected: 2 },
    });
    await app.close();
    expect(chosen.json().outcome.status).toBe("selected");
    await publisher.pollForEpisode(REF);

    // No state moved: no stage event but the take's. The new take is asked a
    // review (the runtime writes the request), which is said on its own (#209).
    expect(seen.filter((e) => e.data.stageId === STAGE && e.type.startsWith("stage.") && e.type !== "stage.take-selected")).toEqual([]);
    expect(seen.filter((e) => e.data.stageId === STAGE && e.type.startsWith("review."))).toMatchObject([
      { type: "review.requested", data: { unit: "childrens/fairy-tales/ep", origin: "policy" } },
    ]);
    const taken = seen.find((e) => e.type === "stage.take-selected");
    expect(taken).toMatchObject({
      channel: "pipeline", episodeSlug: REF.episode,
      data: { unit: "childrens/fairy-tales/ep", stageId: STAGE, attempt: 1, previousAttempt: 2, origin: "human", locked: true },
    });
  });
});

/** What the operator is shown to decide on (#215): the stage's reviewOf, from the status. */
const shown = async (app: { inject: (ask: { url: string; headers: Record<string, string> }) => PromiseLike<{ json(): unknown }> }): Promise<string> => {
  const { data } = (await app.inject({ url: `${BASE}/status`, headers: { "x-test-principal": "operator" } })).json() as { data: { stages: { stageId: string; reviewOf?: string }[] } };
  return data.stages.find(({ stageId }) => stageId === STAGE)!.reviewOf!;
};

describe("POST …/execute on a stage whose review was rejected (#235)", () => {
  it("runs it again when the body asks for a rerun, and only then", async () => {
    const { app, dir } = await appWithTwoTakes();
    const operator = { "x-test-principal": "operator" };
    const rejected = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/reject`, headers: operator, payload: { note: "too dark", reviewOf: await shown(app) } });
    expect(rejected.json().ok).toBe(true);

    const plain = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, headers: operator, payload: {} });
    expect(plain.json().outcome).toMatchObject({ status: "blocked", reasonCode: "completed" });

    await rm(join(dir, "artifacts", "frames", "s1.png"), { force: true });
    await writeFile(join(dir, "assets", "images", "s1.png"), "a lighter illustration");
    const rerun = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, headers: operator, payload: { rerun: true } });
    await app.close();
    expect(rerun.json().outcome).toMatchObject({ status: "awaiting_review", attemptNumber: 3 });
    expect(await frame(dir)).toBe("a lighter illustration");
  });
});

describe("a stage executed and a take selected while an agent works (ADR-0090)", () => {
  for (const [principal, said] of [["operator", []], ["agent", ["artifacts/frames/s1.png"]]] as const) {
    it(`${principal === "operator" ? "by a person are not" : "with the agent's credential are"} the agent's work`, async () => {
      const { app, dir, root, meanwhile } = await appWithTwoTakes();
      await writeFile(join(dir, "script.md"), "at the start");
      const files = async () => parseJournal(await readFile(join(dir, "journal", "events.jsonl"), "utf-8"), { type: "file-changed" }).map((event) => (event.data as { path: string }).path);
      const ask = (path: string, payload: object) => app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/${path}`, payload, headers: { "x-test-principal": principal } });
      (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
      // The agent rewrites a script while the handler runs: its work, whoever asked (it was swallowed by a person's).
      meanwhile.work = () => writeFile(join(dir, "script.md"), "rewritten by the agent");
      const selected = await ask("select", { attempt: 1 });
      meanwhile.work = null;
      expect(selected.json().ok, selected.body).toBe(true);
      expect(await frame(dir)).toBe("first illustration");
      await reconcileTurn(root, REF, "turn_1");
      expect(await files()).toEqual([...said, "script.md"]);
      const line = parseJournal(await readFile(join(dir, "journal", "events.jsonl"), "utf-8"), { type: "file-changed" }).at(-1)!;
      expect(await readFile(join(dir, ".revisions", "script.md", (line.data as { previous: string }).previous), "utf-8")).toBe("at the start");

      await rm(join(dir, "artifacts", "frames", "s1.png"));
      await writeFile(join(dir, "assets", "images", "s1.png"), "third illustration");
      (await takeBaseline(root, REF, "turn_2"))!.lease.letGo();
      meanwhile.work = () => writeFile(join(dir, "script.md"), "rewritten again");
      const executed = await ask("execute", { rerun: true });
      meanwhile.work = null;
      expect(executed.json().outcome?.status, executed.body).toBe("awaiting_review");
      // The take a person chose stands: it is put back at its path.
      expect(await frame(dir)).toBe(principal === "operator" ? "first illustration" : "third illustration");
      await reconcileTurn(root, REF, "turn_2");
      await app.close();
      const later = (await files()).slice(said.length + 1);
      expect(later.filter((path) => path.includes("frames"))).toEqual(said);
      expect(later).toContain("script.md");
      if (principal === "operator") expect(later).toEqual(["script.md"]);
    });
  }

  it("with every stage left asked at once by a person, are theirs", async () => {
    const { app, dir, root } = await appWithTwoTakes();
    await writeFile(join(dir, "assets", "images", "s1.png"), "third illustration");
    await rm(join(dir, "artifacts", "frames", "s1.png"));
    (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
    const answer = await app.inject({ method: "POST", url: `${BASE}/execute`, payload: {}, headers: { "x-test-principal": "operator" } });
    expect(answer.statusCode, answer.body).toBe(200);
    await reconcileTurn(root, REF, "turn_1");
    await app.close();
    expect(parseJournal(await readFile(join(dir, "journal", "events.jsonl"), "utf-8"), { type: "file-changed" })).toEqual([]);
  });

  /** The lines of the unit that say a file changed, or that something is not recorded. */
  const lines = async (dir: string) => parseJournal(await readFile(join(dir, "journal", "events.jsonl"), "utf-8"))
    .filter(({ type }) => type === "file-changed" || type === "turn-unrecorded").map(({ data }) => data as Record<string, unknown>);
  const operator = { "x-test-principal": "operator" };

  it("a large take is the person's, known by what it is and not read", async () => {
    const { app, dir, root } = await appWithTwoTakes();
    await rm(join(dir, "artifacts", "frames", "s1.png"));
    await writeFile(join(dir, "assets", "images", "s1.png"), Buffer.alloc(9 * 1024 * 1024, 7));
    await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload: { rerun: true } });
    await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: { attempt: 1 }, headers: operator });
    (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
    const selected = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: { attempt: 3 }, headers: operator });
    expect(selected.json().ok, selected.body).toBe(true);
    await reconcileTurn(root, REF, "turn_1");
    await app.close();
    expect(await lines(dir)).toEqual([]);
  });

  /** What an agent makes and rewrites where a stage's performers write too. */
  const MEANWHILE = ["artifacts/captions.srt", "artifacts/edit-timeline.json", "output/current.json", "output/look.mp4", "artifacts/frames/s9.png"];
  for (const [how, payload, status] of [["was refused, and wrote nothing", {}, "blocked"], ["ran, and wrote its own", { rerun: true }, "awaiting_review"]] as const) {
    it(`what the agent wrote as a person's execution ${how} is the agent's, wherever it is`, async () => {
      const { app, dir, root, meanwhile } = await appWithTwoTakes();
      await writeFile(join(dir, "artifacts", "captions.srt"), "at the start");
      await writeFile(join(dir, "artifacts", "edit-timeline.json"), "at the start");
      if (status !== "blocked") await rm(join(dir, "artifacts", "frames", "s1.png"));
      await writeFile(join(dir, "assets", "images", "s1.png"), "third illustration");
      (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
      meanwhile.work = async () => {
        await mkdir(join(dir, "output"), { recursive: true });
        for (const path of MEANWHILE) await writeFile(join(dir, path), "the agent's");
      };
      const executed = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload, headers: operator });
      meanwhile.work = null;
      expect(executed.json().outcome?.status, executed.body).toBe(status);
      await reconcileTurn(root, REF, "turn_1");
      await app.close();
      const all = await lines(dir);
      expect(all.map(({ path, origin }) => [path, origin])).toEqual([...MEANWHILE].sort().map((path) => [path, "agent"]));
      for (const path of MEANWHILE.slice(0, 2)) {
        const line = all.find((each) => each.path === path)!;
        expect(await readFile(join(dir, ".revisions", path, line.previous as string), "utf-8")).toBe("at the start");
      }
    });
  }

  it("what a stage a person ran wrote before it failed is theirs", async () => {
    const { app, dir, root } = await appWithTwoTakes();
    await rm(join(dir, "artifacts", "frames", "s1.png"));
    await writeFile(join(dir, "assets", "images", "s1.png"), "third illustration");
    await writeFile(join(dir, "assets", "images", "s2.png"), "");
    (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
    const executed = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload: { rerun: true }, headers: operator });
    expect(executed.json().outcome?.status, executed.body).toBe("failed");
    expect(await frame(dir)).toBe("third illustration");
    await reconcileTurn(root, REF, "turn_1");
    await app.close();
    expect(await lines(dir)).toEqual([]);
  });

  for (const principal of ["operator", "agent"]) {
    it(`a person's take put back over what a stage made, as the ${principal} completes it, is not the agent's work`, async () => {
      const { app, dir, root } = await appWithTwoTakes();
      const headers = { "x-test-principal": principal };
      await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/select`, payload: { attempt: 1 }, headers: operator });
      const claimed = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/claim`, payload: { rerun: true }, headers });
      const { leaseId } = claimed.json().outcome;
      expect(leaseId, claimed.body).toBeTruthy();
      await writeFile(join(dir, "artifacts", "frames", "s1.png"), "the agent's own");
      (await takeBaseline(root, REF, "turn_1"))!.lease.letGo();
      const completed = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/complete`, payload: { outputs: ["artifacts/frames/s1.png"], leaseId }, headers });
      expect(completed.json().ok, completed.body).toBe(true);
      expect(await frame(dir)).toBe("first illustration");
      await reconcileTurn(root, REF, "turn_1");
      await app.close();
      expect(await lines(dir)).toEqual([]);
    });
  }
});

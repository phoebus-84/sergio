// ---------------------------------------------------------------------------
// /approve and /reject over HTTP (avg-qr4.3)
// ---------------------------------------------------------------------------
// `/approve` used to shell out to `vpr approve` and hand back whatever the
// subprocess printed. It now goes through `ExecutionService.review` in
// process, the same call the CLI makes, and its verdict depends on who is
// asking: the operator credential signs a grant, anything else — including
// no credential at all — only requests one. `/reject` is new.
//
// Setup copies `single-stage-route.test.ts`'s `appWithEpisode`: a throwaway
// library, a decoy `AVG_LIBRARY_ROOT` so a handler that falls back to the
// environment fails loudly, and the shipped `narrated-illustrated-video`
// manifest. `illustrations` is the stage under test: it declares
// `review: human` with `autopilot: true`, so — unlike `script`, which is
// `autopilot: false` and cannot yet be claimed over HTTP (Task 7) — it can be
// driven to `awaiting_review` through the real `/execute` route, exactly as
// "performs a stage the gateway has a handler for, and journals it" in
// single-stage-route.test.ts already proves.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent, parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const KEY = "operator-key-for-review-routes-test";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const STAGE = "illustrations";

async function episodeDir() {
  const root = await mkdtemp(join(tmpdir(), "gw-review-route-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await mkdir(join(dir, "assets", "images"), { recursive: true });
  return { root, dir };
}

/**
 * Record a stage as completed, the way a real run would — copied from
 * single-stage-route.test.ts. Three events, because replay identifies an
 * attempt by its lease: a terminal event with no lease cannot be placed in
 * the history.
 */
let seedCounter = 0;
async function seedCompleted(dir: string, stageId: string, outputs: string[] = []) {
  const leaseId = `seeded-${stageId}-${seedCounter++}`;
  const common = { episode: REF, actor: "runtime" as const };
  await appendJournalEvent(dir, {
    type: "stage-leased", ...common,
    data: {
      stageId, leaseId, attemptNumber: 1, ttlMs: 600_000,
      expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed",
    },
  });
  await appendJournalEvent(dir, {
    type: "stage-started", ...common, data: { stageId, leaseId, attemptNumber: 1 },
  });
  await appendJournalEvent(dir, {
    type: "stage-completed", ...common, data: { stageId, leaseId, attemptNumber: 1, outputs },
  });
}

async function seedUpTo(dir: string, ...stageIds: string[]) {
  for (const id of stageIds) await seedCompleted(dir, id);
}

async function journal(dir: string) {
  return parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"));
}

/**
 * The real routes over the real Fastify stack, pointed at a throwaway
 * library — `appWithEpisode` from single-stage-route.test.ts, plus the
 * operator key and a hook standing in for the auth middleware: it sets
 * `request.principal` from a test header instead of a bearer token, since
 * `registerProductionRoutes` installs no auth hook of its own (that lives in
 * server.ts's global preHandler — see gate-enforcement.test.ts for why these
 * route tests don't register it).
 */
async function appWithEpisode(opts: { withPrincipalHook?: boolean } = {}) {
  const { withPrincipalHook = true } = opts;
  const { root, dir } = await episodeDir();
  const decoy = await mkdtemp(join(tmpdir(), "gw-decoy-env-"));
  roots.push(decoy);
  vi.stubEnv("AVG_LIBRARY_ROOT", decoy);
  const app = Fastify();
  if (withPrincipalHook) {
    app.addHook("preHandler", async (req) => {
      (req as any).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
    });
  }
  const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
  registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: KEY });
  await app.ready();
  return { app, root, dir, decoy };
}

/** Drive `illustrations` to `awaiting_review`: seed its dependencies, write the asset the dispatcher reads, then execute it for real. */
async function toAwaitingReview(app: ReturnType<typeof Fastify>, dir: string) {
  await seedUpTo(dir, "brief", "script", "art-direction");
  await writeFile(join(dir, "assets", "images", "s1.png"), "not really a png, but bytes");
  const res = await app.inject({
    method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload: {},
  });
  const body = res.json();
  if (body.outcome?.status !== "awaiting_review") {
    throw new Error(`setup failed: expected awaiting_review, got ${JSON.stringify(body)}`);
  }
}

/** What the operator is shown to decide on (#215): the stage's reviewOf, from the status. */
const shown = async (app: { inject: (ask: { url: string; headers: Record<string, string> }) => PromiseLike<{ json(): unknown }> }): Promise<string> => {
  const { data } = (await app.inject({ url: `${BASE}/status`, headers: { "x-test-principal": "operator" } })).json() as { data: { stages: { stageId: string; reviewOf?: string }[] } };
  return data.stages.find(({ stageId }) => stageId === STAGE)!.reviewOf!;
};

describe("POST /stages/:stage/approve", () => {
  it("approve with the operator credential writes a signed grant", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`,
      headers: { "x-test-principal": "operator" }, payload: { reviewOf: await shown(app) },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.outcome.status).toBe("approved");

    const events = await journal(dir);
    const grant = events.find((e) => e.type === "approval-granted");
    expect(grant).toBeDefined();
    expect((grant!.data as { origin?: string }).origin).toBe("human");
    expect((grant!.data as { signature?: unknown }).signature).toBeDefined();
  });

  it("approve with the agent credential yields a request, not a grant", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`, payload: {},
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.outcome.status).toBe("requested");
  });

  it("a route with no principal set is an agent", async () => {
    const { app, dir } = await appWithEpisode({ withPrincipalHook: false });
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`, payload: {},
    });
    await app.close();

    expect(res.json().outcome.status).toBe("requested");
  });
});

// avg-qr4.3 final review, M1: the body schema declared only an unused
// `justification`, so Fastify stripped a `note`, and `pva_request_approval`
// had no way to ask without the route treating it as an approval.
describe("POST /stages/:stage/approve body", () => {
  it("passes the note through to the grant", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`,
      headers: { "x-test-principal": "operator" }, payload: { note: "the palette works", reviewOf: await shown(app) },
    });
    await app.close();

    expect(res.json().outcome.status).toBe("approved");
    const grant = (await journal(dir)).find((e) => e.type === "approval-granted");
    expect((grant!.data as { note?: string }).note).toBe("the palette works");
  });

  it("request: true writes a request with its note, even for the operator", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);
    const before = (await journal(dir)).length;

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`,
      headers: { "x-test-principal": "operator" }, payload: { request: true, note: "please check scene 3" },
    });
    await app.close();

    expect(res.json().outcome.status).toBe("requested");
    const added = (await journal(dir)).slice(before);
    expect(added.map((e) => e.type)).toEqual(["approval-requested"]);
    expect((added[0]!.data as { note?: string }).note).toBe("please check scene 3");
  });
});

describe("POST /stages/:stage/reject", () => {
  it("reject requires a note", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/reject`,
      headers: { "x-test-principal": "operator" }, payload: {},
    });
    await app.close();

    expect(res.statusCode).toBe(400);
  });

  it("reject with a note records it", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/reject`,
      headers: { "x-test-principal": "operator" }, payload: { note: "no", reviewOf: await shown(app) },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.outcome.status).toBe("rejected");

    const events = await journal(dir);
    const rejection = events.find((e) => e.type === "approval-rejected");
    expect(rejection).toBeDefined();
    expect((rejection!.data as { note?: string }).note).toBe("no");
  });

  // #215: a decision was signed on the files as they were when it arrived.
  it("answers 409 with what is there now when the stage changed since it was shown, and writes nothing", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);
    const read = async () => (await app.inject({
      method: "GET", url: `${BASE}/status`, headers: { "x-test-principal": "operator" },
    })).json().data.stages.find((s: { stageId: string }) => s.stageId === STAGE).reviewOf as string;
    const shown = await read();
    expect(shown).toMatch(/^1:[0-9a-f]{64}$/);
    const takes = (await app.inject({ method: "GET", url: `${BASE}/takes` })).json();
    const take = takes.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect(take.reviewOf).toBe(shown);

    // The agent writes the take's file again after the person read it.
    const { utimes } = await import("node:fs/promises");
    const file = join(dir, take.selected.paths[0]);
    await writeFile(file, "written again by the agent");
    const later = new Date(Date.now() + 5_000);
    await utimes(file, later, later);
    const before = await journal(dir);

    for (const [path, payload] of [["approve", { reviewOf: shown }], ["reject", { note: "no", reviewOf: shown }]] as const) {
      const res = await app.inject({
        method: "POST", url: `${BASE}/stages/${STAGE}/${path}`,
        headers: { "x-test-principal": "operator" }, payload,
      });
      expect(res.statusCode).toBe(409);
      const body = res.json();
      expect(body.error).toBe("CONFLICT");
      expect(body.message).toMatch(/changed since it was shown/);
      expect(body.details).toMatchObject({ stageId: STAGE, reviewOf: shown, attemptNumber: 1 });
      expect(body.details.currentReviewOf).toBe(await read());
      expect(body.details.currentReviewOf).not.toBe(shown);
    }
    expect(await journal(dir)).toEqual(before);

    const approved = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/approve`,
      headers: { "x-test-principal": "operator" }, payload: { reviewOf: await read() },
    });
    await app.close();
    expect(approved.json().outcome.status).toBe("approved");
  });

  // Review fix M5: a malformed reviewOf was answered 409, as a stage that changed.
  it("answers 400 to a reviewOf that is not one, and writes nothing", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);
    const before = await journal(dir);
    for (const [path, payload] of [["approve", { reviewOf: "garbage" }], ["reject", { note: "no", reviewOf: "garbage" }]] as const) {
      const res = await app.inject({
        method: "POST", url: `${BASE}/stages/${STAGE}/${path}`,
        headers: { "x-test-principal": "operator" }, payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toMatch(/reviewOf/);
    }
    await app.close();
    expect(await journal(dir)).toEqual(before);
  });

  // #210: the agent's rejection of a human gate was written as a request to
  // approve, and answered `ok: true` with `requested`.
  it("refuses a rejection with the agent's credential on a human gate, and writes nothing", async () => {
    const { app, dir } = await appWithEpisode();
    await toAwaitingReview(app, dir);
    const before = await journal(dir);

    const res = await app.inject({
      method: "POST", url: `${BASE}/stages/${STAGE}/reject`, payload: { note: "no" },
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const { outcome } = res.json();
    expect(outcome.status).toBe("blocked");
    expect(outcome.reasonCode).toBe("operator");
    expect(outcome.reason).toMatch(/only the operator rejects/);
    expect(await journal(dir)).toEqual(before);
  });
});

describe("a stage completed before its files' digests were recorded", () => {
  it("has no reviewOf in its status, is refused a decision that names nothing, and is approved with the takes' (ADR-0099)", async () => {
    const { app, dir } = await appWithEpisode();
    await seedUpTo(dir, "brief");
    await seedCompleted(dir, "script", ["artifacts/script.md"]);
    await writeFile(join(dir, "artifacts", "script.md"), "# A script\n");
    const operator = { "x-test-principal": "operator" };
    const stages = async (path: string) => {
      const body = (await app.inject({ url: `${BASE}/${path}`, headers: operator })).json();
      return (body.data?.stages ?? body.stages) as { stageId: string; reviewOf?: string }[];
    };
    const decide = (payload: object) => app.inject({ method: "POST", url: `${BASE}/stages/script/approve`, headers: operator, payload });
    const old = (path: string) => stages(path).then((all) => all.find(({ stageId }) => stageId === "script")!);
    expect((await old("status")).reviewOf).toBeUndefined();
    const { reviewOf } = await old("takes");
    expect(reviewOf).toMatch(/^1:[0-9a-f]{64}$/);
    expect((await decide({})).statusCode).toBe(400);
    expect((await decide({ reviewOf })).json().outcome.status).toBe("approved");
    await app.close();
  });

  it("and whose completion names no attempt, either: the takes' reviewOf is one the route takes", async () => {
    const operator = { "x-test-principal": "operator" };
    // None of its lines names one, or its completion alone does not.
    for (const [route, note, said, unnumbered] of [
      ["approve", {}, "approved", /./], ["reject", { note: "no" }, "rejected", /./], ["approve", {}, "approved", /^stage-completed$/],
    ] as const) {
      const { app, dir } = await appWithEpisode();
      await seedUpTo(dir, "brief");
      await seedCompleted(dir, "script", ["artifacts/script.md"]);
      await writeFile(join(dir, "artifacts", "script.md"), "# A script\n");
      // As an engine from before attempts were numbered wrote it: the writer of today refuses to.
      const file = join(dir, JOURNAL_RELATIVE_PATH);
      const lines = (await readFile(file, "utf-8")).trim().split("\n").map((line) => JSON.parse(line) as { type: string; data: { stageId: string; attemptNumber?: number } });
      for (const { type, data } of lines) if (data.stageId === "script" && unnumbered.test(type)) delete data.attemptNumber;
      await writeFile(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      const takes = (await app.inject({ url: `${BASE}/takes`, headers: operator })).json().stages as { stageId: string; reviewOf?: string }[];
      const { reviewOf } = takes.find(({ stageId }) => stageId === "script")!;
      expect(reviewOf).toMatch(/^[0-9]+:[0-9a-f]{64}$/);
      const answer = await app.inject({ method: "POST", url: `${BASE}/stages/script/${route}`, headers: operator, payload: { ...note, reviewOf } });
      expect([answer.statusCode, answer.json().outcome?.status], answer.body).toEqual([200, said]);
      await app.close();
    }
  });

  it("and one that has its digests and names no attempt: the status and the takes give one reviewOf, and the route takes it", async () => {
    const operator = { "x-test-principal": "operator" };
    for (const [route, note, said, unnumbered, attempt] of [
      ["approve", {}, "approved", /./, "0"], ["reject", { note: "no" }, "rejected", /./, "0"], ["approve", {}, "approved", /^stage-completed$/, "1"],
    ] as const) {
      const { app, dir } = await appWithEpisode();
      await toAwaitingReview(app, dir);
      const file = join(dir, JOURNAL_RELATIVE_PATH);
      const lines = (await readFile(file, "utf-8")).trim().split("\n").map((line) => JSON.parse(line) as { type: string; data: { stageId: string; attemptNumber?: number; digests?: unknown[] } });
      expect(lines.some(({ type, data }) => type === "stage-completed" && data.stageId === STAGE && data.digests)).toBe(true);
      for (const { type, data } of lines) if (data.stageId === STAGE && unnumbered.test(type)) delete data.attemptNumber;
      await writeFile(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      const reviewOf = await shown(app);
      expect(reviewOf).toMatch(new RegExp(`^${attempt}:[0-9a-f]{64}$`));
      const takes = (await app.inject({ url: `${BASE}/takes`, headers: operator })).json().stages as { stageId: string; reviewOf?: string }[];
      expect(takes.find(({ stageId }) => stageId === STAGE)!.reviewOf).toBe(reviewOf);
      const answer = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/${route}`, headers: operator, payload: { ...note, reviewOf } });
      expect([answer.statusCode, answer.json().outcome?.status], answer.body).toEqual([200, said]);
      await app.close();
    }
  });

  it("is told what keeps it from being decided on, when neither the status nor the takes can say what it is about", async () => {
    const operator = { "x-test-principal": "operator" };
    // No file recorded; one that is gone; one that is empty; a folder, as an old completion could name.
    const CASES: Record<string, { outputs: string[]; make?: (dir: string) => Promise<unknown>; why: RegExp }> = {
      "no output": { outputs: [], why: /recorded no outputs/ },
      "a file gone": { outputs: ["artifacts/script.md"], why: /script\.md.*no such file/ },
      "an empty file": { outputs: ["artifacts/script.md"], make: (dir) => writeFile(join(dir, "artifacts", "script.md"), ""), why: /script\.md.*empty/ },
      "a folder": { outputs: ["artifacts/script"], make: async (dir) => { await mkdir(join(dir, "artifacts", "script")); await writeFile(join(dir, "artifacts", "script", "one.md"), "one"); }, why: /cannot be reviewed/ },
    };
    for (const [what, { outputs, make, why }] of Object.entries(CASES)) {
      const { app, dir } = await appWithEpisode();
      await seedUpTo(dir, "brief");
      await seedCompleted(dir, "script", outputs);
      await make?.(dir);
      const about = async (path: string) => {
        const body = (await app.inject({ url: `${BASE}/${path}`, headers: operator })).json();
        return ((body.data?.stages ?? body.stages) as { stageId: string; reviewOf?: string }[]).find(({ stageId }) => stageId === "script")!.reviewOf;
      };
      expect(await about("status"), what).toBeUndefined();
      // The takes name one of no file, which decides nothing either: the answer is the same with it.
      const reviewOf = await about("takes");
      expect(reviewOf !== undefined, what).toBe(outputs.length === 0);
      for (const [route, payload] of [["approve", {}], ["reject", { note: "no" }], ...(reviewOf ? [["approve", { reviewOf }] as const] : [])] as const) {
        const answer = await app.inject({ method: "POST", url: `${BASE}/stages/script/${route}`, headers: operator, payload });
        expect([answer.statusCode, answer.json().outcome], `${what}: ${route} ${answer.body}`).toMatchObject([200, { status: "blocked", reason: expect.stringMatching(why) }]);
      }
      expect((await journal(dir)).filter(({ type }) => type.startsWith("approval-"))).toEqual([]);
      await app.close();
    }
  });
});

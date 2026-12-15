// ---------------------------------------------------------------------------
// The operator takes an attended stage for the agent (#216, ADR-0068)
// ---------------------------------------------------------------------------
// A film's `development` declares `autopilot: false`: the agent's claim of it
// is refused, and the work is still the agent's, done in conversation with the
// person. The person took the stage and copied the lease id to the agent by
// hand; the claim lasted the gateway's fifteen minutes; and any holder of the
// gateway's token could complete or give back the operator's own claim, the
// refusal of a wrong id naming the open one.
//
// Driven through `createGateway`, beside `approval-acceptance.test.ts`, for the
// same reason: the principal comes from the real Bearer headers.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken, resolveOperatorKey } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import type { WorkspaceService } from "../src/workspace/service.js";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";

const FILM = "a-film-for-the-agent";
const BASE = `/api/channels/${FILM}/series/_/episodes/_`;
const MINUTE = 60 * 1000;

const roots: string[] = [];
let gateway: GatewayInstance | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await gateway?.stop();
  gateway = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

/** A gateway over a temp library, with a new film in it, and both credentials. */
async function filmGateway(maxTtl = "") {
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", "");
  // Stated, so the test does not depend on the machine's: the claim the
  // operator takes for themselves lasts this long.
  vi.stubEnv("AVG_CLAIM_TTL_MS", String(15 * MINUTE));
  vi.stubEnv("AVG_AGENT_CLAIM_MAX_TTL_MS", maxTtl);
  const configDir = await mkdtemp(join(tmpdir(), "gw-for-agent-config-"));
  const libraryRoot = await mkdtemp(join(tmpdir(), "gw-for-agent-library-"));
  roots.push(configDir, libraryRoot);
  // The same value as `config.libraryRoots[0]`: see approval-acceptance.test.ts.
  vi.stubEnv("AVG_LIBRARY_ROOT", libraryRoot);

  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(configDir, "gateway-token");
  config.operatorKey.file = join(configDir, "operator-key");
  config.libraryRoots = [libraryRoot];
  const agentToken = resolveToken(config.token);
  const operatorKey = resolveOperatorKey(config.operatorKey.file);

  // The film's pipeline, as a film declares it; the workspace is not what
  // this test is about (see approval-acceptance.test.ts).
  const workspace = { getEpisode: async () => ({ pipeline: "film-project" }) } as unknown as WorkspaceService;
  gateway = await createGateway(config, agentToken, workspace);
  const app = gateway.app;

  const created = await app.inject({
    method: "POST", url: "/api/films",
    headers: { authorization: `Bearer ${operatorKey}` },
    payload: { slug: FILM, title: "A film for the agent" },
  });
  expect(created.statusCode).toBe(201);

  async function post(path: string, bearer: string, body: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: "POST", url: `${BASE}${path}`,
      headers: { authorization: `Bearer ${bearer}` },
      payload: body,
    });
    return { statusCode: res.statusCode, body: res.json(), text: res.body };
  }
  async function development(bearer: string) {
    const res = await app.inject({ method: "GET", url: `${BASE}/status`, headers: { authorization: `Bearer ${bearer}` } });
    return res.json().data.stages.find((s: { stageId: string }) => s.stageId === "development");
  }
  const dir = join(libraryRoot, FILM);
  const journal = () => readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch(() => "");
  async function treatment() {
    await mkdir(join(dir, "artifacts"), { recursive: true });
    await writeFile(join(dir, "artifacts", "treatment.md"), "# The film on paper\n");
    return ["artifacts/treatment.md"];
  }
  return { app, agentToken, operatorKey, post, development, journal, treatment };
}

describe("the operator takes an attended stage for the agent (#216)", () => {
  it("development: refused to the agent, taken for it, completed by it without being handed the id, reviewed, approved", async () => {
    const { agentToken, operatorKey, post, development, treatment } = await filmGateway();

    // The agent's claim of development is refused: a person has to take it.
    const refused = await post("/stages/development/claim", agentToken);
    expect(refused.body.outcome).toMatchObject({ status: "blocked", reasonCode: "attendance" });

    // The operator takes it for the agent. Two hours by default.
    const before = Date.now();
    const taken = await post("/stages/development/claim", operatorKey, { forAgent: true });
    expect(taken.body.outcome).toMatchObject({ status: "claimed", forAgent: true });
    expect(Date.parse(taken.body.outcome.expiresAt) - before).toBeGreaterThanOrEqual(2 * 60 * MINUTE - MINUTE);
    expect((await development(agentToken)).lease).toMatchObject({ state: "live", forAgent: true });
    // The claim's id is in the operator's status, which is what gives it back, and in no one else's.
    expect((await development(operatorKey)).lease.leaseId).toBe(taken.body.outcome.leaseId);
    expect((await development(agentToken)).lease.leaseId).toBeUndefined();

    // The agent claims it as any stage, and is answered with that claim.
    const claimed = await post("/stages/development/claim", agentToken);
    expect(claimed.body.outcome).toMatchObject({ status: "claimed", forAgent: true });
    const leaseId = claimed.body.outcome.leaseId;

    // And completes it, with the id its own claim gave it.
    const done = await post("/stages/development/complete", agentToken, { outputs: await treatment(), leaseId });
    expect(done.body.outcome.status).toBe("awaiting_review");

    // It waits for the person's review: the agent's approval is a request.
    const asked = await post("/stages/development/approve", agentToken);
    expect(asked.body.outcome.status).toBe("requested");
    expect((await development(operatorKey)).state).toBe("awaiting_review");

    const { reviewOf } = await development(operatorKey);
    // A reviewOf that is not one is a request got wrong (review fix M5).
    const malformed = await post("/stages/development/approve", operatorKey, { reviewOf: "garbage" });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body.error).toBe("VALIDATION");
    expect(malformed.body.message).toMatch(/reviewOf/);
    const approved = await post("/stages/development/approve", operatorKey, { reviewOf });
    expect(approved.body.outcome.status).toBe("approved");
    expect((await development(operatorKey)).state).toBe("completed");
  });

  it("a claim for the agent outlasts the work: the agent completes after the ordinary claim would have lapsed", async () => {
    const { agentToken, operatorKey, post, treatment } = await filmGateway();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00Z") });

    const taken = await post("/stages/development/claim", operatorKey, { forAgent: true, ttlMs: 3 * 60 * MINUTE });
    expect(taken.body.outcome.expiresAt).toBe("2026-12-01T13:00:00.000Z");
    const claimed = await post("/stages/development/claim", agentToken);

    // Forty minutes of conversation: past the fifteen of an ordinary claim.
    vi.setSystemTime(new Date("2026-12-01T10:40:00Z"));
    const done = await post("/stages/development/complete", agentToken, {
      outputs: await treatment(), leaseId: claimed.body.outcome.leaseId,
    });
    expect(done.body.outcome.status).toBe("awaiting_review");
  });

  it("an ordinary claim of the operator's lapses in that time, as before", async () => {
    const { operatorKey, post, treatment } = await filmGateway();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00Z") });

    const taken = await post("/stages/development/claim", operatorKey);
    expect(taken.body.outcome.expiresAt).toBe("2026-12-01T10:15:00.000Z");
    vi.setSystemTime(new Date("2026-12-01T10:40:00Z"));
    const done = await post("/stages/development/complete", operatorKey, {
      outputs: await treatment(), leaseId: taken.body.outcome.leaseId,
    });
    expect(done.body.outcome.status).toBe("failed");
    expect(done.body.outcome.reason).toMatch(/lapsed/);
  });

  // Review fix M2: "NaN" refused every claim for the agent ("between 60000 and NaN ms").
  it("keeps the default bound when AVG_AGENT_CLAIM_MAX_TTL_MS is not a length, and refuses with the true one", async () => {
    for (const setting of ["NaN", "0", "1e20"]) {
      const { operatorKey, post } = await filmGateway(setting);
      const taken = await post("/stages/development/claim", operatorKey, { forAgent: true });
      expect(taken.body.outcome.status).toBe("claimed");
      const tooLong = await post("/stages/screenplay/claim", operatorKey, { forAgent: true, ttlMs: 1e15 });
      expect(tooLong.body.outcome.reason).toMatch(/between 60000 and 28800000 ms/);
      await gateway?.stop();
      gateway = undefined;
    }
  });

  it("refuses the agent what is the operator's, writes nothing, and does not tell it the claim's id", async () => {
    const { agentToken, operatorKey, post, journal, treatment } = await filmGateway();

    // The agent cannot claim "for the agent".
    const forItself = await post("/stages/development/claim", agentToken, { forAgent: true });
    expect(forItself.body.outcome).toMatchObject({ status: "blocked", reasonCode: "operator" });
    // A length is said only with forAgent.
    expect((await post("/stages/development/claim", operatorKey, { ttlMs: 60 * MINUTE })).statusCode).toBe(400);
    // Longer than eight hours is refused.
    const tooLong = await post("/stages/development/claim", operatorKey, { forAgent: true, ttlMs: 9 * 60 * MINUTE });
    expect(tooLong.body.outcome.status).toBe("blocked");
    expect(await journal()).toBe("");

    // The operator's own claim of an attended stage.
    const own = await post("/stages/development/claim", operatorKey);
    expect(own.body.outcome.status).toBe("claimed");
    const leaseId: string = own.body.outcome.leaseId;
    const outputs = await treatment();
    const written = await journal();
    expect(written).toContain('"stage-leased"');

    // The agent's claim is not answered with it, nor told it.
    const claim = await post("/stages/development/claim", agentToken);
    expect(claim.body.outcome.status).toBe("blocked");
    expect(claim.text).not.toContain(leaseId);

    // The agent cannot complete, fail or give it back, even with its id.
    for (const body of [
      { outputs, leaseId },
      { failed: true, error: "x", leaseId },
      { released: true, leaseId },
    ]) {
      const out = await post("/stages/development/complete", agentToken, body);
      expect(out.body.outcome).toMatchObject({ status: "blocked", reasonCode: "holder" });
    }
    // A wrong id is refused without naming the open one.
    const wrong = await post("/stages/development/complete", agentToken, { released: true, leaseId: "not-the-claim" });
    expect(wrong.body.outcome.status).toBe("blocked");
    expect(wrong.text).not.toContain(leaseId);
    expect(await journal()).toBe(written);

    // The operator is told it, and closes the claim.
    const operatorWrong = await post("/stages/development/complete", operatorKey, { released: true, leaseId: "not-the-claim" });
    expect(operatorWrong.body.outcome.reason).toContain(leaseId);
    const done = await post("/stages/development/complete", operatorKey, { outputs, leaseId });
    expect(done.body.outcome.status).toBe("awaiting_review");
  });
});

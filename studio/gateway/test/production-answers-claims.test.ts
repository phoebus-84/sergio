// A stage taken for the agent, claimed, completed and decided on, through the
// real gateway with both credentials, is answered as @studio/contracts says
// (#195, #216, #215, ADR-0063). Every status below is held to StatusAnswer,
// asked by the operator and by the agent, and every claim, completion and
// decision to OutcomeAnswer: the operator's status names an open claim's
// `leaseId` and the agent's does not; a claim taken for the agent carries
// `forAgent` and `expiresAt`; only a stage waiting for its review carries a
// `reviewOf`; the agent's dry run of a stage held for it is `would-run` with
// `dryRun`; a completion that is not the caller's is `blocked`, `holder`. A
// `reviewOf` not of its form is refused 400 in the gateway's own envelope,
// which no production-answers definition claims.
//
// The composition is claim-for-agent-acceptance.test.ts's: createGateway over
// a scratch library, the principal from the real Bearer headers.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCTION_ANSWERS, PRODUCTION_ROUTES, validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import type { WorkspaceService } from "../src/workspace/service.js";

type Route = keyof typeof PRODUCTION_ROUTES;

const FILM = "a-film-for-the-schema";
const BASE = `/api/channels/${FILM}/series/_/episodes/_`;
const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const STAGE = "development";

const roots: string[] = [];
let gateway: GatewayInstance | undefined;
afterEach(async () => {
  await gateway?.stop();
  gateway = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

async function filmGateway() {
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", "");
  vi.stubEnv("AVG_CLAIM_TTL_MS", String(15 * 60 * 1000));
  vi.stubEnv("AVG_AGENT_CLAIM_MAX_TTL_MS", "");
  const configDir = await mkdtemp(join(tmpdir(), "gw-production-claims-config-"));
  const libraryRoot = await mkdtemp(join(tmpdir(), "gw-production-claims-library-"));
  roots.push(configDir, libraryRoot);
  vi.stubEnv("AVG_LIBRARY_ROOT", libraryRoot);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(configDir, "gateway-token");
  config.operatorKey.file = join(configDir, "operator-key");
  config.libraryRoots = [libraryRoot];
  const agent = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const workspace = { getEpisode: async () => ({ pipeline: "film-project" }) } as unknown as WorkspaceService;
  gateway = await createGateway(config, agent, workspace);
  const app = gateway.app;
  const created = await app.inject({ method: "POST", url: "/api/films", headers: { authorization: `Bearer ${operator}` }, payload: { slug: FILM, title: "A film for the schema" } });
  expect(created.statusCode).toBe(201);

  async function send(method: "GET" | "POST", path: string, bearer: string, payload?: Record<string, unknown>) {
    const response = await app.inject({ method, url: `${BASE}${path}`, headers: { authorization: `Bearer ${bearer}` }, ...(method === "POST" ? { payload: payload ?? {} } : {}) });
    return { status: response.statusCode, body: response.json() };
  }

  /** The route's answer, sent 200 and held to the route's schema. */
  async function answer(route: Route, path: string, bearer: string, payload?: Record<string, unknown>) {
    const { status, body } = await send(route.split(" ")[0] as "GET" | "POST", path, bearer, payload);
    expect(status, `${path} ${JSON.stringify(body)}`).toBe(200);
    expect(validateProductionAnswer(PRODUCTION_ROUTES[route], body), path).toEqual([]);
    return body;
  }

  /** The stage under test in the status, asked by `bearer`, the whole answer held to StatusAnswer. */
  async function stage(bearer: string) {
    const status = await answer(`GET ${UNIT}/status`, "/status", bearer);
    for (const each of status.data.stages) {
      // Only a stage waiting for its review is given what a decision would be about (#215).
      if (each.reviewOf !== undefined) expect(each.state).toBe("awaiting_review");
    }
    return status.data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
  }

  async function treatment() {
    await mkdir(join(libraryRoot, FILM, "artifacts"), { recursive: true });
    await writeFile(join(libraryRoot, FILM, "artifacts", "treatment.md"), "# The film on paper\n");
    return ["artifacts/treatment.md"];
  }

  return { agent, operator, send, answer, stage, treatment };
}

const claim = `POST ${UNIT}/stages/:stage/claim` as const;
const complete = `POST ${UNIT}/stages/:stage/complete` as const;
const approve = `POST ${UNIT}/stages/:stage/approve` as const;

describe("a stage taken for the agent, as the schema says to each of the two", () => {
  it("answers the status, the claims, the dry run, the completion and the decisions by operator and by agent", async () => {
    const { agent, operator, send, answer, stage, treatment } = await filmGateway();
    expect((await stage(agent)).lease).toEqual({ state: "none" });
    expect((await answer(claim, `/stages/${STAGE}/claim`, agent)).outcome).toMatchObject({ status: "blocked", reasonCode: "attendance" });

    const taken = (await answer(claim, `/stages/${STAGE}/claim`, operator, { forAgent: true })).outcome;
    expect(taken).toMatchObject({ status: "claimed", forAgent: true, expiresAt: expect.any(String), leaseId: expect.any(String) });
    // The claim's id is in the operator's status, and in no one else's (#216).
    expect((await stage(operator)).lease).toEqual({ state: "live", holder: expect.any(String), expiresAt: taken.expiresAt, forAgent: true, leaseId: taken.leaseId });
    const toAgent = (await stage(agent)).lease;
    expect(toAgent).toMatchObject({ state: "live", forAgent: true, expiresAt: taken.expiresAt });
    expect(toAgent.leaseId).toBeUndefined();

    // The agent's dry run of the stage held for it says it is one (#216).
    const dry = (await answer(claim, `/stages/${STAGE}/claim`, agent, { dryRun: true })).outcome;
    expect(dry).toMatchObject({ status: "would-run", dryRun: true, forAgent: true, expiresAt: taken.expiresAt });
    expect(dry.leaseId).toBeUndefined();

    const claimed = (await answer(claim, `/stages/${STAGE}/claim`, agent)).outcome;
    expect(claimed).toMatchObject({ status: "claimed", forAgent: true });
    const done = (await answer(complete, `/stages/${STAGE}/complete`, agent, { outputs: await treatment(), leaseId: claimed.leaseId })).outcome;
    expect(done.status).toBe("awaiting_review");

    expect((await answer(approve, `/stages/${STAGE}/approve`, agent)).outcome.status).toBe("requested");
    const waiting = await stage(operator);
    expect(waiting).toMatchObject({ state: "awaiting_review", reviewOf: expect.stringMatching(/^\d+:[0-9a-f]{64}$/) });
    expect((await stage(agent)).reviewOf).toBe(waiting.reviewOf);

    // A reviewOf not of its form is refused before the service decides, in the gateway's envelope (#215).
    const malformed = await send("POST", `/stages/${STAGE}/approve`, operator, { reviewOf: "garbage" });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ error: "VALIDATION", message: expect.stringMatching(/reviewOf/), correlationId: expect.any(String) });
    expect(Object.keys(malformed.body).filter((key) => !["error", "message", "correlationId", "details"].includes(key))).toEqual([]);
    for (const definition of PRODUCTION_ANSWERS) expect(validateProductionAnswer(definition, malformed.body)).not.toEqual([]);

    expect((await answer(approve, `/stages/${STAGE}/approve`, operator, { reviewOf: waiting.reviewOf })).outcome.status).toBe("approved");
    const approved = await stage(operator);
    expect(approved.state).toBe("completed");
    expect(approved.reviewOf).toBeUndefined();
  });

  it("answers a completion that is not the agent's to make as blocked, holder", async () => {
    const { agent, operator, answer, stage, treatment } = await filmGateway();
    const own = (await answer(claim, `/stages/${STAGE}/claim`, operator)).outcome;
    expect(own.status).toBe("claimed");
    expect((await stage(operator)).lease.leaseId).toBe(own.leaseId);
    expect((await stage(agent)).lease.leaseId).toBeUndefined();
    const refused = (await answer(complete, `/stages/${STAGE}/complete`, agent, { outputs: await treatment(), leaseId: own.leaseId })).outcome;
    expect(refused).toMatchObject({ status: "blocked", reasonCode: "holder" });
  });
});

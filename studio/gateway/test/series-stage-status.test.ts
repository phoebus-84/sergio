// ---------------------------------------------------------------------------
// A spec-driven series episode's status through the gateway (avg-qwc): what
// Pi's pva_gather_context and the web studio's stage list read. Its stages
// come from its files, not the journal, since Pi makes it with tools that
// write files.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { specEpisode } from "@studio/episode/testing";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const REF = { channel: "sample", series: "poetry", episode: "morning" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function app(pipeline: string) {
  const root = await mkdtemp(join(tmpdir(), "gw-series-status-"));
  roots.push(root);
  specEpisode(join(root, REF.channel, "series", REF.series, "episodes", REF.episode), REF);
  const fastify = Fastify();
  const workspace = { getEpisode: async () => ({ pipeline }) } as unknown as WorkspaceService;
  registerProductionRoutes(fastify, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: null });
  await fastify.ready();
  return fastify;
}

describe("GET /status of a spec-driven series episode", () => {
  it("reads its stages from its files", async () => {
    const res = await (await app("series-production")).inject({ method: "GET", url: `${BASE}/status` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.data.source).toBe("files");
    const by = Object.fromEntries(body.data.stages.map((s: { stageId: string; state: string; stateReason: string }) => [s.stageId, s]));
    expect([by.spec.state, by.pictures.state, by.takes.state, by.timeline.state]).toEqual(["completed", "completed", "completed", "pending"]);
    expect(by.timeline.stateReason).toContain("pva_build_timeline");
  });
});

// Who accepts each stage (ADR-0126), beside who may do it: the same field and
// the same words for an episode and for a film's shot, before anything waits.
interface Said { stageId: string; state: string; attended?: true; reviewOf?: string; review?: { reviewOf?: string }; acceptance: { by: string; rule?: string } }

describe("GET /status says who accepts each stage", () => {
  /** The production routes over `root`, asked as the person or as the agent; every status is held to its schema. */
  async function routes(root: string, base: string, pipeline: string) {
    const fastify = Fastify();
    fastify.addHook("preHandler", async (request) => {
      (request as { principal?: string }).principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
    });
    registerProductionRoutes(fastify, {} as unknown as RuntimeClient, { getEpisode: async () => ({ pipeline }) } as unknown as WorkspaceService, { libraryRoot: root, operatorKey: "k" });
    await fastify.ready();
    const headers = (who: "person" | "agent") => ({ "x-test-principal": who === "person" ? "operator" : "agent" });
    const stages = async (who: "person" | "agent" = "agent"): Promise<Said[]> => {
      const body = (await fastify.inject({ method: "GET", url: `${base}/status`, headers: headers(who) })).json();
      expect(validateProductionAnswer("StatusAnswer", body)).toEqual([]);
      return body.data.stages;
    };
    const post = async (who: "person" | "agent", stage: string, action: string, payload: object = {}) =>
      (await fastify.inject({ method: "POST", url: `${base}/stages/${stage}/${action}`, headers: headers(who), payload })).json().outcome;
    const of = async (id: string) => (await stages()).find((s) => s.stageId === id)!;
    /** An approval of what the status shows now, as a client sends one. */
    const approve = async (who: "person" | "agent", id: string) => {
      const shown = await of(id);
      return (await post(who, id, "approve", { reviewOf: shown.reviewOf ?? shown.review?.reviewOf })).status;
    };
    return { stages, post, of, approve };
  }
  const newRoot = async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-acceptance-"));
    roots.push(root);
    return root;
  };

  it("of an episode that follows its files: its rules, its person, and its files where no gate is", async () => {
    const root = await newRoot();
    specEpisode(join(root, REF.channel, "series", REF.series, "episodes", REF.episode), REF);
    const { stages, of, approve } = await routes(root, BASE, "series-production");
    const files = { by: "files" };
    const said = [
      ["spec", files], ["pictures", files], ["takes", files], ["timeline", files],
      ["check", { by: "rule", rule: "poetry-short@1.0.0" }], ["sheet", { by: "person" }], ["render", { by: "rule", rule: "render-audit" }],
    ];
    expect((await stages()).map((s) => [s.stageId, s.acceptance])).toEqual(said);
    expect((await stages("person")).map((s) => [s.stageId, s.acceptance])).toEqual(said);

    // Asked for, the spec's review is a person's: the agent's approval asked for it, and is none.
    expect(await approve("agent", "spec")).toBe("requested");
    expect(await of("spec")).toMatchObject({ state: "awaiting_review", acceptance: { by: "person" } });
    expect(await approve("agent", "spec")).toBe("requested");
    expect((await of("spec")).state).toBe("awaiting_review");
    expect(await approve("person", "spec")).toBe("approved");
    expect(await of("spec")).toMatchObject({ state: "completed", acceptance: { by: "person" } });
  });

  it("of a film's shot: a person of its takes, before they are made, while they wait and after", async () => {
    const root = await newRoot();
    createFilm(root, { slug: "a-film", title: "A film" });
    createScene(root, { film: "a-film", slug: "010-shore", title: "The shore" });
    createShot(root, { film: "a-film", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    const shot = join(root, "a-film", "scenes", "010-shore", "shots", "010-sky");
    const { stages, post, of, approve } = await routes(root, "/api/channels/a-film/series/010-shore/episodes/010-sky", "film-shot");
    const said = [["plan", undefined, { by: "nobody" }], ["media", true, { by: "person" }], ["cut", undefined, { by: "nobody" }], ["render", undefined, { by: "nobody" }]];
    const now = async () => (await stages()).map((s) => [s.stageId, s.attended, s.acceptance]);
    expect(await now()).toEqual(said);

    const plan = await post("agent", "plan", "claim");
    expect(plan.status).toBe("claimed");
    await writeFile(join(shot, "artifacts", "shot-plan.md"), "# The plan\n");
    expect((await post("agent", "plan", "complete", { leaseId: plan.leaseId, outputs: ["artifacts/shot-plan.md"] })).status).toBe("completed");

    expect((await post("person", "media", "claim", { forAgent: true })).status).toBe("claimed");
    const media = await post("agent", "media", "claim");
    await writeFile(join(shot, "artifacts", "candidates.json"), "{}\n");
    expect((await post("agent", "media", "complete", { leaseId: media.leaseId, outputs: ["artifacts/candidates.json"] })).status).toBe("awaiting_review");
    expect(await now()).toEqual(said);
    expect(await approve("agent", "media")).toBe("requested");
    expect((await of("media")).state).toBe("awaiting_review");
    expect(await approve("person", "media")).toBe("approved");
    expect((await of("media")).state).toBe("completed");
    expect(await now()).toEqual(said);
  });
});

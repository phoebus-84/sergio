// ---------------------------------------------------------------------------
// A person's decision on an episode's spec, through the gateway (ADR-0099)
// ---------------------------------------------------------------------------
// A spec-driven episode's stages follow its files: no claim completes its
// spec, so the stage routes used to answer that it "has not completed" of a
// spec the status said was complete, and no decision on it could be made.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { writeEditTimeline } from "@studio/episode";
import { editSpec, specEpisode } from "@studio/episode/testing";
import { isSpecSentBack, type SpecSentBackError } from "@studio/contracts/src/spec-hold.mjs";
import { specHold, type SpecHold } from "@studio/runtime/spec-hold";
import { reviewOfTake } from "@studio/contracts/src/gate-review.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { freeSpace } from "@studio/contracts/src/unit-space.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import type { SeriesWaiting } from "@studio/contracts/bindings/ts/series-answers.ts";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { builtinPipelinesPath } from "../src/runtime/client.js";
import { createGateway } from "../src/server.js";

const REF = { channel: "sample", series: "poetry", episode: "morning" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
  vi.unstubAllEnvs();
});

interface Review { state: string; reviewOf?: string; decision?: string; note?: string; origin?: string; reason?: string; files?: { path: string; revision: string }[] }
interface Stage { stageId: string; state: string; stateReason?: string; stateReasonCode?: string; dependenciesMet: boolean; review?: Review; hold?: Record<string, unknown> }

type Studio = Awaited<ReturnType<typeof studio>>;

async function studio() {
  const root = mkdtempSync(join(tmpdir(), "gw-spec-review-"));
  const keys = mkdtempSync(join(tmpdir(), "gw-spec-review-keys-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }), () => rmSync(keys, { recursive: true, force: true }));
  const episode = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  specEpisode(episode, REF);
  mkdirSync(join(episode, "journal"), { recursive: true });
  writeFileSync(join(episode, JOURNAL_RELATIVE_PATH), "");
  writeFileSync(join(episode, "pipeline.yaml"), "pipeline: series-production\n");
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.agentChoiceFile = join(keys, "agent-choice.json");
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token);
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const said: { type: string; data: Record<string, unknown> }[] = [];
  gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => { said.push(event as never); } });
  const ask = async (who: "person" | "agent", method: "GET" | "POST" | "PUT", url: string, payload?: object) => {
    const answer = await gateway.app.inject({ method, url: `${BASE}${url}`, headers: { authorization: `Bearer ${who === "person" ? operator : token}` }, ...(payload ? { payload } : {}) });
    return { status: answer.statusCode, body: answer.json() };
  };
  const stages = async (): Promise<Record<string, Stage>> => {
    const { body } = await ask("person", "GET", "/status");
    expect(validateProductionAnswer("StatusAnswer", body)).toEqual([]);
    return Object.fromEntries(body.data.stages.map((s: Stage) => [s.stageId, s]));
  };
  /** What the status gives a person to decide on. */
  const shown = async () => (await stages()).spec!.review!.reviewOf;
  const reviews = () => (parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as { type: string; data: Record<string, unknown> }[])
    .filter(({ type }) => type.startsWith("approval-"));
  const heard = async (type: string, holds: (data: Record<string, unknown>) => boolean = () => true) => {
    for (let i = 0; i < 100; i++) {
      const found = said.find((event) => event.type === type && holds(event.data));
      if (found) return found.data;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`no ${type} among ${said.map((event) => event.type).join(", ")}`);
  };
  return { root, episode, gateway, operator, ask, stages, shown, reviews, heard, said };
}

/**
 * What building the episode comes to, asked of the function every tool and
 * stage that builds goes through (@studio/episode; the agent's spec-hold.test
 * holds that they do), with no key, as a tool has none: the refusal, or null
 * when it was built. That a person's run of a tool through the gateway answers
 * the same is held in tool-runs-studio.test.ts, which has the tools loaded.
 */
function refusal(s: Studio, episode = REF.episode): SpecSentBackError | null {
  try {
    writeEditTimeline(join(s.root, REF.channel, "series", REF.series, "episodes", episode), { episodeRef: { ...REF, episode } });
    return null;
  } catch (error) {
    if (!isSpecSentBack(error)) throw error;
    return error;
  }
}
/** That it is refused, and what a tool answers with then. */
async function held(s: Studio, why: string, episode = REF.episode): Promise<SpecHold> {
  const refused = refusal(s, episode);
  expect(refused, why).not.toBeNull();
  const hold = (await specHold({ libraryRoot: s.root, ref: { ...REF, episode }, builtinPipelines: builtinPipelinesPath() }))!;
  expect(hold, why).toMatchObject({ code: "spec-sent-back", origin: "human", note: "Shorter.", message: refused!.message });
  expect(validateProductionAnswer("SpecHold", hold)).toEqual([]);
  return hold;
}

describe("a person decides on an episode's spec", () => {
  it("approves it as it was read, and the approval is signed and in the journal", async () => {
    const s = await studio();
    const { spec } = await s.stages();
    expect(spec).toMatchObject({ state: "completed", review: { state: "unreviewed", reviewOf: expect.stringMatching(/^0:[0-9a-f]{64}$/) } });
    const answer = await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: spec!.review!.reviewOf, note: "Good." });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: { status: "approved", outputs: ["episode-spec.json"] } } });
    expect(validateProductionAnswer("OutcomeAnswer", answer.body)).toEqual([]);
    expect(s.reviews()).toMatchObject([{ type: "approval-granted", data: { origin: "human", stageId: "spec", signature: expect.any(String), note: "Good.", reviewOf: spec!.review!.reviewOf } }]);
    expect((await s.stages()).spec).toMatchObject({ state: "completed", review: { state: "approved", decision: "approved", origin: "human" } });
    expect(await s.heard("review.answered")).toMatchObject({ stageId: "spec", decision: "approved", origin: "human" });
  });

  it("sends it back with a note: the spec waits, and what its files show of the other stages is not hidden", async () => {
    const s = await studio();
    const before = await s.stages();
    const answer = await s.ask("person", "POST", "/stages/spec/reject", { reviewOf: before.spec!.review!.reviewOf, note: "The second line is not in the poem." });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, outcome: { status: "rejected" } } });
    const after = await s.stages();
    expect(after.spec).toMatchObject({
      state: "awaiting_review", stateReasonCode: "review", stateReason: expect.stringContaining("The second line is not in the poem."),
      review: { state: "rejected", note: "The second line is not in the poem.", origin: "human" },
    });
    expect([after.pictures!.state, after.pictures!.dependenciesMet]).toEqual([before.pictures!.state, false]);
    expect(await s.heard("review.answered")).toMatchObject({ decision: "rejected" });
    expect(await s.heard("stage.changed", (data) => data.stageId === "spec")).toMatchObject({ previousState: "completed", newState: "awaiting_review" });
  });

  it("is refused on a spec changed since it was read, and nothing is recorded", async () => {
    const s = await studio();
    const read = (await s.stages()).spec!.review!.reviewOf;
    editSpec(s.episode, (spec) => { spec.revision = 7; });
    for (const [route, body] of [["approve", {}], ["reject", { note: "No." }]] as const) {
      const answer = await s.ask("person", "POST", `/stages/spec/${route}`, { ...body, reviewOf: read });
      expect(answer).toMatchObject({ status: 409, body: { error: "CONFLICT", details: { stageId: "spec", reviewOf: read, currentReviewOf: (await s.stages()).spec!.review!.reviewOf } } });
    }
    expect(s.reviews()).toEqual([]);
  });

  it("no longer holds once the spec changes: by a code, and on the event stream; and again when it is put back", async () => {
    const s = await studio();
    const text = readFileSync(join(s.episode, "episode-spec.json"), "utf-8");
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    await s.heard("review.answered");
    editSpec(s.episode, (spec) => { spec.revision = 7; });
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", stateReasonCode: "review", review: { state: "changed", decision: "approved" } });
    expect(await s.heard("review.invalidated")).toMatchObject({ unit: "sample/poetry/morning", stageId: "spec", code: "changed", decision: "approved" });
    expect(await s.heard("stage.changed", (data) => data.newState === "awaiting_review")).toMatchObject({ stageId: "spec" });
    writeFileSync(join(s.episode, "episode-spec.json"), text);
    expect((await s.stages()).spec).toMatchObject({ state: "completed", review: { state: "approved" } });
  });

  it("is of the stage as v0.8.0 had it: one signed before stages said what they ask still holds (ADR-0096)", async () => {
    const s = await studio();
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    // The hash of `spec` by v0.8.0's own loader and planHashOf: a key that enters it asks everyone to approve their specs again.
    expect(s.reviews()).toMatchObject([{ data: { binding: { planHash: "942e6c52c8ec03a4888c751bc08e2e3825661d8d27970247e3e465640d502f90" } } }]);
    expect((await s.stages()).spec!.review!.state).toBe("approved");
  });

  it("is about the spec alone: the models its pipeline.yaml says are chosen after, and it holds (ADR-0096)", async () => {
    const s = await studio();
    const before = await s.shown();
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: before });
    writeFileSync(join(s.episode, "pipeline.yaml"), "pipeline: series-production\nmodels:\n  still-from-prompt: fal:fal-ai/some-model\n");
    expect((await s.stages()).spec).toMatchObject({ state: "completed", review: { state: "approved", reviewOf: before, files: [{ path: "episode-spec.json" }] } });
  });

  it("is among what waits in its series while it is asked, sent back or to be read again: with whose word, and since when (ADR-0098)", async () => {
    const s = await studio();
    const waits = async () => {
      const answer = await s.gateway.app.inject({ url: `/api/channels/${REF.channel}/series/${REF.series}/waiting`, headers: { authorization: `Bearer ${s.operator}` } });
      expect([answer.statusCode, validateSeriesAnswer("SeriesWaiting", answer.json())], answer.body).toEqual([200, []]);
      return (answer.json() as SeriesWaiting).waiting.filter(({ stage }) => stage.stageId === "spec");
    };
    expect(await waits()).toEqual([]);
    await s.ask("agent", "POST", "/stages/spec/approve", { note: "Please read it." });
    const asked = (await s.stages()).spec!.review as Review & { at: string };
    expect(await waits()).toMatchObject([{ kind: "review", source: "files", since: asked.at, request: { origin: "agent", note: "Please read it." }, rejection: null, stage: { review: { reviewOf: asked.reviewOf } } }]);
    await s.ask("person", "POST", "/stages/spec/reject", { reviewOf: asked.reviewOf, note: "Shorter." });
    const sent = (await s.stages()).spec!.review as Review & { at: string };
    expect(await waits()).toMatchObject([{ kind: "review", since: sent.at, rejection: { origin: "human", note: "Shorter.", at: sent.at } }]);
    // Changed since: the rejection was of other bytes, and no record says when the file changed.
    editSpec(s.episode, (spec) => { spec.revision = 7; });
    expect(await waits()).toMatchObject([{ kind: "review", since: null, rejection: null, stage: { review: { state: "changed" } } }]);
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    expect(await waits()).toEqual([]);
  });

  it("does not hold a spec sent back once it was changed: it waits to be read again", async () => {
    const s = await studio();
    await s.ask("person", "POST", "/stages/spec/reject", { note: "Shorter.", reviewOf: await s.shown() });
    editSpec(s.episode, (spec) => { spec.revision = 7; });
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", review: { state: "changed", decision: "rejected", note: "Shorter." } });
  });

  it("keeps the bytes it was made on when space is freed: put back, it holds again (ADR-0094)", async () => {
    const s = await studio();
    const file = join(s.episode, "episode-spec.json");
    const approved = readFileSync(file, "utf-8");
    expect((await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() })).body.outcome.status).toBe("approved");
    for (const revision of [7, 8, 9]) {
      const content = JSON.stringify({ ...JSON.parse(approved), revision });
      expect((await s.ask("person", "PUT", "/files", { path: "episode-spec.json", content })).status).toBe(200);
    }
    expect((await s.stages()).spec!.review!.state).toBe("changed");
    // The routes free nothing younger than a day: the same step on a clock ahead.
    const freed = await freeSpace(s.root, REF, { dryRun: false, keepLast: 1, olderThanDays: 1 }, { origin: "human", now: () => Date.now() + 40 * 24 * 60 * 60 * 1000, parseYaml: parse });
    expect(freed).toMatchObject({ keptVersions: { count: 1 }, spared: expect.arrayContaining([expect.objectContaining({ why: "approval" })]) });
    const kept = (await s.ask("person", "GET", "/revisions?path=episode-spec.json")).body.revisions as { id: string; revision: string; contentAvailable: boolean }[];
    const sha = createHash("sha256").update(approved).digest("hex").slice(0, 16);
    const one = kept.find(({ revision, contentAvailable }) => contentAvailable && revision === sha);
    expect([kept.filter(({ contentAvailable }) => contentAvailable).length, one !== undefined]).toEqual([2, true]);
    const back = await s.ask("person", "POST", "/revisions/restore", { path: "episode-spec.json", id: one!.id });
    expect([back.status, readFileSync(file, "utf-8")], JSON.stringify(back.body)).toEqual([200, approved]);
    expect((await s.stages()).spec!.review).toMatchObject({ state: "approved" });
  });

  it("is not made on a spec that is not finished", async () => {
    const s = await studio();
    writeFileSync(join(s.episode, "episode-spec.json"), readFileSync(join(s.episode, "episode-spec.json"), "utf-8").replace(/"revision": \d+/, '"revision": 1, "title": "__FILL__"'));
    const answer = await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    expect(answer.body.outcome).toMatchObject({ status: "blocked", reasonCode: "unfinished", reason: expect.stringContaining("placeholder") });
    expect(validateProductionAnswer("OutcomeAnswer", answer.body)).toEqual([]);
    expect(s.reviews()).toEqual([]);
  });

  it("is refused by another code while a run holds the stage: that one passes with a second try", async () => {
    const s = await studio();
    const reviewOf = await s.shown();
    const locks = join(s.episode, ".locks");
    mkdirSync(locks, { recursive: true });
    const lock = join(locks, `${Buffer.from("stage:spec").toString("base64url")}.lock`);
    writeFileSync(lock, JSON.stringify({ token: "a run's", resource: "stage:spec", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    const answer = await s.ask("person", "POST", "/stages/spec/approve", { reviewOf });
    expect(answer.body.outcome).toMatchObject({ status: "blocked", reasonCode: "stage-held" });
    expect(validateProductionAnswer("OutcomeAnswer", answer.body)).toEqual([]);
    rmSync(lock);
    expect((await s.ask("person", "POST", "/stages/spec/approve", { reviewOf })).body.outcome.status).toBe("approved");
  });
});

describe("what a person's decision says", () => {
  it("names what they saw, and why it is sent back: one that does not is refused, and nothing recorded", async () => {
    const s = await studio();
    const { reviewOf } = (await s.stages()).spec!.review!;
    expect(await s.ask("person", "POST", "/stages/spec/approve", {})).toMatchObject({ status: 400, body: { error: "VALIDATION", message: expect.stringContaining("reviewOf") } });
    expect(await s.ask("person", "POST", "/stages/spec/reject", { note: "Shorter." })).toMatchObject({ status: 400, body: { error: "VALIDATION" } });
    expect(await s.ask("person", "POST", "/stages/spec/reject", { note: " \n ", reviewOf })).toMatchObject({ status: 400 });
    expect(s.reviews()).toEqual([]);
    await s.ask("person", "POST", "/stages/spec/reject", { note: "  Shorter. ", reviewOf });
    expect(s.reviews()).toMatchObject([{ data: { note: "Shorter." } }]);
  });

  it("can be made while a picture its episode pins cannot be read: that pin is said, and the rest is read", async () => {
    const s = await studio();
    const source = join(s.root, "sample/sources/far");
    mkdirSync(join(source, "assets/images"), { recursive: true });
    const picture = join(source, "assets/images/big.png");
    writeFileSync(picture, "");
    truncateSync(picture, 2 ** 31 + 4096);
    mkdirSync(join(s.episode, "source/pins"), { recursive: true });
    writeFileSync(join(s.episode, "source/pins/far.json"), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "SourcePin", id: "far", source: { kind: "channel-source", name: "far" }, usedBy: ["pictures"], pinnedAt: "2026-12-10T10:00:00.000Z",
      files: { "assets/images/big.png": { hash: `sha256:${"a".repeat(64)}`, size: 2 ** 31 + 4096, mtimeMs: statSync(picture).mtimeMs } },
    }));
    const { spec, pictures } = await s.stages();
    expect(spec!.state).toBe("completed");
    expect(pictures).toMatchObject({ state: "failed", stateReason: expect.stringMatching(/pin "far".*big\.png cannot be read/) });
    expect(pictures!.stateReason).not.toContain(s.root);
    expect((await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: spec!.review!.reviewOf })).body.outcome.status).toBe("approved");
  });
});

describe("a spec sent back holds the building of its episode (ADR-0107)", () => {
  const refused = { code: "spec-sent-back", unit: "sample/poetry/morning", stage: "spec", note: "Shorter.", stages: ["timeline", "check", "sheet", "render"] };
  it("is said by the status with what a person reads and does, and not ended by a rewrite or a request; an approval ends it", async () => {
    const s = await studio();
    await s.ask("person", "POST", "/stages/spec/reject", { note: "Shorter.", reviewOf: await s.shown() });
    const { spec, pictures } = await s.stages();
    expect(spec).toMatchObject({ state: "awaiting_review", hold: refused });
    expect(await held(s, "sent back")).toEqual(spec!.hold);
    // What its files show of the later stages is not hidden.
    expect(pictures).toMatchObject({ state: "completed", dependenciesMet: false });
    expect(spec!.hold!.message).toMatch(/held until a person approves it\. Rewriting .* does not free them, nor does Sergio asking/);
    expect(spec!.hold!.message).toContain(` on ${new Date().toISOString().slice(0, 10)} ("Shorter.")`);
    // How, from where the person is: a command, and the route an application signs.
    expect(spec!.hold!.message).toContain("`vpr approve sample/poetry/morning spec`");
    expect(spec!.hold!.message).toContain(`\`POST ${BASE}/stages/spec/approve\``);
    // Rewritten, then asked about by the agent: held still, and the status shows both as it did, with what to decide on now.
    editSpec(s.episode, (doc) => { doc.revision = 7; });
    const rewritten = (await s.stages()).spec!;
    expect(rewritten).toMatchObject({ stateReason: expect.stringContaining("changed since it was sent back"), review: { state: "changed", decision: "rejected", note: "Shorter." }, hold: refused });
    expect(rewritten.review!.reviewOf).not.toBe(spec!.review!.reviewOf);
    expect(rewritten.review!.files).not.toEqual(spec!.review!.files);
    expect((await s.ask("agent", "POST", "/stages/spec/approve", { note: "Mended: please read it." })).body.outcome.status).toBe("requested");
    const asked = (await s.stages()).spec!;
    expect(asked).toMatchObject({ review: { state: "requested", origin: "agent", note: "Mended: please read it.", reviewOf: rewritten.review!.reviewOf, files: rewritten.review!.files }, hold: refused });
    expect(await held(s, "rewritten, and asked about")).toMatchObject(refused);
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    expect((await s.stages()).spec).not.toHaveProperty("hold");
    expect(refusal(s)).toBeNull();
  });

  it("refuses the stages' claims, runs and executions by the same code, to the agent and to a person", async () => {
    const s = await studio();
    await s.ask("person", "POST", "/stages/spec/reject", { note: "Shorter.", reviewOf: await s.shown() });
    for (const who of ["person", "agent"] as const) {
      for (const stage of refused.stages) {
        for (const what of ["claim", "execute"]) {
          const { body } = await s.ask(who, "POST", `/stages/${stage}/${what}`, {});
          expect(body.outcome, `${who} ${stage} ${what}`).toMatchObject({ status: "blocked", reasonCode: "spec-sent-back" });
          expect(validateProductionAnswer("OutcomeAnswer", body)).toEqual([]);
        }
      }
    }
    expect((await s.ask("agent", "POST", "/stages/pictures/claim", {})).body.outcome.reasonCode).not.toBe("spec-sent-back");
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    expect((await s.ask("person", "POST", "/stages/timeline/claim", {})).body.outcome.reasonCode).toBe("dependencies");
  });
});

describe("only a person's approval ends a person's rejection (ADR-0107)", () => {
  const SERIES = `/api/channels/${REF.channel}/series/${REF.series}`;
  /** Any request, by its whole address, with whose credential. */
  const send = async (s: Studio, who: "person" | "agent", method: "GET" | "POST" | "PUT", url: string, payload?: object) => {
    const answer = await s.gateway.app.inject({ method, url, headers: { authorization: `Bearer ${who === "person" ? s.operator : s.gateway.token}` }, ...(payload ? { payload } : {}) });
    return { status: answer.statusCode, body: answer.json() };
  };
  const at = (episode: string) => `${SERIES}/episodes/${episode}`;
  /** What a decision on the spec as it is now is about, as the status says it; computed, since each status compiles the episode. */
  const aboutNow = (s: Studio) => reviewOfTake(0, [{ path: "episode-spec.json", sha256: createHash("sha256").update(readFileSync(join(s.episode, "episode-spec.json"))).digest("hex") }]);
  const sentBack = async () => {
    const s = await studio();
    expect((await s.ask("person", "POST", "/stages/spec/reject", { note: "Shorter.", reviewOf: aboutNow(s) })).body.outcome.status).toBe("rejected");
    await held(s, "sent back");
    return s;
  };
  const approve = async (s: Studio, reviewOf: string | undefined, episode = REF.episode) => {
    const { status, body } = await send(s, "person", "POST", `${at(episode)}/stages/spec/approve`, { reviewOf });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.outcome, JSON.stringify(body)).toMatchObject({ status: "approved" });
    expect(refusal(s, episode)).toBeNull();
  };
  const reviewed = (id: string, review: string) => [
    "pipeline:", `  id: ${id}`, '  version: "1.0.0"', "  extends:", "    pipeline: series-production", '    version: "1.2.0"', "  stages:",
    "    - id: spec", '      name: "Spec"', "      type: editorial", "      outputs:", "        - contract: episode-spec.json", '          version: "1.0.0"',
    "      gates:", "        autopilot: true", `        review: ${review}`, "        retry_on_failure: 1", "",
  ].join("\n");

  it.each([
    ["asks no review of the spec", "pipeline: own\n", reviewed("own", "none")],
    ["has no such stage", "pipeline: narrated-illustrated-video\n", null],
    ["is not there", "pipeline: no-such-pipeline\n", null],
    ["does not parse", "pipeline: [\n", null],
  ])("holds where a person wrote that the unit's pipeline %s, which the agent may not; and a person can approve there", async (_what, declared, manifest) => {
    const s = await sentBack();
    if (manifest) expect((await send(s, "agent", "PUT", `${SERIES}/files`, { path: "pipelines/own.yaml", content: manifest })).status).toBe(200);
    expect((await s.ask("agent", "PUT", "/files", { path: "pipeline.yaml", content: declared })).status).toBe(403);
    expect((await s.ask("person", "PUT", "/files", { path: "pipeline.yaml", content: declared })).status).toBe(200);
    const { reviewOf } = await held(s, "the pipeline changed");
    const status = (await s.ask("person", "GET", "/status")).body;
    if (status.ok) {
      expect(validateProductionAnswer("StatusAnswer", status)).toEqual([]);
      expect(status.data.hold).toMatchObject({ code: "spec-sent-back", note: "Shorter.", reviewOf });
    } else expect(_what).toBe("is not there");
    expect((await s.ask("agent", "POST", "/stages/spec/approve", { reviewOf })).body.outcome?.status).not.toBe("approved");
    await held(s, "the agent approved");
    // A person can always free it, from where the pipeline is now.
    await approve(s, reviewOf);
  });

  it("refuses a stage of another name that builds, by the code a held stage's claim has", async () => {
    const s = await sentBack();
    // It compiles the timeline, and depends on no stage called `timeline`.
    const made = ["episode-spec.json", "images/", "takes.json"].flatMap((each) => [`        - contract: ${each}`, '          version: "1.0.0"']);
    const own = ["pipeline:", "  id: own", '  version: "1.0.0"', "  stages:",
      "    - id: material", '      name: "Material"', "      type: editorial", "      outputs:", ...made,
      "      gates:", "        autopilot: true", "        review: none", "        retry_on_failure: 1",
      "    - id: compile", '      name: "Compile"', "      type: editorial", "      depends_on: [material]", "      inputs:", ...made,
      "      outputs:", "        - contract: edit-timeline.json", '          version: "1.0.0"', "      gates:", "        autopilot: true", "        review: none", "        retry_on_failure: 1", ""].join("\n");
    mkdirSync(join(s.root, REF.channel, "series", REF.series, "pipelines"), { recursive: true });
    writeFileSync(join(s.root, REF.channel, "series", REF.series, "pipelines", "own.yaml"), own);
    writeFileSync(join(s.episode, "pipeline.yaml"), "pipeline: own\n");
    const lease = { stageId: "material", leaseId: "seeded", attemptNumber: 1 };
    const common = { episode: REF, actor: "runtime" as const };
    await appendJournalEvent(s.episode, { type: "stage-leased", ...common, data: { ...lease, ttlMs: 600_000, expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed" } });
    await appendJournalEvent(s.episode, { type: "stage-started", ...common, data: lease });
    await appendJournalEvent(s.episode, { type: "stage-completed", ...common, data: { ...lease, outputs: ["episode-spec.json"] } });
    for (const who of ["agent", "person"] as const) {
      const { body } = await s.ask(who, "POST", "/stages/compile/execute", {});
      expect(body.outcome, JSON.stringify(body)).toMatchObject({ status: "failed", reasonCode: "spec-sent-back", reason: expect.stringContaining("Shorter.") });
      expect(validateProductionAnswer("OutcomeAnswer", body)).toEqual([]);
    }
  });

  // `human-or-skill` too, in the runtime's spec-hold.test.
  it.each(["skill"])("holds where the spec's review is `%s`, which the agent may give: it is then asked of a person", async (review) => {
    const s = await sentBack();
    await send(s, "agent", "PUT", `${SERIES}/files`, { path: "pipelines/own.yaml", content: reviewed("own", review) });
    expect((await s.ask("person", "PUT", "/files", { path: "pipeline.yaml", content: "pipeline: own\n" })).status).toBe(200);
    expect((await s.ask("agent", "POST", "/stages/spec/approve", { note: "It is fine." })).body.outcome.status).toBe("requested");
    const { reviewOf } = await held(s, "the agent approved");
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", review: { state: "requested", origin: "agent" }, hold: { code: "spec-sent-back" } });
    await approve(s, reviewOf);
  });

  it("the agent's own rejection is not a person's: it holds nothing beyond what the gate made of it", async () => {
    const s = await studio();
    await send(s, "agent", "PUT", `${SERIES}/files`, { path: "pipelines/own.yaml", content: reviewed("own", "skill") });
    expect((await s.ask("agent", "PUT", "/files", { path: "pipeline.yaml", content: "pipeline: own\n" })).status).toBe(200);
    expect((await s.ask("agent", "POST", "/stages/spec/reject", { note: "Mine." })).body.outcome.status).toBe("rejected");
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", review: { state: "rejected", origin: "agent" } });
    expect((await s.stages()).spec).not.toHaveProperty("hold");
    expect(refusal(s)).toBeNull();
  });

  describe("on a clock that moves back", () => {
    const DAY = 86_400_000;
    const decide = async (s: Studio, decision: "approve" | "reject", days: number) => {
      vi.setSystemTime(Date.now() + days * DAY);
      const { status, body } = await s.ask("person", "POST", `/stages/spec/${decision}`, { reviewOf: aboutNow(s), ...(decision === "reject" ? { note: "Shorter." } : {}) });
      expect([status, body.outcome?.status], JSON.stringify(body)).toEqual([200, decision === "reject" ? "rejected" : "approved"]);
      const { spec } = await s.stages();
      if (decision === "reject") {
        expect(spec).toMatchObject({ state: "awaiting_review", review: { state: "rejected" }, hold: { code: "spec-sent-back" } });
        await held(s, `sent back, the clock moved by ${days} days`);
      } else {
        expect(spec).toMatchObject({ state: "completed", review: { state: "approved" } });
        expect(spec).not.toHaveProperty("hold");
        expect(refusal(s)).toBeNull();
      }
    };
    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ["a rejection after an approval dated a day ahead", [["reject", 1], ["approve", 0], ["reject", -1]]],
      ["an approval after a rejection dated a day ahead", [["reject", 1], ["approve", -1]]],
      ["each of a chain, the clock moved back between them", [["reject", 4], ["approve", -1], ["reject", -1], ["approve", -1], ["reject", -1]]],
    ] as [string, ["approve" | "reject", number][]][])("each decision says what holds from then on: %s", async (_what, chain) => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      const s = await studio();
      for (const [decision, days] of chain) await decide(s, decision, days);
      const at = s.reviews().map(({ data }) => Date.parse(data.at as string));
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(new Set(at).size).toBe(at.length);
    });
  });

  // Each date there may be, with and without a `spec` stage, and decided on again after: the runtime's spec-hold.test.
  it.each([
    ["at the last instant that can be read", (data: Record<string, unknown>) => ({ ...data, at: "8999-12-31T23:59:59.999Z" })],
    ["on no files", ({ binding: _binding, ...data }: Record<string, unknown>) => data],
  ])("a rejection made %s is a person's to end by the route, also where the pipeline has no such stage", async (_what, change) => {
    const s = await sentBack();
    const file = join(s.episode, JOURNAL_RELATIVE_PATH);
    const [line] = parseJournal(readFileSync(file, "utf-8")) as { data: Record<string, unknown> }[];
    writeFileSync(file, `${JSON.stringify({ ...line, data: signReceipt(change(line!.data) as never, s.operator) })}\n`);
    writeFileSync(join(s.episode, "pipeline.yaml"), "pipeline: narrated-illustrated-video\n");
    await approve(s, (await held(s, "as it is")).reviewOf);
  });

  it("says, once renamed, that its approval was under another name; and, where one does not verify, that the key may have been replaced", async () => {
    const s = await sentBack();
    await approve(s, (await held(s, "sent back")).reviewOf);
    const file = join(s.episode, JOURNAL_RELATIVE_PATH);
    const text = readFileSync(file, "utf-8");
    // Signed with the key there was before this one: the status, which holds the key, tells it.
    const lines = (parseJournal(text) as { type: string; data: Record<string, unknown> }[]).map((one) => (one.type === "approval-granted" ? { ...one, data: signReceipt(one.data as never, "the key before") } : one));
    writeFileSync(file, `${lines.map((one) => JSON.stringify(one)).join("\n")}\n`);
    const { hold, review } = (await s.stages()).spec!;
    expect(hold!.message).toMatch(/signature does not verify.*key may have been replaced since.*approve it again/);
    expect(hold!.lapsed).toEqual({ why: "unverified" });
    // Why the review does not hold is a code too, and the engine's words of it stand alone.
    expect(review).toMatchObject({ state: "invalid", reasonCode: "bad-signature", detail: "the human decision's signature does not verify", reason: expect.stringContaining("the human decision's signature does not verify") });
    writeFileSync(file, text);
    expect((await s.stages()).spec).not.toHaveProperty("hold");
    await send(s, "person", "POST", `${SERIES}/move`, { from: "episodes/morning", to: "episodes/evening" });
    const renamed = await held(s, "renamed", "evening");
    expect(renamed.message).toMatch(/approved since as sample\/poetry\/morning.*another name.*approve it again.*`episodeRef` in episode-spec\.json has to name sample\/poetry\/evening first/);
    expect(renamed.lapsed).toEqual({ why: "renamed", as: "sample/poetry/morning" });
    const status = (await send(s, "person", "GET", `${at("evening")}/status`)).body.data as { stages: { stageId: string; review?: unknown }[] };
    expect(status.stages.find(({ stageId }) => stageId === "spec")!.review).toMatchObject({ state: "invalid", reasonCode: "other-episode", detail: expect.stringContaining("sample/poetry/morning") });
    // As the sentence says: refused while the spec names the old episode, and taken once it names this one.
    const answer = await send(s, "person", "POST", `${at("evening")}/stages/spec/approve`, { reviewOf: renamed.reviewOf });
    expect(answer.body.outcome).toMatchObject({ status: "blocked", reasonCode: "unfinished" });
    const spec = join(s.root, REF.channel, "series", REF.series, "episodes/evening/episode-spec.json");
    writeFileSync(spec, JSON.stringify({ ...JSON.parse(readFileSync(spec, "utf-8")), episodeRef: { ...REF, episode: "evening" } }));
    await approve(s, (await held(s, "renamed", "evening")).reviewOf, "evening");
  });

  it.each(["agent", "person"] as const)("holds under the name a person gives the episode, and under its own again, the %s having its spec say so; a person approves it under the new one", async (who) => {
    const s = await sentBack();
    const move = async (from: string, to: string) => {
      // The agent does not move it (ADR-0141).
      if (who === "agent") expect((await send(s, who, "POST", `${SERIES}/move`, { from: `episodes/${from}`, to: `episodes/${to}` })).status).toBe(403);
      const moved = await send(s, "person", "POST", `${SERIES}/move`, { from: `episodes/${from}`, to: `episodes/${to}` });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      const file = join(s.root, REF.channel, "series", REF.series, "episodes", to, "episode-spec.json");
      const content = JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), episodeRef: { ...REF, episode: to } });
      expect((await send(s, who, "PUT", `${at(to)}/files`, { path: "episode-spec.json", content })).status).toBe(200);
    };
    await move("morning", "evening");
    await held(s, "moved", "evening");
    expect((await send(s, "person", "GET", `${at("evening")}/status`)).body.data.hold).toMatchObject({ code: "spec-sent-back", unit: "sample/poetry/evening" });
    await move("evening", "morning");
    await held(s, "moved back");
    await move("morning", "evening");
    await approve(s, (await held(s, "moved again", "evening")).reviewOf, "evening");
  });
});

describe("the agent, by the same route", () => {
  it("claims the stage and completes it: the spec waits for the person that completion asked for, whose approval gets it on", async () => {
    const s = await studio();
    // Attended: the person takes it for the agent, whose claim is then answered with that lease.
    expect((await s.ask("person", "POST", "/stages/spec/claim", { forAgent: true })).body.outcome.status).toBe("claimed");
    const { leaseId } = (await s.ask("agent", "POST", "/stages/spec/claim", {})).body.outcome;
    expect((await s.ask("agent", "POST", "/stages/spec/complete", { leaseId, outputs: ["episode-spec.json"] })).body.outcome.status).toBe("awaiting_review");
    expect(s.reviews()).toMatchObject([{ type: "approval-requested", data: { origin: "policy" } }]);
    const { spec, pictures } = await s.stages();
    expect(spec).toMatchObject({ state: "awaiting_review", stateReasonCode: "review", review: { state: "requested", origin: "policy", reviewOf: expect.stringMatching(/^1:/) } });
    expect(pictures!.dependenciesMet).toBe(false);
    // The takes' listing names the same thing to decide on.
    const takes = (await s.ask("person", "GET", "/takes")).body.stages.find((stage: { stageId: string }) => stage.stageId === "spec");
    expect(takes.reviewOf).toBe(spec!.review!.reviewOf);
    expect((await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: spec!.review!.reviewOf })).body.outcome).toMatchObject({ status: "approved" });
    const after = await s.stages();
    expect(after.spec).toMatchObject({ state: "completed", review: { state: "approved", origin: "human" } });
    expect(after.pictures!.dependenciesMet).toBe(true);
  });

  it("completed it when attempts were not numbered: the status and the takes give one reviewOf, and the route takes it", async () => {
    // None of the stage's lines names its attempt, or its completion alone does not.
    for (const unnumbered of [/./, /^stage-completed$/]) {
      const s = await studio();
      await s.ask("person", "POST", "/stages/spec/claim", { forAgent: true });
      const { leaseId } = (await s.ask("agent", "POST", "/stages/spec/claim", {})).body.outcome;
      await s.ask("agent", "POST", "/stages/spec/complete", { leaseId, outputs: ["episode-spec.json"] });
      const journal = join(s.episode, JOURNAL_RELATIVE_PATH);
      const lines = parseJournal(readFileSync(journal, "utf-8")) as { type: string; data: { stageId?: string; attemptNumber?: number } }[];
      for (const { type, data } of lines) if (data.stageId === "spec" && unnumbered.test(type)) delete data.attemptNumber;
      writeFileSync(journal, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      const reviewOf = await s.shown();
      const takes = (await s.ask("person", "GET", "/takes")).body.stages.find((stage: { stageId: string }) => stage.stageId === "spec");
      expect(takes.reviewOf).toBe(reviewOf);
      expect((await s.ask("person", "POST", "/stages/spec/approve", { reviewOf })).body.outcome).toMatchObject({ status: "approved" });
    }
  });

  it("asks, and does not approve; and its asking does not undo a person's approval", async () => {
    const s = await studio();
    expect((await s.ask("agent", "POST", "/stages/spec/approve", { request: true })).body.outcome.status).toBe("requested");
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", review: { state: "requested", origin: "agent" } });
    expect((await s.ask("agent", "POST", "/stages/spec/reject", { note: "Mine." })).body.outcome).toMatchObject({ status: "blocked", reasonCode: "operator" });
    await s.ask("person", "POST", "/stages/spec/approve", { reviewOf: await s.shown() });
    expect((await s.ask("agent", "POST", "/stages/spec/approve", {})).body.outcome.status).toBe("approved");
    expect(s.reviews().map(({ type }) => type)).toEqual(["approval-requested", "approval-granted"]);
    expect((await s.stages()).spec!.review!.state).toBe("approved");
  });
});

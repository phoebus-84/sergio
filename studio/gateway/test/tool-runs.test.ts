// The operator runs one of the agent's tools (ADR-0085): a whole gateway over
// a scratch library, with fake tools behind the real host and the real list.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { TOOL_RUN_ROUTES, validateToolRuns, type ToolRunDefinition } from "@studio/contracts/src/tool-runs.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { unitsOf } from "../src/tools/at-once.js";

const FAKE = new URL("./support/fake-tools.ts", import.meta.url).href;
const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const SHOT = "/api/channels/tide/series/010-shore/episodes/010-sky";
const SCENE = "/api/channels/tide/series/010-shore/episodes/_";
const FILM = "/api/channels/tide/series/_/episodes/_";

let dir: string;
let library: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let agent: Record<string, string>;
let events: GatewayEvent[];

async function open(toolsExtension: string): Promise<GatewayInstance> {
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  const made = await createGateway(config, resolveToken(config.token), undefined, { toolsExtension });
  agent = { authorization: `Bearer ${made.token}` };
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  return made;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-tool-runs-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  gateway = await open(FAKE);
  events = [];
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => {}, isAlive: () => true });
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => { events.length = 0; });

/** Ask, and hold a success to the definition its route names, a refusal to ToolRunRefusal. */
async function ask(method: "GET" | "POST" | "DELETE", url: string, payload?: unknown, headers = operator) {
  const res = await gateway.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const route = `${method} ${url}`
    .replace(/\/channels\/[^/]+\/series\/[^/]+\/episodes\/[^/]+/, "/channels/:channel/series/:series/episodes/:episode")
    .replace(/\/tool-runs\/[^/]+$/, "/tool-runs/:run") as keyof typeof TOOL_RUN_ROUTES;
  const definition: ToolRunDefinition = res.statusCode < 400 ? TOOL_RUN_ROUTES[route] : "ToolRunRefusal";
  expect(validateToolRuns(definition, res.json()), `${route}: ${res.body}`).toEqual([]);
  expect(res.body).not.toContain(library);
  return { status: res.statusCode, body: res.json() };
}

const run = (unit: string, tool: string, params?: Record<string, unknown>, headers = operator) =>
  ask("POST", `${unit}/tool-runs`, { tool, ...(params ? { params } : {}) }, headers);

const mine = (id: string) => events.filter((event) => event.type.startsWith("tool-run.") && event.data.run === id);

/** The run once its end was said. */
async function ended(unit: string, id: string): Promise<ToolRun> {
  await vi.waitFor(() => expect(mine(id).some((event) => /completed|failed/.test(event.type))).toBe(true), { timeout: 5_000, interval: 5 });
  return (await ask("GET", `${unit}/tool-runs/${id}`)).body as ToolRun;
}

function journal(...unit: string[]): JournalEvent[] {
  const file = join(library, ...unit, JOURNAL_RELATIVE_PATH);
  return existsSync(file) ? parseJournal(readFileSync(file, "utf-8")) as JournalEvent[] : [];
}
const EP = ["kitchen", "series", "basics", "episodes", "ep-one"];
const lineOf = (id: string, ...unit: string[]) => journal(...unit).filter((line) => line.type === "tool-run" && line.data.correlationId === id);

describe("what a run's line says beside how it ended", () => {
  it("gives its answer to who ran it, and the history says that it did not go on, and why", async () => {
    const { body } = await run(EPISODE, "pva_edit_audio", { asks: true });
    expect(await ended(EPISODE, body.id)).toMatchObject({ state: "completed", error: null, waitsFor: "cost-approval", result: { details: { approval: "needed" } } });
    expect(lineOf(body.id, ...EP)[0]!.data).toMatchObject({ outcome: "failed", waitsFor: "cost-approval", error: "Nothing was reserved or started: tell the operator" });
    const other = await run(EPISODE, "pva_edit_audio", { answers: true });
    expect(await ended(EPISODE, other.body.id)).not.toHaveProperty("waitsFor");
    expect(lineOf(other.body.id, ...EP)[0]!.data).not.toHaveProperty("waitsFor");
  });

  it("keeps each text of its parameters that is too long for its line in a file the line points at, whatever the tool, and bulk that is no text too", async () => {
    const long = "cut here. ".repeat(3_000);
    const { body } = await run(EPISODE, "pva_edit_audio", { under: long, answers: true });
    await ended(EPISODE, body.id);
    const { params, left } = lineOf(body.id, ...EP)[0]!.data as { params: object; left: { at: string; path: string }[] };
    expect([params, left]).toMatchObject([{ answers: true }, [{ at: "$.under", bytes: long.length, path: `prompts/runs/${body.id}.under.txt` }]]);
    expect(readFileSync(join(library, ...EP, left[0]!.path), "utf-8")).toBe(long);
  });

  it("keeps none where a link leads out of the unit, and the run goes on (ADR-0104)", async () => {
    const out = await mkdtemp(join(tmpdir(), "gw-texts-out-"));
    const prompts = join(library, ...EP, "prompts");
    await rm(prompts, { recursive: true, force: true });
    symlinkSync(out, prompts);
    try {
      const { body } = await run(EPISODE, "pva_edit_audio", { under: "cut here. ".repeat(3_000), asks: true });
      expect(await ended(EPISODE, body.id)).toMatchObject({ state: "completed" });
      const [left] = (lineOf(body.id, ...EP)[0]!.data as { left: object[] }).left;
      expect(left).toMatchObject({ at: "$.under" });
      expect(left).not.toHaveProperty("path");
      expect(readdirSync(out)).toEqual([]);
    } finally {
      rmSync(prompts);
      await rm(out, { recursive: true });
    }
  });
});

describe("the list", () => {
  it("offers a tool of a film or an episode at both, by the names it takes", () => {
    const names = (...of: string[]) => ({ properties: Object.fromEntries(of.map((name) => [name, {}])) });
    const both = names("film", "channel", "series", "episode");
    expect(unitsOf({ episodeOnly: false, filmOrEpisode: true, parameters: both })).toEqual(["episode", "film"]);
    expect(unitsOf({ episodeOnly: false, filmOrEpisode: false, parameters: both })).toEqual(["film"]);
    expect(unitsOf({ episodeOnly: false, filmOrEpisode: true, parameters: names("film") })).toEqual(["film"]);
  });

  it("lists what is on the allowlist and registered, with its schema as it is, to either credential", async () => {
    for (const headers of [operator, agent]) {
      const { status, body } = await ask("GET", "/api/tools", undefined, headers);
      expect(status).toBe(200);
      // In the list's order; pva_claim_stage is registered and not listed, the rest of the allowlist is not registered here.
      expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual([
        "pva_generate_image", "pva_generate_images", "pva_render_cut", "pva_synthesize_nonverbal_audio", "pva_location_mesh", "pva_edit_audio", "pva_voices",
      ]);
      expect(body.tools[2]).toEqual({
        name: "pva_render_cut", label: "Fake render", description: "Waits.", kind: "video", readOnly: false, units: ["film"], several: null,
        parameters: { type: "object", required: ["film"], properties: { film: { type: "string" }, scene: { type: "string" }, shot: { type: "string" }, deaf: { type: "boolean" }, breaks: { type: "boolean" }, says: { type: "boolean" } } },
      });
      expect(body.tools.at(-1)).toMatchObject({ kind: "read", readOnly: true });
    }
  });
});

describe("a run", () => {
  it("answers 202 at once, calls the tool with the unit of the address, and says its events in order", async () => {
    const started = await run(EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "surf" });
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ unit: "kitchen/basics/ep-one", tool: "pva_synthesize_nonverbal_audio", kind: "sound", origin: "human", params: { soundId: "surf" } });
    const id = started.body.id as string;
    const done = await ended(EPISODE, id);
    expect(done).toMatchObject({ state: "completed", error: null, cancelRequestedAt: null, updatesDropped: 0, params: { soundId: "surf" } });
    expect(done.updates.map(({ text, details }) => [text, details])).toEqual([["one", { done: 1 }], ["two", undefined]]);
    // The library's place on the machine is in what the tool said, and not in the answer.
    expect(done.result!.content).toEqual([{ type: "text", text: "wrote kitchen/surf.wav" }]);
    expect(done.result!.details).toEqual({
      id, params: { soundId: "surf", channel: "kitchen", series: "basics", episode: "ep-one" },
      context: { origin: "human", actor: "human", correlationId: id },
    });
    const said = mine(id);
    expect(said.map((event) => event.type)).toEqual(["tool-run.started", "tool-run.progress", "tool-run.completed"]);
    expect(said.every((event) => event.channel === "pipeline" && event.episodeSlug === "kitchen/basics/ep-one")).toBe(true);
    expect(said[1]!.data).toMatchObject({ text: "one", details: { done: 1 } });
    const { body } = await ask("GET", `${EPISODE}/tool-runs`, undefined, agent);
    expect(body.runs[0].id).toBe(id);
    expect((await ask("GET", `${SHOT}/tool-runs/${id}`)).body.error).toBe("RUN_NOT_FOUND");
  });

  it("says why a tool failed, thrown or answered", async () => {
    const thrown = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio")).body.id);
    expect(thrown).toMatchObject({ state: "failed", error: "no recipe in kitchen" });
    expect(mine(thrown.id).at(-1)).toMatchObject({ type: "tool-run.failed", data: { state: "failed", error: "no recipe in kitchen" } });
    const answered = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio", { answers: true })).body.id);
    expect(answered).toMatchObject({ state: "failed", error: "refused", result: { details: { code: "no" } } });
  });

  it("answers a read-only tool once it has ended", async () => {
    const { status, body } = await run(EPISODE, "pva_voices", { channel: "kitchen" });
    expect(status).toBe(200);
    // It takes no unit: the name sent, which is the address's, does not reach it.
    expect(body).toMatchObject({ state: "completed", readOnly: true, params: { channel: "kitchen" }, result: { details: { params: {} } } });
  });

  it("fills a film's levels, and leaves out the ones the unit has none of", async () => {
    for (const [unit, expected] of [[SHOT, { scene: "010-shore", shot: "010-sky" }], [SCENE, { scene: "010-shore" }], [FILM, {}]] as const) {
      const { body } = await run(unit, "pva_render_cut", { deaf: true });
      expect((await ask("DELETE", `${unit}/tool-runs/${body.id}`)).status).toBe(202);
      expect((await ended(unit, body.id)).result!.details).toEqual({ params: { film: "tide", deaf: true, ...expected } });
    }
  });
});

describe("what is refused, and starts nothing", () => {
  const nothingStarted = () => expect(events.filter((event) => event.type.startsWith("tool-run."))).toEqual([]);

  it("the agent's credential, for a run and for a stop", async () => {
    expect(await run(EPISODE, "pva_voices", undefined, agent)).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });
    expect(await ask("DELETE", `${EPISODE}/tool-runs/run_x`, undefined, agent)).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });
    nothingStarted();
  });

  it("a tool that is registered and not on the list, one that is on the list and not registered, one there is not", async () => {
    for (const tool of ["pva_claim_stage", "pva_blender_create_scene", "pva_render_terminal", "pva_music_render", "pva_nothing"]) {
      expect(await run(EPISODE, tool)).toMatchObject({ status: 404, body: { error: "TOOL_NOT_RUNNABLE" } });
    }
    nothingStarted();
  });

  it("a unit that is not there, and a body that is not a run's", async () => {
    expect(await run("/api/channels/kitchen/series/basics/episodes/nowhere", "pva_voices")).toMatchObject({ status: 404, body: { error: "UNIT_NOT_FOUND" } });
    expect(await ask("POST", `${EPISODE}/tool-runs`, { params: {} })).toMatchObject({ status: 400, body: { error: "BAD_REQUEST", details: { problems: [{ path: "$.tool" }] } } });
    nothingStarted();
  });

  it("parameters that name another unit, a source, or a tool that does not work there", async () => {
    const cases: [string, string, Record<string, unknown>, string][] = [
      [EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "a", episode: "ep-two" }, "$.episode"],
      [EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "a", source: "poem" }, "$.source"],
      [EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "a", film: "tide" }, "$.film"],
      [SHOT, "pva_render_cut", { shot: "020-other" }, "$.shot"],
      [SCENE, "pva_render_cut", { shot: "010-sky" }, "$.shot"],
      [EPISODE, "pva_render_cut", {}, "$.film"],
      [SCENE, "pva_location_mesh", { location: "pier" }, "$.scene"],
    ];
    for (const [unit, tool, params, path] of cases) {
      const { status, body } = await run(unit, tool, params);
      expect([status, body.error, body.details?.problems?.[0]?.path], JSON.stringify(params)).toEqual([400, "UNIT_MISMATCH", path]);
    }
    nothingStarted();
  });

  it("another unit named inside a list, which the tool would have worked in", async () => {
    const { status, body } = await run(EPISODE, "pva_generate_images", { images: [{ sceneId: "s1", episode: "ep-other" }] });
    expect([status, body.error, body.details.problems[0].path]).toEqual([400, "UNIT_MISMATCH", "$.images[0].episode"]);
    expect(existsSync(join(library, "kitchen", "series", "basics", "episodes", "ep-other"))).toBe(false);
    nothingStarted();
  });

  it("parameters the tool's schema does not take, and one it does not have", async () => {
    const { status, body } = await run(EPISODE, "pva_synthesize_nonverbal_audio", { durationSeconds: 0, soundID: "surf" });
    expect([status, body.error]).toEqual([400, "BAD_PARAMS"]);
    expect(body.details.problems.map((p: { path: string }) => p.path).sort()).toEqual(["$.durationSeconds", "$.soundID", "$.soundId"]);
    nothingStarted();
  });
});

describe("one at a time, and stopping", () => {
  it("refuses a second run of the tool on the unit with the first's id, and not on another unit; a cancelled run says so", async () => {
    const [a, b] = await Promise.all([run(SHOT, "pva_render_cut"), run(SHOT, "pva_render_cut")]);
    const [first, second] = a.status === 202 ? [a, b] : [b, a];
    expect(second).toMatchObject({ status: 409, body: { error: "TOOL_RUNNING", retryable: true, details: { run: first.body.id } } });
    const elsewhere = await run(SCENE, "pva_render_cut");
    expect(elsewhere.status).toBe(202);

    for (const [unit, id] of [[SHOT, first.body.id], [SCENE, elsewhere.body.id]] as const) {
      expect(await ask("DELETE", `${unit}/tool-runs/${id}`)).toMatchObject({ status: 202, body: { id, cancelRequestedAt: expect.any(String) } });
      expect(await ended(unit, id)).toMatchObject({ state: "cancelled", error: expect.stringMatching(/abort/) });
      expect(mine(id).at(-1)).toMatchObject({ type: "tool-run.failed", data: { state: "cancelled" } });
      expect(await ask("DELETE", `${unit}/tool-runs/${id}`)).toMatchObject({ status: 409, body: { error: "RUN_ENDED" } });
    }
    const again = await run(SHOT, "pva_render_cut", { deaf: true });
    expect(again.status).toBe(202);
    // Asked to stop, it gave its result all the same: completed, not cancelled.
    await ask("DELETE", `${SHOT}/tool-runs/${again.body.id}`);
    expect(await ended(SHOT, again.body.id)).toMatchObject({ state: "completed", error: null, cancelRequestedAt: expect.any(String) });
  });
});

describe("a stop that was asked, and what became of the run", () => {
  it("is `failed`, saying a stop was asked, when the tool broke for another reason; `cancelled` when it answers that it stopped", async () => {
    for (const [params, state, error] of [[{ breaks: true }, "failed", "the disk is full"], [{ says: true }, "cancelled", "❌ cancelled: nothing was kept"]] as const) {
      const { body } = await run(SHOT, "pva_render_cut", params);
      await ask("DELETE", `${SHOT}/tool-runs/${body.id}`);
      const done = await ended(SHOT, body.id);
      expect(done).toMatchObject({ state, error, cancelRequestedAt: expect.any(String) });
      expect(mine(body.id).at(-1)!.data).toMatchObject({ state, cancelRequestedAt: done.cancelRequestedAt });
      expect(lineOf(body.id, "tide", "scenes", "010-shore", "shots", "010-sky")[0]!.data).toMatchObject({ outcome: state, cancelRequestedAt: done.cancelRequestedAt });
    }
    const unasked = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio")).body.id);
    expect(mine(unasked.id).at(-1)!.data.cancelRequestedAt).toBeNull();
    expect(lineOf(unasked.id, ...EP)[0]!.data).not.toHaveProperty("cancelRequestedAt");
  });
});

describe("what is kept", () => {
  it("answers two panels asking the same choices at once, and lets no number of them push out a run", async () => {
    const kept = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio")).body.id);
    const answers = await Promise.all(Array.from({ length: 230 }, () => run(EPISODE, "pva_voices")));
    expect(new Set(answers.map(({ status, body }) => `${status} ${body.state}`))).toEqual(new Set(["200 completed"]));
    expect((await ask("GET", `${EPISODE}/tool-runs/${kept.id}`)).status).toBe(200);
    const { body } = await ask("GET", `${EPISODE}/tool-runs`);
    expect(body.runs.filter((r: ToolRun) => r.readOnly).length).toBeLessThanOrEqual(20);
  }, 30_000);

  it("a run's words and record up to a size, and says what was cut", async () => {
    const done = await ended(EPISODE, (await run(EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "a", big: true })).body.id);
    expect(done.cut).toEqual(["updates", "content", "details"]);
    expect(JSON.stringify(done).length).toBeLessThan(2_600_000);
    expect(done.updatesDropped).toBeGreaterThan(0);
    expect(done.updates.length + done.updatesDropped).toBe(600);
    expect(done.result!.details).toBeNull();
    expect(done.result!.content.map((part) => part.type)).toEqual(["text"]);
    expect(JSON.stringify(mine(done.id)).length).toBeLessThan(100_000);
    const small = await ended(EPISODE, (await run(EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "a" })).body.id);
    expect(small.cut).toEqual([]);
  });

  it("one line in the unit's journal when a run ends, with what was sent", async () => {
    const params = { soundId: "tide", durationSeconds: 2 };
    const done = await ended(EPISODE, (await run(EPISODE, "pva_synthesize_nonverbal_audio", params)).body.id);
    expect(lineOf(done.id, ...EP)).toEqual([expect.objectContaining({
      // The event's own id, where the lines of the files it made carry it (ADR-0088).
      correlationId: done.id,
      actor: "human", episodeRef: { channel: "kitchen", series: "basics", episode: "ep-one" },
      data: { tool: "pva_synthesize_nonverbal_audio", origin: "human", outcome: "completed", correlationId: done.id, params, files: 0 },
    })]);
    const failed = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio")).body.id);
    expect(lineOf(failed.id, ...EP).map((line) => line.data)).toEqual([
      { tool: "pva_edit_audio", origin: "human", outcome: "failed", correlationId: failed.id, params: {}, error: "no recipe in kitchen", files: 0 },
    ]);
  });

  it("the line and the answer say where a run kept what it could not put in place", async () => {
    const at = join(library, ...EP);
    mkdirSync(join(dir, "out"), { recursive: true });
    symlinkSync(join(dir, "out"), join(at, "linked"));
    const failed = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio", { puts: 2, under: "linked" })).body.id);
    const { data } = lineOf(failed.id, ...EP)[0]! as { data: { recovered: string[] } };
    expect(data).toMatchObject({ outcome: "failed", files: 0, recovered: [1, 2].map((n) => `${EP.join("/")}/.cache/recovered/${failed.id}/${n}.txt`) });
    for (const path of data.recovered) {
      expect(failed.error).toContain(path);
      expect(existsSync(join(library, path))).toBe(true);
    }
    const listed = await gateway.app.inject({ method: "GET", url: `${EPISODE}/files?recursive=true`, headers: operator });
    expect(listed.body).not.toContain("recovered");
    expect((await gateway.app.inject({ method: "GET", url: `/library/${data.recovered[0]}`, headers: operator })).statusCode).toBe(404);
    expect(readdirSync(join(dir, "out"))).toEqual([]);
    rmSync(join(at, "linked"));
  });

  it("a run reads as running until its line is in the journal, whoever asks and whenever", async () => {
    const { body } = await run(EPISODE, "pva_synthesize_nonverbal_audio", { soundId: "held" });
    // Asked over and over from its start: the first answer that says it has ended finds its line.
    let state = "running";
    while (state === "running") {
      state = (await ask("GET", `${EPISODE}/tool-runs/${body.id}`)).body.state;
      if (state === "running") await new Promise((resolve) => setImmediate(resolve));
    }
    expect(lineOf(body.id, ...EP)).toHaveLength(1);
  });

  it("while its line is being written it is still running, takes nothing more, and no other run of its tool starts", async () => {
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    let reached!: () => void;
    const writing = new Promise<void>((resolve) => { reached = resolve; });
    // A line is put in one go once its folder is there: what is asked just before it is held.
    const { mkdir, open } = fsp;
    const isJournal = (at: unknown) => String(at).endsWith("events.jsonl");
    fsp.mkdir = (async (at: string, ...rest: unknown[]) => { if (String(at).endsWith("journal")) { reached(); await held; } return (mkdir as any)(at, ...rest); }) as typeof fsp.mkdir;
    fsp.open = (async (at: string, flags: string, ...rest: unknown[]) => { if (isJournal(at) && /[aw+]/.test(String(flags))) { reached(); await held; } return (open as any)(at, flags, ...rest); }) as typeof fsp.open;
    syncBuiltinESMExports();
    try {
      const { body } = await run(EPISODE, "pva_edit_audio");
      await writing;
      const during = (await ask("GET", `${EPISODE}/tool-runs/${body.id}`)).body;
      expect([during.state, during.endedAt, during.error, lineOf(body.id, ...EP)]).toEqual(["running", null, null, []]);
      expect((await run(EPISODE, "pva_edit_audio")).status).toBe(409);
      letGo();
      expect(await ended(EPISODE, body.id)).toMatchObject({ state: "failed", error: "no recipe in kitchen" });
      expect(lineOf(body.id, ...EP)).toHaveLength(1);
    } finally {
      letGo();
      Object.assign(fsp, { mkdir, open });
      syncBuiltinESMExports();
    }
  });

  it("what a run lost is on its line, with what there is to fetch it again", async () => {
    const done = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio", { loses: true })).body.id);
    expect(lineOf(done.id, ...EP)[0]!.data).toMatchObject({ outcome: "failed", lost: [{ file: "c1.mp4", requestId: "req-1", address: "https://cdn.example/c1.mp4" }, { file: "c2.mp4" }] });
    // An address that is signed is a secret for as long as it lasts, and the journal is kept.
    expect(JSON.stringify([lineOf(done.id, ...EP), done])).not.toContain("5ecre7");
    expect(done.error).toMatch(/c1\.mp4 is NOT kept/);
  });

  it("the line says how many files the run changed, and names those a run that failed leaves", async () => {
    const made = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio", { puts: 3 })).body.id);
    expect(lineOf(made.id, ...EP)[0]!.data).toMatchObject({ outcome: "completed", files: 3 });
    expect(lineOf(made.id, ...EP)[0]!.data).not.toHaveProperty("partial");
    const failed = await ended(EPISODE, (await run(EPISODE, "pva_edit_audio", { puts: 30, breaks: true })).body.id);
    const { data } = lineOf(failed.id, ...EP)[0]! as { data: { files: number; partial: string[]; error: string } };
    expect(data).toMatchObject({ outcome: "failed", files: 30 });
    expect(data.partial).toEqual(Array.from({ length: 20 }, (_, i) => `${failed.id}/${i}.txt`));
    const step = await gateway.app.inject({ method: "GET", url: `${EPISODE}/journal?correlationId=${failed.id}&limit=200`, headers: operator });
    expect(step.json().events).toHaveLength(31);
  });

  it("a film's history shows it, and offers nothing to put back", async () => {
    const { body } = await run(FILM, "pva_location_mesh", { location: "pier" });
    await ended(FILM, body.id);
    const history = await gateway.app.inject({ method: "GET", url: "/api/films/tide/journal", headers: operator });
    const entry = history.json().entries.find((e: { event: JournalEvent }) => e.event.data.correlationId === body.id);
    expect(entry).toMatchObject({ event: { type: "tool-run" }, undo: null });
  });

  it("the ledger says a person spent", async () => {
    const done = await ended(EPISODE, (await run(EPISODE, "pva_generate_image", { prompt: "a lamp in the fog" })).body.id);
    expect(done.error).toBeNull();
    const ledger = journal(...EP).filter((line) => line.type.startsWith("spend-"));
    expect(ledger.map((line) => [line.type, line.actor])).toEqual([["spend-reserved", "human"], ["spend-settled", "human"]]);
  });
});

// Last: it stops the gateway the others use.
describe("a gateway that stops", () => {
  it("stops its runs, keeps their lines, closes the tools and puts the environment back", async () => {
    const { body } = await run(SHOT, "pva_render_cut");
    expect(process.env.AVG_LIBRARY_ROOT).toBe(library);
    await gateway.stop();
    expect(lineOf(body.id, "tide", "scenes", "010-shore", "shots", "010-sky").map((line) => line.data.outcome)).toEqual(["cancelled"]);
    expect(process.env.AVG_LIBRARY_ROOT).toBeUndefined();
    expect(readFileSync(join(dir, "shutdowns.log"), "utf-8")).toBe(`${library}\n`);
  });

  it("says the tools cannot be loaded, without saying why to a client, and tries again when asked again", async () => {
    gateway = await open("file:///nowhere/extension.ts");
    for (let i = 0; i < 2; i++) expect(await ask("GET", "/api/tools")).toMatchObject({ status: 503, body: { error: "TOOLS_UNAVAILABLE" } });
    expect(process.env.AVG_LIBRARY_ROOT).toBeUndefined();
  });
});

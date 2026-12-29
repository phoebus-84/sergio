// ---------------------------------------------------------------------------
// The cut of a series' episode, through the gateway (ADR-0116)
// ---------------------------------------------------------------------------
// The routes a film's cut has, at the episode's address, on a started gateway:
// the credential is the auth middleware's, the look at the library the doors',
// the stream the bus'. Each answer is held to its route's schema; each guard
// of a cut's record, its history and a person's locks is asked as a film's is.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_PROFILE, TIMELINE_FPS } from "@studio/episode";
import { narratedEpisode } from "@studio/episode/testing";
import { EPISODE_CUT_ROUTES, validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES } from "@studio/contracts/src/request-key.mjs";
import { validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { EPISODE_DEFAULTS, createFilm, editCut, readCut, readCutRecord } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";
import type { GatewayEvent } from "../src/events/bus.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ref = { channel: "lessons", series: "physics", episode: "tides" };
const PREFIX = "/api/channels/:channel/series/:series/episodes/:episode";
const EPISODE = "/api/channels/lessons/series/physics/episodes/tides";
const CUT = `${EPISODE}/cut`;
type Route = keyof typeof EPISODE_CUT_ROUTES;
type Who = "person" | "agent";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const scratch = (): string => {
  const made = mkdtempSync(join(tmpdir(), "gw-episode-cut-"));
  cleanups.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
};

async function studio() {
  const root = scratch();
  const keys = scratch();
  const dir = join(root, "lessons/series/physics/episodes/tides");
  const put = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const timeline = JSON.stringify({ kind: "EditTimeline", fps: 24, resolution: { width: 160, height: 90 }, profile: { id: "small-160x90", loudness: { integrated: -20, truePeak: -2, range: 11 } } });
  for (const episode of ["tides", "waves"]) put(`lessons/series/physics/episodes/${episode}/artifacts/edit-timeline.json`, timeline);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "error";
  const [token, operator] = [resolveToken(config.token), resolveOperatorKey(config.operatorKey.file)];
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => undefined, isAlive: () => true });
  const ask = async (who: Who, method: string, url: string, payload?: object, headers: Record<string, string> = {}) => {
    const response = await gateway.app.inject({ method: method as "POST", url, headers: { authorization: `Bearer ${who === "person" ? operator : token}`, ...headers }, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json(), headers: response.headers };
  };
  /** An answer, with its status, held to its route's schema. */
  const answer = async (who: Who, route: string, payload?: object, status = 200) => {
    const [method, tail = ""] = route.split(" ") as [string, string?];
    const got = await ask(who, method, `${CUT}${tail}`, payload);
    expect(got.status, `${route} ${JSON.stringify(got.body)}`).toBe(status);
    expect(validateFilmCut(EPISODE_CUT_ROUTES[`${method} ${PREFIX}/cut${tail.split("?")[0]}` as Route], got.body), route).toEqual([]);
    return got.body;
  };
  const refused = async (who: Who, method: string, url: string, payload: object | undefined, status: number, code: string) => {
    const got = await ask(who, method, url, payload);
    expect([got.status, got.body.error], `${method} ${url} ${JSON.stringify(got.body)}`).toEqual([status, code]);
    expect(validateFilmUnits("FilmRefusal", got.body)).toEqual([]);
    expect(JSON.stringify(got.body)).not.toContain(root);
    return got.body;
  };
  const journal = () => (existsSync(join(dir, "journal/events.jsonl")) ? readFileSync(join(dir, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const file = (name: string) => readFileSync(join(dir, name), "utf-8");
  return { root, dir, put, ask, answer, refused, events, journal, file, gateway, operator };
}
const clip = (id: string, more: object = {}) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 24, ...more } });
const idsOf = (cut: { tracks: { clips: { id: string }[] }[] }) => cut.tracks.flatMap((track) => track.clips.map(({ id }) => id));

describe("an episode's cut, through the gateway", () => {
  it("is read, written by each, taken back and done again, checked and shown, as each route's schema says; and said in the journal and on the stream", async () => {
    const s = await studio();
    expect(await s.answer("agent", "GET")).toMatchObject({ unit: ref, level: "episode", exists: false, cut: null, status: { state: "no-cut" } });
    await s.answer("person", "PUT", { expectedRevision: 0, ops: [clip("a")] });
    const edited = await s.answer("agent", "PUT", { expectedRevision: 1, ops: [clip("b")] });
    expect(edited).toMatchObject({ cut: { revision: 2, format: { width: 160, fps: 24 } }, history: { undo: [{ revision: 2, by: "agent" }], redo: [] } });
    expect((await s.answer("person", "GET")).history.undo.map((step: any) => step.by)).toEqual(["agent"]);

    // Taken back by a person: the agent's no more to do again.
    expect(idsOf((await s.answer("person", "POST /undo", { expectedRevision: 2 })).cut)).toEqual(["a"]);
    expect((await s.answer("person", "GET")).history.redo).toMatchObject([{ revision: 2, takenBackBy: "person" }]);
    await s.refused("agent", "POST", `${CUT}/redo`, { expectedRevision: 3 }, 403, "operator");
    expect((await s.answer("person", "POST /redo", { expectedRevision: 3 })).cut.revision).toBe(4);
    await s.refused("person", "POST", `${CUT}/redo`, { expectedRevision: 4 }, 409, "nothing-to-redo");
    await s.refused("person", "PUT", CUT, { expectedRevision: 1, ops: [clip("c")] }, 409, "revision-conflict");
    expect(await s.answer("agent", "GET /check?quality=preview")).toEqual({ problems: [] });

    const lines = s.journal().filter(({ type }) => type === "cut-changed");
    expect(lines.map(({ data, episodeRef }) => [data.change, data.revision, data.origin, episodeRef.episode])).toEqual([
      ["edit", 1, "human", "tides"], ["edit", 2, "agent", "tides"], ["undo", 3, "human", "tides"], ["redo", 4, "human", "tides"],
    ]);
    const said = s.events.filter(({ type, data }) => type === "cut.changed" && data.by !== "file");
    expect(said.map(({ data }) => [data.unit, data.change, data.revision, data.by])).toEqual([
      ["lessons/physics/tides", "edit", 1, "human"], ["lessons/physics/tides", "edit", 2, "agent"], ["lessons/physics/tides", "undo", 3, "human"], ["lessons/physics/tides", "redo", 4, "human"],
    ]);
  });

  it("is taken back from the episode's journal: its last step's entry offers the cut's own undo, to who may take it", async () => {
    const s = await studio();
    await s.answer("person", "PUT", { expectedRevision: 0, ops: [clip("a")] });
    await s.answer("person", "PUT", { expectedRevision: 1, ops: [clip("b")] });
    const page = async (who: Who) => {
      const { body } = await s.ask(who, "GET", `${EPISODE}/journal?type=cut-changed`);
      expect(validateJournalAnswer("UnitJournal", body)).toEqual([]);
      return body;
    };
    expect((await page("agent")).cutStep.at(-1)).toMatchObject({ reason: "persons", last: 2 });
    const { undo, cutStep } = await page("person");
    expect(cutStep).toMatchObject([{ reason: "not-kept" }, null]);
    expect(undo[1]).toEqual({ kind: "cut-undo", method: "POST", path: `${CUT}/undo`, body: { expectedRevision: 2 } });
    const taken = await s.ask("person", undo[1].method, undo[1].path, undo[1].body);
    expect(idsOf(taken.body.cut)).toEqual(["a"]);
    expect((await page("person")).cutStep.map((step: any) => step?.reason)).toEqual(["not-kept", "taken-back", "not-a-step"]);
    // The episode's series says it too, at the same address.
    await s.answer("person", "PUT", { expectedRevision: 3, ops: [clip("c")] });
    const series = (await s.ask("person", "GET", "/api/channels/lessons/series/physics/journal")).body;
    expect(series.entries[0]).toMatchObject({ unit: "lessons/physics/tides", level: "episode", undo: { path: `${CUT}/undo` } });
  });

  it("is of an episode that is there, at one address, with a body the route takes", async () => {
    const s = await studio();
    await s.refused("person", "GET", CUT.replace("tides", "nowhere"), undefined, 404, "no-unit");
    await s.refused("person", "PUT", CUT.replace("tides", "nowhere"), { expectedRevision: 0, ops: [clip("a")] }, 404, "no-unit");
    expect(existsSync(join(s.dir, "../nowhere"))).toBe(false);
    await s.refused("person", "GET", "/api/channels/tide/series/_/episodes/_/cut", undefined, 404, "not-an-episode");
    await s.refused("person", "GET", "/api/films/lessons/units/physics/tides/cut", undefined, 404, "not-a-film");
    for (const name of ["..%2Fwaves", "%2E%2E", "tides%2F..%2Fwaves", ".hidden", "_aside"]) expect((await s.ask("agent", "PUT", CUT.replace("tides", name), { expectedRevision: 0, ops: [clip("a")] })).status, name).toBeGreaterThanOrEqual(400);
    await s.refused("person", "PUT", CUT, { ops: [clip("a")] }, 400, "bad-input");
    await s.refused("person", "POST", `${CUT}/undo`, { expectedRevision: 0, cut: {} }, 400, "bad-input");
    await s.refused("person", "POST", `${CUT}/render`, { quality: "draft" }, 400, "bad-input");
    await s.refused("person", "POST", `${CUT}/render`, {}, 409, "no-cut");
    expect(existsSync(join(s.dir, "artifacts/cut.json"))).toBe(false);
  });

  it("may name a file of its channel, by operations and in a whole cut: a path there, and no unit", async () => {
    const s = await studio();
    s.put("lessons/brand/logo.png", "x");
    s.put("lessons/series/chemistry/look/a.png", "x");
    const named = await s.answer("agent", "PUT", { expectedRevision: 0, ops: [clip("logo", { source: { project: "brand/logo.png" } })] });
    expect(named.status).toMatchObject({ state: "not-rendered", problems: [] });
    // Another series' is written as any clip is, and said by the check: a render refuses it.
    named.cut.tracks[0].clips[0].source.project = "series/chemistry/look/a.png";
    expect((await s.answer("person", "PUT", { expectedRevision: 1, cut: named.cut })).status.state).toBe("blocked");
    expect((await s.answer("person", "GET /check")).problems.map(({ code }: { code: string }) => code)).toEqual(["outside"]);
  });

  it("is not laid where the episode has no timeline to lay it from: refused in words, and nothing written", async () => {
    const s = await studio();
    const why = await s.refused("person", "POST", `${CUT}/assemble`, {}, 409, "no-sections");
    expect(why.message).toMatch(/none can be built|cannot be compiled/);
    await s.refused("agent", "POST", `${CUT}/assemble`, { replase: true }, 400, "bad-input");
    expect((await s.refused("agent", "POST", `${CUT}/assemble`, { media: "a.mp4", replace: true }, 400, "bad-input")).details.problems).toMatchObject([{ path: "$.media" }]);
    await s.refused("person", "POST", `${CUT.replace("tides", "nowhere")}/assemble`, {}, 404, "no-unit");
    expect(readdirSync(join(s.dir, "artifacts"))).toEqual(["edit-timeline.json"]);
    expect(s.journal()).toEqual([]);
  });

  it.skipIf(!hasFfmpeg)("is laid by a person and by the agent from its section and its take, as one step each, journaled, said and taken back; and names what is not as it was", async () => {
    const s = await studio();
    rmSync(join(s.dir, "artifacts"), { recursive: true });
    await narratedEpisode(s.dir, ref);
    const journaled = () => s.journal().filter(({ type }) => type === "cut-changed").map(({ data }) => [data.change, data.revision, data.origin, data.clips]);
    const laid = await s.answer("person", "POST /assemble", { expectedRevision: 0 });
    expect(laid).toMatchObject({ level: "episode", exists: true, cut: { revision: 1 }, status: { state: "not-rendered" } });
    expect(laid.cut.tracks.map(({ id, clips }: any) => [id, clips.map(({ source }: any) => source.path)])).toEqual([["v1", ["output/sections/whole.mp4"]], ["voice", ["artifacts/narration/narration-full.wav"]]]);
    expect(laid.notLaid.map(({ code }: any) => code)).toEqual(["loudness-range"]);
    await s.refused("agent", "POST", `${CUT}/assemble`, {}, 409, "cut-exists");
    await s.refused("agent", "POST", `${CUT}/assemble`, { replace: true, expectedRevision: 0 }, 409, "revision-conflict");
    expect((await s.answer("agent", "POST /assemble", { replace: true, expectedRevision: 1 })).history.undo).toMatchObject([{ by: "assemble", askedBy: "agent" }]);
    expect((await s.answer("agent", "POST /undo", { expectedRevision: 2 })).cut.tracks).toEqual(laid.cut.tracks);
    await s.answer("person", "PUT", { expectedRevision: 3, ops: [{ op: "set-track", track: "voice", set: { locked: true } }] });
    for (const who of ["person", "agent"] as const) await s.refused(who, "POST", `${CUT}/assemble`, { replace: true }, 409, "locked");
    expect(journaled()).toEqual([["assemble", 1, "human", 2], ["assemble", 2, "agent", 2], ["undo", 3, "agent", 2], ["edit", 4, "human", 2]]);
    expect(s.events.filter(({ type, data }) => type === "cut.changed" && data.change === "assemble").map(({ data }) => [data.revision, data.by])).toEqual([[1, "human"], [2, "agent"]]);

    await s.answer("person", "PUT", { expectedRevision: 4, ops: [{ op: "set-track", track: "voice", set: { locked: null } }] });
    // The section written over since: the check says it, and it is not laid again until it is rendered.
    writeFileSync(join(s.dir, "output/sections/whole.mp4"), readFileSync(join(s.dir, "artifacts/narration/narration-full.wav")));
    const { details } = await s.refused("person", "POST", `${CUT}/assemble`, { replace: true }, 409, "sections-not-current");
    expect(details.problems).toMatchObject([{ code: "stale", path: "output/sections/whole.mp4", severity: "error" }]);
    expect((await s.answer("agent", "GET /check")).problems.filter(({ code }: any) => code === "source-changed")).toMatchObject([{ severity: "warning", message: expect.stringMatching(/^output\/sections\/whole\.mp4 is not the file/) }]);
  });

  it.skipIf(!hasFfmpeg)("is refused 409, by its own word, for a sound that is not there, another frame rate, and more files than it keeps", async () => {
    const s = await studio();
    rmSync(join(s.dir, "artifacts"), { recursive: true });
    await narratedEpisode(s.dir, ref);
    const { cut } = await s.answer("person", "POST /assemble", {});
    const many = Array.from({ length: 4001 }, (_, i) => `assets/fx/${i}.wav`);
    const files = Object.fromEntries(many.map((name) => [name, { hash: `sha256:${"0".repeat(64)}`, bytes: 1 }]));
    const mine = { id: "mine", kind: "audio", clips: many.map((path, i) => ({ id: `m${i}`, source: { path }, at: i, duration: 1 })) };
    await s.answer("person", "PUT", { expectedRevision: 1, cut: { ...cut, tracks: [...cut.tracks, mine], metadata: { assembled: { sources: { path: files, project: {} } } } } });
    await s.refused("person", "POST", `${CUT}/assemble`, { replace: true }, 409, "too-many-sources");
    await s.answer("person", "PUT", { expectedRevision: 2, cut: { ...cut, format: { ...cut.format, fps: 24 } } });
    await s.refused("person", "POST", `${CUT}/assemble`, { replace: true }, 409, "format-differs");
    await s.answer("person", "PUT", { expectedRevision: 3, cut });
    const file = join(s.dir, "artifacts/edit-timeline.json");
    const doc = JSON.parse(readFileSync(file, "utf-8"));
    doc.assets["sound-gone"] = { path: "assets/fx/gone.wav", hash: `sha256:${"0".repeat(64)}`, kind: "audio" };
    doc.tracks.push({ id: "fx", type: "audio", items: [{ id: "gone", from: 0, duration: 5, asset: "sound-gone" }] });
    writeFileSync(file, JSON.stringify(doc));
    const { details } = await s.refused("agent", "POST", `${CUT}/assemble`, { replace: true }, 409, "sounds-not-current");
    expect(details.problems).toMatchObject([{ code: "missing", path: "assets/fx/gone.wav", severity: "error" }]);
    expect((await s.answer("agent", "GET")).cut.revision).toBe(4);
  });

  it("is made in the format its timeline would be built in, by the episode package's own words", () => {
    expect(EPISODE_DEFAULTS).toEqual({ profile: DEFAULT_PROFILE, fps: TIMELINE_FPS });
  });

  it.skipIf(!hasFfmpeg)("is rendered and shown at a frame: said on the stream, seen while it runs and stopped at the episode, beside another's, and once for one key", async () => {
    const s = await studio();
    await s.answer("person", "PUT", { expectedRevision: 0, ops: [clip("a")] });
    expect(await s.answer("agent", "GET /render")).toEqual({ rendering: null });
    await s.refused("person", "DELETE", `${CUT}/render`, undefined, 404, "no-render");
    const frame = await s.ask("person", "POST", `${CUT}/frame`, { frame: 2, width: 160 });
    expect(frame.body.url).toBe("/library/lessons/series/physics/episodes/tides/.cache/previews/frame-000002-r1.jpg");

    expect(REQUEST_KEY_ROUTES).toContain(`POST ${PREFIX}/cut/render`);
    const key = { [REQUEST_KEY_HEADER]: "episode-render-0001" };
    const first = await s.ask("person", "POST", `${CUT}/render`, { quality: "final" }, key);
    expect([first.status, first.body.rendering]).toEqual([202, "lessons/physics/tides"]);
    // The same request again, its answer lost: the same answer, and no other render.
    const again = await s.ask("person", "POST", `${CUT}/render`, { quality: "final" }, key);
    expect([again.status, again.body, again.headers[REPLAYED_HEADER.toLowerCase()]]).toEqual([202, first.body, "true"]);
    await expect.poll(() => s.events.some(({ type }) => type === "render.completed" || type === "render.failed"), { timeout: 60_000, interval: 50 }).toBe(true);
    expect(s.events.filter(({ type }) => type === "render.started")).toHaveLength(1);
    const done = s.events.find(({ type }) => type === "render.completed")!;
    expect(done.data).toMatchObject({ unit: "lessons/physics/tides", quality: "final", current: true, path: expect.stringContaining("/output/cut/final-") });
    expect(await s.answer("person", "GET")).toMatchObject({ status: { state: "current", final: { path: expect.stringMatching(/^cut\//) } } });
    expect(existsSync(join(s.dir, "output/current.json"))).toBe(false);
    // The listing has no deliverable of it: that is the pipeline's.
    expect((await s.ask("person", "GET", EPISODE)).body.render ?? null).toBeNull();

    // A render another process holds is seen, and refused beside.
    const lease = join(s.dir, ".cut/render.lease.json");
    writeFileSync(lease, JSON.stringify({ token: "t", unit: "lessons/physics/tides", quality: "preview", startedAt: new Date().toISOString(), pid: process.pid, host: (await import("node:os")).hostname() }));
    expect(await s.answer("person", "GET /render")).toMatchObject({ rendering: { unit: "lessons/physics/tides", quality: "preview", progress: null } });
    await s.refused("person", "POST", `${CUT}/render`, {}, 409, "render-in-progress");
    rmSync(lease);

    editCut(s.root, ref, [{ op: "set-clip", clip: "a", set: { duration: 2400, effects: [{ type: "blur", params: {} }] } }] as never);
    await s.answer("person", "POST /render", { quality: "final" }, 202);
    expect(await s.answer("person", "GET /render")).toMatchObject({ rendering: { unit: "lessons/physics/tides", quality: "final" } });
    expect(await s.answer("person", "DELETE /render")).toEqual({ stopping: "lessons/physics/tides" });
    // Asked again while it ends: the same, or that there is none any more.
    const twice = await s.ask("person", "DELETE", `${CUT}/render`);
    expect(twice.status === 200 ? twice.body : twice.body.error).toEqual(twice.status === 200 ? { stopping: "lessons/physics/tides" } : "no-render");
    await expect.poll(() => s.events.find(({ type }) => type === "render.failed")?.data.code, { timeout: 60_000, interval: 50 }).toBe("cancelled");
  }, 150_000);

  it.skipIf(!hasFfmpeg)("plays a section's file it names from its light copy, measured and made as any file's", async () => {
    const s = await studio();
    mkdirSync(join(s.dir, "output/sections"), { recursive: true });
    spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", "-pix_fmt", "yuv420p", join(s.dir, "output/sections/intro.mp4")]);
    await s.answer("agent", "PUT", { expectedRevision: 0, ops: [clip("intro", { source: { path: "output/sections/intro.mp4" } })] });
    expect(await s.answer("agent", "GET /check")).toEqual({ problems: [] });
    const file = `${EPISODE}/media/output/sections/intro.mp4`;
    expect((await s.ask("person", "GET", file)).body).toMatchObject({ kind: "film", width: 160, height: 90 });
    await expect.poll(async () => (await s.ask("person", "GET", `${file}?part=proxy`)).body.state, { timeout: 60_000, interval: 50 }).toBe("ready");
  }, 90_000);

  it("is said changed on the stream when another process writes it, and its space is the episode's", async () => {
    const s = await studio();
    editCut(s.root, ref, [clip("a")] as never);
    editCut(s.root, ref, [clip("b")] as never);
    s.gateway.events.bus.publish({ channel: "workspace", type: "file-changed", data: { path: "lessons/series/physics/episodes/tides/artifacts/cut.json" }, id: "x", timestamp: new Date().toISOString() } as never);
    expect(s.events.filter(({ type }) => type === "cut.changed").at(-1)!.data).toMatchObject({ unit: "lessons/physics/tides", revision: 2, by: "file" });
    const space = (await s.ask("person", "GET", `${EPISODE}/space`)).body;
    expect(validateUnitSpace("UnitSpace", space)).toEqual([]);
    expect(space.cutHistory.files).toBe(3);
  });
});

describe("what an episode's cut is held to, by the credential that asks", () => {
  /** An episode whose cut has a clip a person locked, and one nobody did. */
  async function locked() {
    const s = await studio();
    await s.answer("person", "PUT", { expectedRevision: 0, ops: [clip("held", { locked: true }), clip("free")] });
    const against = (id = "held", duration = 12) => {
      const cut = JSON.parse(s.file("artifacts/cut.json"));
      cut.tracks[0].clips.find((one: { id: string }) => one.id === id).duration = duration;
      return JSON.stringify(cut);
    };
    return { ...s, against };
  }

  it("the agent changes, moves, removes, locks and frees nothing a person locked, by operations or a whole cut", async () => {
    const s = await locked();
    const before = s.file("artifacts/cut.json");
    for (const op of [{ op: "set-clip", clip: "held", set: { duration: 9 } }, { op: "remove-clip", clip: "held" }, { op: "remove-track", track: "v1" }, { op: "set-clip", clip: "held", set: { locked: null } }, { op: "set-clip", clip: "free", set: { locked: true } }]) {
      await s.refused("agent", "PUT", CUT, { expectedRevision: 1, ops: [op] }, 400, "bad-edit");
    }
    await s.refused("agent", "PUT", CUT, { expectedRevision: 1, cut: JSON.parse(s.against()) }, 400, "bad-edit");
    expect(s.file("artifacts/cut.json")).toBe(before);
    expect((await s.answer("person", "PUT", { expectedRevision: 1, ops: [{ op: "set-clip", clip: "held", set: { duration: 9 } }] })).cut.revision).toBe(2);
  });

  it("a cut written through a file route keeps its record, a person's as theirs; the agent's against a lock is held until a person keeps it", async () => {
    const s = await locked();
    const write = (who: Who, content: string) => s.ask(who, "PUT", `${EPISODE}/files`, { path: "artifacts/cut.json", content });
    expect((await write("person", s.against())).status).toBe(200);
    expect((await s.answer("person", "GET")).outside).toBeNull();
    expect(readCutRecord(s.root, ref)).toMatchObject({ by: "person" });
    expect((await write("agent", s.against("held", 7))).status).toBe(200);
    expect(await s.answer("agent", "GET")).toMatchObject({ outside: { held: true }, status: { state: "blocked" } });
    await s.refused("agent", "POST", `${CUT}/accept`, undefined, 403, "operator");
    await s.refused("agent", "PUT", CUT, { expectedRevision: 1, ops: [clip("c")] }, 409, "outside-change");
    const kept = await s.answer("person", "POST /accept");
    expect(kept.outside).toBeNull();
    expect(s.journal().at(-1)).toMatchObject({ type: "cut-changed", data: { change: "accept", origin: "human" } });
  });

  it("a cut made, moved in, uploaded, written from the levels above or restored by the journal's undo, by a person, is theirs, and not held", async () => {
    const s = await locked();
    const kept = async (what: string, got: { status: number; body: unknown }) => {
      expect(got.status, `${what} ${JSON.stringify(got.body)}`).toBeLessThan(300);
      const now = await s.answer("person", "GET");
      expect([now.outside, now.hash], what).toEqual([null, readCutRecord(s.root, ref)!.hash]);
    };
    const [made, next] = [s.against("held", 9), s.against("held", 7)];
    const remove = () => s.ask("person", "DELETE", `${EPISODE}/files?path=artifacts/cut.json`);
    await remove();
    await kept("made", await s.ask("person", "POST", `${EPISODE}/files`, { path: "artifacts/cut.json", content: made }));
    await remove();
    await s.ask("person", "POST", `${EPISODE}/files`, { path: "artifacts/next.json", content: next });
    await kept("moved in", await s.ask("person", "POST", `${EPISODE}/move`, { from: "artifacts/next.json", to: "artifacts/cut.json" }));
    await kept("from its series", await s.ask("person", "PUT", "/api/channels/lessons/series/physics/files", { path: "episodes/tides/artifacts/cut.json", content: s.against("held", 6) }));
    await kept("from its channel", await s.ask("person", "PUT", "/api/channels/lessons/files", { path: "series/physics/episodes/tides/artifacts/cut.json", content: s.against("held", 5) }));
    const boundary = "----cut";
    const upload = await s.gateway.app.inject({
      method: "POST", url: `${EPISODE}/upload`, headers: { authorization: `Bearer ${s.operator}`, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="dir"\r\n\r\nartifacts\r\n--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cut.json"\r\nContent-Type: application/json\r\n\r\n${s.against("held", 4)}\r\n--${boundary}--\r\n`,
    });
    await kept("uploaded", { status: upload.statusCode, body: upload.json() });
    await kept("written", await s.ask("person", "PUT", `${EPISODE}/files`, { path: "artifacts/cut.json", content: s.against("held", 3) }));
    const { undo, events } = (await s.ask("person", "GET", `${EPISODE}/journal`)).body;
    expect(events.at(-1)).toMatchObject({ type: "file-changed", data: { path: "artifacts/cut.json" } });
    await kept("restored", await s.ask("person", undo.at(-1).method, undo.at(-1).path, undo.at(-1).body));
    expect(JSON.parse(s.file("artifacts/cut.json")).tracks[0].clips[0].duration).toBe(4);
  });

  it("the record and the history are written, moved, linked and deleted by no route of the agent's, whatever the path; nor the history by a person", async () => {
    const s = await locked();
    const snapshot = () => [s.file("artifacts/cut-record.json"), s.file(".cut/history/index.json"), s.file("artifacts/cut.json")];
    const before = snapshot();
    symlinkSync("artifacts", join(s.dir, "shortcut"));
    mkdirSync(join(s.dir, "assets"));
    const linkAgain = () => {
      rmSync(join(s.dir, "assets/record.json"), { force: true });
      symlinkSync("../artifacts/cut-record.json", join(s.dir, "assets/record.json"));
    };
    const forged = JSON.stringify({ ...JSON.parse(before[0]!), hash: "0".repeat(64) });
    const RECORD = ["artifacts/cut-record.json", "./artifacts/cut-record.json", "artifacts//cut-record.json", "assets/../artifacts/cut-record.json", "shortcut/cut-record.json", "assets/record.json", "Artifacts/Cut-Record.json"];
    for (const path of [...RECORD, ".cut/history/index.json", ".cut/history/1.json"]) {
      const asks: [string, string, object?][] = [
        ["PUT", `${EPISODE}/files`, { path, content: forged }], ["POST", `${EPISODE}/files`, { path, kind: "file", content: forged }],
        ["DELETE", `${EPISODE}/files?path=${encodeURIComponent(path)}`], ["POST", `${EPISODE}/move`, { from: path, to: "notes.json" }], ["POST", `${EPISODE}/move`, { from: "artifacts/edit-timeline.json", to: path, overwrite: true }],
        ["PUT", `${EPISODE}/file/${path.split("/").map(encodeURIComponent).join("/")}`, { content: forged }],
      ];
      for (const [method, url, body] of asks) {
        linkAgain();
        const got = await s.ask("agent", method, url, body);
        // A link of the agent's own is its to take away or move, as anywhere: what it leads to stays.
        const linkItself = path === "assets/record.json" && (method === "DELETE" || (body as { from?: string } | undefined)?.from === path);
        if (!linkItself) expect(got.status, `${method} ${url} ${JSON.stringify(body)} ${JSON.stringify(got.body)}`).toBeGreaterThanOrEqual(400);
        expect(snapshot(), `${method} ${url}`).toEqual(before);
      }
    }
    // From the levels above, and with its folder.
    for (const [level, path] of [["/api/channels/lessons/series/physics", "episodes/tides/artifacts"], ["/api/channels/lessons", "series/physics/episodes/tides/artifacts"], [EPISODE, "artifacts"], [EPISODE, ".cut"]] as const) {
      const refusedAll = [
        await s.ask("agent", "DELETE", `${level}/files?path=${path}&recursive=true`),
        await s.ask("agent", "POST", `${level}/move`, { from: path, to: `${path}-old` }),
        await s.ask("agent", "PUT", `${level}/files`, { path: `${path}/cut-record.json`, content: forged }),
      ];
      const [removed, moved, written] = refusedAll.map(({ status }) => status);
      expect([removed! >= 400, moved! >= 400], `${level} ${path}`).toEqual([true, true]);
      if (path !== ".cut") expect(written).toBe(403);
    }
    expect((await s.ask("person", "PUT", `${EPISODE}/files`, { path: ".cut/history/index.json", content: "{}" })).body.error).toBe("ENGINE_RECORD");
    expect(snapshot()).toEqual(before);
  });

  it("a hard link to the record is another file: written by it, the record keeps what it had", async () => {
    const s = await locked();
    const before = s.file("artifacts/cut-record.json");
    linkSync(join(s.dir, "artifacts/cut-record.json"), join(s.dir, "notes.json"));
    await s.ask("agent", "PUT", `${EPISODE}/files`, { path: "notes.json", content: "{}" });
    expect(s.file("artifacts/cut-record.json")).toBe(before);
  });

  it("an episode renamed takes its cut, its record and its history; the agent sets none aside, nor makes one with a record it wrote", async () => {
    const s = await locked();
    const series = "/api/channels/lessons/series/physics";
    s.put("lessons/series/physics/drafts/new/artifacts/cut-record.json", "{}");
    s.put("lessons/series/physics/drafts/new/artifacts/cut.json", "{}");
    const aside = await s.ask("agent", "POST", `${series}/move`, { from: "episodes/tides", to: "drafts/tides" });
    expect([aside.status, aside.body.error], JSON.stringify(aside.body)).toEqual([403, "operator"]);
    const brought = await s.ask("agent", "POST", `${series}/move`, { from: "drafts/new", to: "episodes/new" });
    expect([brought.status, brought.body.error], JSON.stringify(brought.body)).toEqual([403, "operator"]);
    const renamed = await s.ask("agent", "POST", `${series}/move`, { from: "episodes/tides", to: "episodes/ebb" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const ebb = { ...ref, episode: "ebb" };
    expect(readCut(s.root, ebb)).toMatchObject({ exists: true, outside: null });
    // Made again under the old name, it has nothing of the one that left.
    s.put("lessons/series/physics/episodes/tides/artifacts/edit-timeline.json", s.file("../ebb/artifacts/edit-timeline.json"));
    expect(await s.answer("agent", "GET")).toMatchObject({ exists: false, history: { undo: [], redo: [] } });
    const at = CUT.replace("tides", "ebb");
    await s.refused("agent", "PUT", at, { expectedRevision: 1, ops: [{ op: "remove-clip", clip: "held" }] }, 400, "bad-edit");
  });
});

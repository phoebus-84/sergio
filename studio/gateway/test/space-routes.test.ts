// What a unit takes on disk, and freeing it, through the gateway (ADR-0094):
// a person drops, the agent only measures and plans, and every read of a
// history says what is no longer kept.

import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Fastify from "fastify";
import { MediaIndex } from "@av/media-index";
import { createFilm, createScene, createShot } from "@studio/film";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { JOURNAL_ROUTES, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { UNIT_SPACE_ROUTES, validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerJournalRoutes } from "../src/routes/journal.js";
import { registerSpaceRoutes } from "../src/routes/space.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { createGateway } from "../src/server.js";

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const EPISODE = "/api/channels/lessons/series/physics/episodes/tides";
const SHOT = "/api/channels/tide/series/010-shore/episodes/020-close";
const FILM = "/api/channels/tide/series/_/episodes/_";
const DAY = 24 * 60 * 60 * 1000;
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "gw-space-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function library() {
  const root = scratch();
  const dirs = { [EPISODE]: join(root, "lessons/series/physics/episodes/tides"), [FILM]: join(root, "tide"), [SHOT]: join(root, "tide/scenes/010-shore/shots/020-close") };
  mkdirSync(dirs[EPISODE]!, { recursive: true });
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "020-close", title: "Close", source: "generated" });
  const put = (unit: string, name: string, content: string) => {
    mkdirSync(dirname(join(dirs[unit]!, name)), { recursive: true });
    writeFileSync(join(dirs[unit]!, name), content);
  };
  return { root, dirs, put };
}

/** The routes on a clock forty days ahead, so that all that is kept is old. */
async function ahead() {
  const lib = library();
  const app = Fastify();
  cleanups.push(() => app.close());
  app.decorateRequest("principal", "operator");
  registerErrorHandler(app, { libraryRoots: [lib.root] });
  registerWorkspaceFileRoutes(app, { root: lib.root, level: "episode", prefix: UNIT });
  registerJournalRoutes(app, { root: lib.root });
  const space = registerSpaceRoutes(app, { root: lib.root, now: () => Date.now() + 40 * DAY });
  await app.ready();
  const ask = async (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object, status = 200) => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(status);
    if (status >= 400) expect(validateGatewayError(res.json())).toEqual([]);
    return res.headers["content-type"]?.toString().includes("json") ? res.json() : res.body;
  };
  const write = async (unit: string, path: string, ...texts: string[]) => { for (const content of texts) await ask("PUT", `${unit}/files`, { path, content }); };
  const journal = async (unit: string) => {
    const page = await ask("GET", `${unit}/journal`);
    expect(validateJournalAnswer(JOURNAL_ROUTES[`GET ${UNIT}/journal`], page)).toEqual([]);
    return page;
  };
  return { ...lib, app, space, ask, write, journal };
}

async function whole() {
  const lib = library();
  const keys = scratch();
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [lib.root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.agentChoiceFile = join(keys, "agent-choice.json");
  config.logging.level = "error";
  const agent = resolveToken(config.token);
  const person = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, agent);
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await gateway.stop(); } };
  cleanups.push(stop);
  const ask = (by: "person" | "agent", method: "GET" | "PUT" | "POST", url: string, payload?: object) =>
    gateway.app.inject({ method, url, headers: { authorization: `Bearer ${by === "person" ? person : agent}` }, ...(payload ? { payload } : {}) });
  return { ...lib, gateway, ask, stop };
}

for (const [name, unit] of [["an episode", EPISODE], ["a film's shot", SHOT]] as const) {
  describe(`${name}'s space`, () => {
    it("is freed by a person alone: the agent's credential measures and plans, and its drop is refused", async () => {
      const { ask, put, dirs } = await whole();
      put(unit, ".cache/previews/frame-000001-r1.jpg", "xxxx");
      for (const by of ["agent", "person"] as const) {
        const space = await ask(by, "GET", `${unit}/space`);
        expect([space.statusCode, validateUnitSpace(UNIT_SPACE_ROUTES[`GET ${UNIT}/space`], space.json())]).toEqual([200, []]);
        expect(space.json().previews.files).toBe(1);
        const plan = await ask(by, "POST", `${unit}/space/free`, { dryRun: true, previews: true });
        expect([plan.statusCode, validateUnitSpace(UNIT_SPACE_ROUTES[`POST ${UNIT}/space/free`], plan.json())]).toEqual([200, []]);
        expect(plan.json()).toMatchObject({ dryRun: true, bytes: 4, rule: { olderThanDays: 30, keepLast: 5 } });
      }
      const refused = await ask("agent", "POST", `${unit}/space/free`, { dryRun: false, previews: true });
      expect([refused.statusCode, refused.json().error, validateUnitSpace("SpaceRefusal", refused.json())]).toEqual([403, "OPERATOR_REQUIRED", []]);
      const preview = join(dirs[unit]!, ".cache/previews/frame-000001-r1.jpg");
      expect(existsSync(preview)).toBe(true);
      const journal = join(dirs[unit]!, JOURNAL_RELATIVE_PATH);
      expect(existsSync(journal) ? readFileSync(journal, "utf-8") : "").not.toContain("space-freed");

      const freed = await ask("person", "POST", `${unit}/space/free`, { dryRun: false, previews: true });
      expect([freed.statusCode, validateUnitSpace(UNIT_SPACE_ROUTES[`POST ${UNIT}/space/free`], freed.json())], freed.body).toEqual([200, []]);
      expect([freed.json().bytes, freed.json().journaled, existsSync(preview)]).toEqual([4, true, false]);
      expect(parseJournal(readFileSync(join(dirs[unit]!, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "space-freed" })).toMatchObject([{ actor: "human", data: { origin: "human", previews: { files: 1, bytes: 4 } } }]);
    });

    it("once freed, every read of the history says what is no longer kept, and a restore that leads there answers so", async () => {
      const { ask, write, journal, dirs } = await ahead();
      await write(unit, "script.md", "1", "22", "333");
      const before = await journal(unit);
      expect([before.undo.map((undo: { kind: string } | null) => undo?.kind), before.noLongerKept]).toEqual([["delete", "restore", "restore"], [null, null, null]]);
      const first = before.undo[1];
      const freed = await ask("POST", `${unit}/space/free`, { dryRun: false, keepLast: 1 });
      expect(freed.keptVersions).toMatchObject({ count: 1, bytes: 1 });

      const after = await journal(unit);
      const { id } = first.body;
      const droppedAt = expect.any(String);
      expect(after.events.at(-1)).toMatchObject({ type: "space-freed", data: { keptVersions: { count: 1, files: 1, bytes: 1 }, note: expect.stringMatching(/no undo/) } });
      expect(after.undo.map((undo: { kind: string } | null) => undo?.kind ?? null)).toEqual(["delete", null, "restore", null]);
      expect(after.noLongerKept).toEqual([null, { id, droppedAt }, null, null]);
      if (unit === SHOT) {
        const film = await ask("GET", "/api/films/tide/journal");
        expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/films/:film/journal"], film)).toEqual([]);
        expect(film.entries.find((entry: { event: { id: string } }) => entry.event.id === after.events[1].id)).toMatchObject({ undo: null, noLongerKept: { id, droppedAt } });
      }

      // An undo read before the drop, asked after it.
      const gone = await ask(first.method, first.path, { ...first.body, expectedRevision: undefined }, 410);
      expect(gone).toMatchObject({ error: "REVISION_NOT_KEPT", message: expect.stringMatching(/no longer kept/), details: { path: "script.md", id, droppedAt } });
      expect(await ask("GET", `${unit}/revisions?path=script.md&id=${encodeURIComponent(id)}`, undefined, 410)).toMatchObject({ error: "REVISION_NOT_KEPT" });
      const list = await ask("GET", `${unit}/revisions?path=script.md`);
      expect(validateLevelFiles("RevisionList", list)).toEqual([]);
      expect(list.revisions.map((one: { contentAvailable: boolean; droppedAt?: string }) => [one.contentAvailable, one.droppedAt])).toEqual([[true, undefined], [false, droppedAt]]);

      // What stayed is undone and done again as ever.
      const undo = after.undo[2];
      await ask(undo.method, undo.path, undo.body);
      const redo = (await journal(unit)).undo.at(-1);
      await ask(redo.method, redo.path, redo.body);
      expect(readFileSync(join(dirs[unit]!, "script.md"), "utf-8")).toBe("333");
    });
  });
}

describe("the route that frees space", () => {
  it("refuses what is no request, a unit there is not, and drops nothing", async () => {
    const { ask } = await ahead();
    for (const body of [{}, { dryRun: false, keepLast: 0 }, { dryRun: false, olderThanDays: 0 }, { dryRun: false, turnRecords: true }]) {
      expect((await ask("POST", `${EPISODE}/space/free`, body, 400)).details.problems.length).toBeGreaterThan(0);
    }
    expect((await ask("POST", `${EPISODE.replace("tides", "none")}/space/free`, { dryRun: true }, 404)).error).toBe("UNIT_NOT_FOUND");
    expect((await ask("GET", `${EPISODE.replace("tides", "none")}/space`, undefined, 404)).error).toBe("UNIT_NOT_FOUND");
  });

  it("removes the media index as its package does, under the index's lock, with its stills", async () => {
    const { ask, put, dirs } = await ahead();
    const dir = join(dirs[FILM]!, ".cache/media-index");
    const embedder = { model: "fake", dimension: 2, text: async () => [], images: async () => [] };
    const index = MediaIndex.open(dir, embedder as never);
    await index.write({ put: [{ id: "a", stamp: "1", moments: [{ at: null, vector: new Float32Array([1, 0]) }] }] });
    put(FILM, `.cache/media-index/stills/${"a".repeat(64)}.jpg`, "x");
    put(FILM, ".cache/media-index/notes.md", "a person's");
    const planned = await ask("POST", `${FILM}/space/free`, { dryRun: true, mediaIndex: true, keptVersions: false });
    const { mediaIndex } = await ask("GET", `${FILM}/space`);
    expect(mediaIndex).toMatchObject({ of: "tide", files: 4, again: { possible: true, how: expect.stringMatching(/no money/) } });
    const freed = await ask("POST", `${FILM}/space/free`, { dryRun: false, mediaIndex: true, keptVersions: false });
    expect(freed).toMatchObject({ bytes: mediaIndex.bytes, mediaIndex: { files: 4 }, skipped: [], strays: [{ what: "mediaIndex", of: "tide", path: ".cache/media-index/notes.md" }], journaled: true });
    // To the byte what was planned, with a file in there that is not the index's.
    expect([planned.bytes, planned.mediaIndex, planned.strays]).toEqual([freed.bytes, freed.mediaIndex, freed.strays]);
    expect(readFileSync(join(dir, "notes.md"), "utf-8")).toBe("a person's");
    expect(MediaIndex.open(dir, embedder as never).size).toBe(0);
  });

  it("an episode that is a link: the version its approval stands on stays; a record out of reach stops the drop, and one on another disk is refused", async () => {
    const { ask, write, dirs, root } = await ahead();
    await write(EPISODE, "a.md", "approved", "2", "3");
    const sha256 = createHash("sha256").update("approved").digest("hex");
    await appendJournalEvent(dirs[EPISODE]!, { type: "approval-granted", actor: "human", episode: { channel: "lessons", series: "physics", episode: "tides" }, data: { stageId: "script", binding: { inputs: [], outputs: [{ path: "a.md", sha256 }] } } });
    const store = join(root, "store");
    mkdirSync(store);
    renameSync(dirs[EPISODE]!, join(store, "tides"));
    symlinkSync(join(store, "tides"), dirs[EPISODE]!);
    const freed = await ask("POST", `${EPISODE}/space/free`, { dryRun: false, keepLast: 1 });
    expect([freed.bytes, freed.spared.map(({ why }: { why: string }) => why)]).toEqual([0, ["last", "approval"]]);
    expect((await ask("GET", `${EPISODE}/revisions?path=a.md`)).revisions.map((one: { contentAvailable: boolean }) => one.contentAvailable)).toEqual([true, true]);

    const missing = ["artifacts", "assets"].map((name) => `lessons/series/physics/episodes/tides/${name}`);
    for (const name of ["artifacts", "assets"]) symlinkSync(join(root, "not-there", name), join(store, "tides", name));
    const refused = await ask("POST", `${EPISODE}/space/free`, { dryRun: false, keepLast: 1 }, 409);
    expect(validateUnitSpace("SpaceRefusal", refused)).toEqual([]);
    expect(refused).toMatchObject({ error: "RECORD_UNREADABLE", message: expect.stringMatching(/not there/) });
    expect([...refused.details.records].sort()).toEqual(missing);

    const disk = scratch();
    rmSync(dirs[EPISODE]!);
    symlinkSync(disk, dirs[EPISODE]!);
    const elsewhere = await ask("POST", `${EPISODE}/space/free`, { dryRun: true }, 409);
    expect(validateUnitSpace("SpaceRefusal", elsewhere)).toEqual([]);
    expect(elsewhere).toMatchObject({ error: "UNIT_ELSEWHERE", details: { unit: "lessons/physics/tides" } });
    expect(JSON.stringify(elsewhere)).not.toContain(disk);
  });

  it("a gateway that stops ends a drop under way after its file, and the line says what went", async () => {
    const { ask, write, dirs, space } = await ahead();
    const names = Array.from({ length: 30 }, (_, i) => `f${i}.md`);
    for (const name of names) await write(EPISODE, name, "1", "2", "3");
    const freeing = ask("POST", `${EPISODE}/space/free`, { dryRun: false, keepLast: 1 });
    const store = join(dirs[EPISODE]!, ".revisions");
    const left = () => names.reduce((sum, name) => sum + readdirSync(join(store, name)).filter((id) => /__[0-9a-f]{16}$/.test(id)).length, 0);
    while (left() === 60) await new Promise((resolve) => setImmediate(resolve));
    await space.stop();
    const freed = await freeing;
    expect([freed.stopped, left()]).toEqual([true, 60 - freed.keptVersions.count]);
    const [line] = parseJournal(readFileSync(join(dirs[EPISODE]!, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "space-freed" });
    expect(line!.data).toMatchObject({ partial: "stopped", keptVersions: { count: freed.keptVersions.count } });
  });

  /** A plan that waits for a link's disk: `answer` lets the listing end; `listed` are those asked of that disk. */
  async function waiting() {
    const lib = await ahead();
    const disk = scratch();
    mkdirSync(join(disk, "hung-0/below"), { recursive: true });
    mkdirSync(join(lib.root, "other"));
    symlinkSync(join(disk, "hung-0"), join(lib.root, "other/media"));
    await lib.write(EPISODE, "a.md", "1", "2", "3");
    const real = fs.readdir;
    const listed: string[] = [];
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
      fs.readdir = ((at: string, ...rest: [never, never]) => {
        if (!String(at).includes("hung-")) return real(at, ...rest);
        listed.push(String(at));
        answer = () => real(at, ...rest);
        resolve();
      }) as never;
    });
    syncBuiltinESMExports();
    cleanups.push(() => { answer(); fs.readdir = real; syncBuiltinESMExports(); });
    return { ...lib, asked, listed, answer: () => answer(), url: `${EPISODE}/space/free`, plan: { dryRun: true, keepLast: 1 } };
  }

  it("a dry run whose client goes away ends: no folder more is looked in", async () => {
    const { app, asked, listed, answer, url, plan } = await waiting();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const closed = new Promise<void>((resolve) => app.server.once("connection", (socket) => socket.once("close", () => resolve())));
    const client = request({ port: (app.server.address() as AddressInfo).port, host: "127.0.0.1", path: url, method: "POST", headers: { "content-type": "application/json" } });
    client.on("error", () => undefined).end(JSON.stringify(plan));
    await asked;
    client.destroy();
    await closed;
    answer();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(listed).toHaveLength(1);
  });

  it("a gateway that stops ends a dry run that waits for a disk, and says so", async () => {
    const { ask, asked, space, url, plan } = await waiting();
    const answered = ask("POST", url, plan, 503);
    await asked;
    await space.stop();
    expect((await answered).error).toBe("GATEWAY_NOT_READY");
  });

  it("a gateway that stops does not wait for a writer of the media index", async () => {
    const { ask, space, dirs } = await ahead();
    const dir = join(dirs[FILM]!, ".cache/media-index");
    mkdirSync(join(dir, "writer.lock"), { recursive: true });
    writeFileSync(join(dir, "index.json"), "{}");
    writeFileSync(join(dir, "writer.lock/held.json"), JSON.stringify({ pid: process.pid, host: hostname() }));
    const answered = ask("POST", `${FILM}/space/free`, { dryRun: false, keptVersions: false, mediaIndex: true });
    // It waits once its own lock is made beside the writer's.
    while (!readdirSync(dir).some((name) => name.startsWith("writer.lock."))) await new Promise((resolve) => setTimeout(resolve, 10));
    const from = performance.now();
    await space.stop();
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(await answered).toMatchObject({ stopped: true, mediaIndex: { files: 0 } });
    expect(existsSync(join(dir, "index.json"))).toBe(true);
  });

  it("a gateway that starts says what a run that was killed had dropped", async () => {
    const { root, dirs } = library();
    const run = "space_01KCAW2Q000000000000000001";
    const id = `2026-01-01T00-00-00-000Z__${createHash("sha256").update("old").digest("hex").slice(0, 16)}`;
    const store = join(dirs[SHOT]!, ".revisions/a.md");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, `${id}.meta.json`), JSON.stringify({ id, createdAt: "2026-01-01T00:00:00.000Z", size: 3, revision: "x", reason: "edit", contentAvailable: false, dropped: { at: "2026-12-23T10:00:00.000Z", run } }));
    mkdirSync(join(root, ".locks/space"), { recursive: true });
    writeFileSync(join(root, ".locks/space", `${run}.json`), JSON.stringify({ run, unit: { channel: "tide", series: "_", episode: "_" }, at: "2026-12-23T10:00:00.000Z", origin: "human", rule: { olderThanDays: 30, keepLast: 5, keptVersions: true, previews: false, mediaIndex: false } }));
    const config = loadConfig();
    const keys = scratch();
    Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.agentChoiceFile = join(keys, "agent-choice.json");
    config.logging.level = "error";
    const gateway = await createGateway(config, resolveToken(config.token));
    cleanups.push(() => gateway.stop());
    const lines = () => (existsSync(join(dirs[FILM]!, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dirs[FILM]!, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "space-freed" }) : []);
    await expect.poll(() => lines().length, { timeout: 10_000 }).toBe(1);
    expect(lines()[0]!.data).toMatchObject({ run, partial: "interrupted", keptVersions: { count: 1, files: 1, bytes: 3 } });
  });
});

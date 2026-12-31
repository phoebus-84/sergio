// The record of a 3D set, a film's and a place's (ADR-0138): the engine's own. No
// route of files writes it, by either credential, whatever folder it comes in; a
// set's folder is still moved, and deleted, whole.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

type Who = "agent" | "person";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let box: string;
let root: string;
const tokens = { agent: "", person: "" };
const LEVELS = { "a film": ["/api/channels/tide", "tide"], "a channel": ["/api/channels/lessons", "lessons"], "a series": ["/api/channels/lessons/series/physics", "lessons/series/physics"] } as const;
const SET = "locations/quay/sets/a";
const RECORD = JSON.stringify({ version: 1, size: "1280x720", provider: "worldlabs-atlas", pictures: [], views: {}, splats: {}, meshes: {} });

const put = (file: string, text: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
const text = (file: string) => readFileSync(join(root, file), "utf-8");
const ask = async (who: Who, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
  const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  return { status: answer.statusCode, body: answer.body === "" ? null : answer.json() };
};

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  box = mkdtempSync(join(tmpdir(), "gw-set-record-"));
  root = join(box, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(box, "token");
  config.operatorKey.file = join(box, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);
beforeEach(() => {
  for (const name of readdirSync(root)) if (!name.startsWith(".")) rmSync(join(root, name), { recursive: true, force: true });
  put("lessons/channel.md", "# Lessons\n");
  put("lessons/series/physics/episodes/tides/episode.json", "{}");
  put("tide/film.yaml", "title: Tide\n");
  for (const [, dir] of Object.values(LEVELS)) {
    put(`${dir}/${SET}/set.json`, RECORD);
    put(`${dir}/${SET}/posed.json`, "{}");
  }
});
afterAll(async () => {
  await gateway.stop?.();
  await gateway.app.close();
  rmSync(box, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each(Object.entries(LEVELS))("the record of a 3D set of %s", (_name, [url, dir]) => {
  it.each(["agent", "person"] as const)("is written, moved, made and deleted by no route of files, for the %s; it is read, and the set's other files are as any", async (who) => {
    put(`${dir}/mine.json`, "{}");
    const refused = async (method: "POST" | "PUT" | "DELETE", at: string, body?: object) => {
      const answer = await ask(who, method, `${url}${at}`, body);
      expect([answer.status, answer.body?.error, answer.body?.details?.record], `${method} ${at} ${JSON.stringify(body)}`).toEqual([403, "ENGINE_RECORD", "place-set"]);
    };
    expect((await ask(who, "POST", `${url}/move`, { from: "mine.json", to: `${SET}/set.json` })).status).toBeGreaterThanOrEqual(400);
    for (const file of [`${SET}/set.json`, `${SET}/jobs/pose.json`, "locations/quay/sets/new/set.json"]) {
      await refused("PUT", "/files", { path: file, content: "{}" });
      // Onto one that is there, no file is moved at all.
      if (!existsSync(join(root, dir, file))) await refused("POST", "/move", { from: "mine.json", to: file });
      await refused("POST", "/revisions/restore", { path: file, id: "2026-01-01T00-00-00-000Z__0123456789abcdef" });
    }
    await refused("DELETE", `/files?path=${SET}/set.json`);
    await refused("POST", "/move", { from: `${SET}/set.json`, to: "taken.json" });
    expect([text(`${dir}/${SET}/set.json`), text(`${dir}/mine.json`)]).toEqual([RECORD, "{}"]);
    expect((await ask(who, "GET", `${url}/file/${SET}/set.json`)).status).toBe(200);
    expect((await ask(who, "PUT", `${url}/files`, { path: `${SET}/note.txt`, content: "x" })).status).toBeLessThan(300);
  });

  it.each(["agent", "person"] as const)("is brought to a set by no folder that was none, moved by the %s, however deep it is in it", async (who) => {
    put(`${dir}/stash/a/set.json`, RECORD);
    put(`${dir}/deep/quay2/sets/a/set.json`, RECORD);
    for (const [from, to] of [["stash/a", "locations/quay/sets/b"], ["stash", "locations/pier/sets"], ["deep/quay2", "locations/quay2"]]) {
      const answer = await ask(who, "POST", `${url}/move`, { from, to });
      expect([answer.status, answer.body?.details?.record], `${from} to ${to}`).toEqual([403, "place-set"]);
    }
    expect([existsSync(join(root, dir, "locations/quay/sets/b")), existsSync(join(root, dir, "locations/quay2"))]).toEqual([false, false]);
  });

  it("goes with its set's folder, and with its place's, moved or deleted whole by a person", async () => {
    expect((await ask("person", "POST", `${url}/move`, { from: SET, to: "locations/quay/sets/b" })).status).toBeLessThan(300);
    expect(text(`${dir}/locations/quay/sets/b/set.json`)).toBe(RECORD);
    expect((await ask("person", "POST", `${url}/move`, { from: "locations/quay/sets/b", to: SET })).status).toBeLessThan(300);
    const gone = await ask("person", "DELETE", `${url}/files?path=${SET}&recursive=true`);
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
    expect(existsSync(join(root, dir, SET))).toBe(false);
  });
});

it("a line of before that says a set's record is offered no undo, and the step's other files are", async () => {
  for (const path of [`${SET}/posed.json`, `${SET}/set.json`]) {
    await appendJournalEvent(join(root, "tide"), {
      type: "file-changed", actor: "human", episode: { channel: "tide", series: "_", episode: "_" }, correlationId: "run_1",
      data: { path, change: "written", origin: "human", kind: "file", previous: null, fromNothing: true, revision: "0123456789abcdef" },
    } as never);
  }
  const { body } = await ask("person", "GET", "/api/films/tide/journal");
  expect(body.entries.map((entry: { event: { data: { path: string } }; undo: object | null }) => [entry.event.data.path, entry.undo !== null])).toEqual([[`${SET}/set.json`, false], [`${SET}/posed.json`, true]]);
});

it("a film's set whose first job was not heard of is said before it has a folder, of a place that has none either; one whose jobs are over is not", async () => {
  const note = (set: string, step: string, over: object | null) => put(`tide/.place-jobs/${set}/${step}.json`, JSON.stringify({ version: 1, step, over }));
  note("quay/b", "pose", null);
  note("quay/c", "pose", { spent: true });
  note("pier/a", "pose", null);
  put("tide/.place-jobs/gone/a/pose.record.json", "{}");
  const { body } = await ask("agent", "GET", "/api/films/tide/places");
  const said = body.places.map(({ name, sets }: { name: string; sets: { name: string; path: string; state: string; pending: string[] }[] }) => [name, sets.map((set) => [set.name, set.path, set.state, set.pending])]);
  expect(said).toEqual([
    ["quay", [["a", "locations/quay/sets/a", "there", []], ["b", "locations/quay/sets/b", "not-read", ["pose"]]]],
    ["pier", [["a", "locations/pier/sets/a", "not-read", ["pose"]]]],
  ]);
});

it("the steps under way of a film's set are the notes beside its places, and those of before in the set; what is over, or is kept beside a note, is none", async () => {
  const note = (step: string, over: object | null = null) => put(`tide/.place-jobs/quay/a/${step}.json`, JSON.stringify({ version: 1, step, over }));
  note("splat-draft");
  note("mesh-draft", { spent: true });
  put("tide/.place-jobs/quay/a/splat-draft.record.json", "{}");
  put("tide/.place-jobs/quay/a/splat-draft.request-0123456789ab.json", "{}");
  put(`tide/${SET}/jobs/views-around.json`, "{}");
  const { body } = await ask("agent", "GET", "/api/films/tide/places");
  expect(body.places[0].sets).toMatchObject([{ name: "a", state: "there", pending: ["splat-draft", "views-around"] }]);
});

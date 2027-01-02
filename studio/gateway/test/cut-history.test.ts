// ---------------------------------------------------------------------------
// A cut's history through the gateway (ADR-0112)
// ---------------------------------------------------------------------------
// `POST …/cut/undo` takes back the last step of a unit's cut, and `POST
// …/cut/redo` does it again: anyone's for a person, its own for the agent, by
// the credential that asked; each a new revision, journaled and said on the
// stream as any write is. What is kept is the engine's alone to write.
// `GET …/cut` says what can be taken back and done again. Through a started
// gateway, so that the credential is the auth middleware's.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot, editCut, journalCutChange, shotUnit, unitDir } from "@studio/film";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import type { GatewayEvent } from "../src/events/bus.js";

const CUT = "/api/films/tide/units/010-shore/010-sky/cut";
const shot = shotUnit("tide", "010-shore", "010-sky");

describe("a cut's history, through the gateway", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let operatorKey: string;
  let root: string;
  let keys: string;
  const events: GatewayEvent[] = [];
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-cut-history-"));
    keys = mkdtempSync(join(tmpdir(), "gw-cut-history-keys-"));
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    operatorKey = resolveOperatorKey(config.operatorKey.file);
    gateway = await createGateway(config, token);
    base = await gateway.start();
    gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => undefined, isAlive: () => true });
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  const ask = async (method: string, key: string, url: string, body?: unknown) => {
    const response = await fetch(`${base}${url}`, {
      method, headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  /** An answer of the cut's, held to its schema. */
  const answered = (res: { status: number; body: any }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(validateFilmCut("CutAnswer", res.body)).toEqual([]);
    return res.body;
  };
  const refused = (res: { status: number; body: any }, status: number, code: string) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(validateGatewayError(res.body)).toEqual([]);
    expect(res.body.error).toBe(code);
    expect(JSON.stringify(res.body)).not.toContain(root);
  };
  const clip = (id: string, at: number) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 24, at } });
  const clips = (cut: { tracks: { clips: { id: string }[] }[] }) => cut.tracks.flatMap((track) => track.clips.map((c) => c.id));
  const journal = () => readFileSync(join(unitDir(root, shot), "journal", "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter((line) => line.type === "cut-changed");

  it("takes back a person's edit and the agent's in turn, as new revisions by who asked, does them again, and says each in the journal and on the stream", async () => {
    answered(await ask("PUT", operatorKey, CUT, { expectedRevision: 0, ops: [clip("a", 0)] })); // 1: the first cut
    answered(await ask("PUT", operatorKey, CUT, { expectedRevision: 1, ops: [clip("b", 24)] })); // 2: a person
    const edited = answered(await ask("PUT", token, CUT, { expectedRevision: 2, ops: [clip("c", 48), { op: "move-clip", clip: "a", at: 200 }] })); // 3: the agent
    expect(edited.history.redo).toEqual([]);
    // Each is offered what it may take: the agent its own, up to the first that is not; a person all.
    expect(edited.history.undo.map((step: any) => [step.revision, step.by])).toEqual([[3, "agent"]]);
    expect(answered(await ask("GET", operatorKey, CUT)).history.undo.map((step: any) => [step.revision, step.by])).toEqual([[3, "agent"], [2, "person"]]);
    expect(edited.history.undo[0].change.clips).toEqual({ added: 1, removed: 0, moved: 1, changed: 0 });
    // The read says the same.
    expect(answered(await ask("GET", token, CUT)).history).toEqual(edited.history);

    // A person takes back the agent's edit, then their own.
    const first = answered(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 3 }));
    expect(first.cut.revision).toBe(4);
    expect(clips(first.cut)).toEqual(["a", "b"]);
    expect(first.history.redo.map((step: any) => step.by)).toEqual(["agent"]);
    const second = answered(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 4 }));
    expect(second.cut.revision).toBe(5);
    expect(clips(second.cut)).toEqual(["a"]);
    expect(second.history).toMatchObject({ undo: [], redo: [{ revision: 2, by: "person" }, { revision: 3, by: "agent" }] });
    refused(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 5 }), 409, "nothing-to-undo");

    // Done again: a person's step by a person. The agent is told whose it is, and nothing is written.
    refused(await ask("POST", token, `${CUT}/redo`, { expectedRevision: 5 }), 403, "operator");
    expect(clips(answered(await ask("POST", operatorKey, `${CUT}/redo`, { expectedRevision: 5 })).cut)).toEqual(["a", "b"]);
    const again = answered(await ask("POST", operatorKey, `${CUT}/redo`, { expectedRevision: 6 }));
    expect(again.cut.revision).toBe(7);
    expect(clips(again.cut)).toEqual(["b", "c", "a"]);
    refused(await ask("POST", operatorKey, `${CUT}/redo`, { expectedRevision: 7 }), 409, "nothing-to-redo");

    // The journal: each step a line, with whose credential asked and which step it was.
    expect(journal().map((line) => [line.data.change, line.data.revision, line.data.previousRevision, line.data.origin, line.actor, line.data.step ?? null])).toEqual([
      ["edit", 1, 0, "human", "human", null],
      ["edit", 2, 1, "human", "human", null],
      ["edit", 3, 2, "agent", "gateway", null],
      ["undo", 4, 3, "human", "human", { revision: 3, by: "agent" }],
      ["undo", 5, 4, "human", "human", { revision: 2, by: "person" }],
      ["redo", 6, 5, "human", "human", { revision: 2, by: "person" }],
      ["redo", 7, 6, "human", "human", { revision: 3, by: "agent" }],
    ]);
    // The stream: as any write of the cut.
    expect(events.filter((event) => event.type === "cut.changed" && event.data.by !== "file").map((event) => [event.data.change, event.data.revision, event.data.by])).toEqual([
      ["edit", 1, "human"], ["edit", 2, "human"], ["edit", 3, "agent"], ["undo", 4, "human"], ["undo", 5, "human"], ["redo", 6, "human"], ["redo", 7, "human"],
    ]);
  });

  it("refuses a step on a cut that moved on, a body it does not take, and the agent a step over a person's lock; nothing is written", async () => {
    refused(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 3 }), 409, "revision-conflict");
    refused(await ask("POST", operatorKey, `${CUT}/undo`, {}), 400, "bad-input");
    refused(await ask("POST", operatorKey, `${CUT}/redo`, { expectedRevision: 7, cut: {} }), 400, "bad-input");
    refused(await ask("POST", operatorKey, "/api/films/tide/units/010-shore/nowhere/cut/undo", { expectedRevision: 0 }), 404, "no-unit");
    // A person locks a clip: the step that set the lock is a person's to take back.
    answered(await ask("PUT", operatorKey, CUT, { expectedRevision: 7, ops: [{ op: "set-clip", clip: "b", set: { locked: true } }] })); // 8
    refused(await ask("POST", token, `${CUT}/undo`, { expectedRevision: 8 }), 403, "operator");
    expect(answered(await ask("GET", token, CUT)).history.undo).toEqual([]);
    const still = answered(await ask("GET", operatorKey, CUT));
    expect(still.cut.revision).toBe(8);
    expect(still.history.undo[0]).toMatchObject({ revision: 8, by: "person", change: { clips: { changed: 1 } } });
    expect(journal()).toHaveLength(8);
    // Redo is emptied by the edit: the steps taken back before it are gone.
    expect(still.history.redo).toEqual([]);
    expect(answered(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 8 })).cut.revision).toBe(9);
  });

  it("is one history with the journal: every step is a line, the agent's tool's too, and the journal's undo of the last is the cut's own", async () => {
    createShot(root, { film: "tide", scene: "010-shore", slug: "030-lamp", title: "The lamp", source: "generated" });
    const lamp = shotUnit("tide", "010-shore", "030-lamp");
    const cut = "/api/films/tide/units/010-shore/030-lamp/cut";
    const page = async (key = operatorKey) => {
      const res = await ask("GET", key, "/api/channels/tide/series/010-shore/episodes/030-lamp/journal");
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(validateJournalAnswer("UnitJournal", res.body)).toEqual([]);
      const at = (res.body.events as any[]).map((event, i) => ({ event, undo: res.body.undo[i], cutStep: res.body.cutStep[i] })).filter(({ event }) => event.type === "cut-changed");
      return at.map(({ event, undo, cutStep }) => ({ change: event.data.change, revision: event.data.revision, origin: event.data.origin, actor: event.actor, undo, cutStep }));
    };
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 0, ops: [clip("a", 0)] })); // 1: a person, the first cut
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 1, ops: [clip("b", 24)] })); // 2: a person
    // 3: the agent, through its own tool, which writes the cut itself and says the step by the same function.
    const edited = editCut(root, lamp, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#305020" }, duration: 24, at: 48 } }], { editor: "agent", expectedRevision: 2 });
    expect(await journalCutChange(root, lamp, { change: "edit", cut: edited.cut, origin: "agent" }, { writer: "pi" })).toBe(true);

    const before = await page();
    expect(before.map(({ change, revision, origin, actor }) => [change, revision, origin, actor])).toEqual([["edit", 1, "human", "human"], ["edit", 2, "human", "human"], ["edit", 3, "agent", "pi"]]);
    // Only the last step is offered: the cut's own undo, at the revision the cut is at.
    expect(before[2]).toMatchObject({ undo: { kind: "cut-undo", method: "POST", path: `${cut}/undo`, body: { expectedRevision: 3 } }, cutStep: null });
    expect(before[1]).toMatchObject({ undo: null, cutStep: { reason: "earlier", last: 3 } });
    // The first cut has nothing before it.
    expect(before[0]).toMatchObject({ undo: null, cutStep: { reason: "not-kept", last: 3 } });
    // A film's journal says the same of the same entries.
    const film = await ask("GET", operatorKey, "/api/films/tide/journal?limit=200");
    expect(validateJournalAnswer("FilmJournal", film.body)).toEqual([]);
    const lampEntries = (film.body.entries as any[]).filter((entry) => entry.unit === "tide/010-shore/030-lamp" && entry.event.type === "cut-changed");
    expect(lampEntries.map((entry) => [entry.event.data.revision, entry.undo?.kind ?? null, entry.cutStep?.reason ?? null])).toEqual([[3, "cut-undo", null], [2, null, "earlier"], [1, null, "not-kept"]]);

    // The agent's own step is offered to it too.
    expect((await page(token))[2]).toMatchObject({ undo: { kind: "cut-undo" }, cutStep: null });

    // Asked as the journal offers it: the same step back as the cut's own route takes, the same line.
    const offered = before[2]!.undo;
    const taken = answered(await ask(offered.method, operatorKey, offered.path, offered.body));
    expect(taken.cut.revision).toBe(4);
    expect(clips(taken.cut)).toEqual(["a", "b"]);
    expect(taken.history.redo[0]).toMatchObject({ revision: 3, by: "agent" });
    const after = await page();
    expect(after.map(({ change, revision }) => [change, revision])).toEqual([["edit", 1], ["edit", 2], ["edit", 3], ["undo", 4]]);
    // The step taken back says so; the step before it is the last now, at the cut's new revision; the undo is no step.
    expect(after[2]).toMatchObject({ undo: null, cutStep: { reason: "taken-back", last: 2, takenBackBy: "person" } });
    // What is the last step now is a person's: not offered to the agent, and why; by the film's journal too.
    const agents = await page(token);
    expect(agents[1]).toMatchObject({ revision: 2, undo: null, cutStep: { reason: "persons", last: 2 } });
    expect(agents[2]).toMatchObject({ undo: null, cutStep: { reason: "taken-back", takenBackBy: "person" } });
    const filmAgents = await ask("GET", token, "/api/films/tide/journal?limit=200");
    expect(validateJournalAnswer("FilmJournal", filmAgents.body)).toEqual([]);
    expect((filmAgents.body.entries as any[]).filter((entry) => entry.event.type === "cut-changed" && entry.undo).map((entry) => entry.unit)).not.toContain("tide/010-shore/030-lamp");
    expect(after[1]).toMatchObject({ undo: { kind: "cut-undo", path: `${cut}/undo`, body: { expectedRevision: 4 } }, cutStep: null });
    expect(after[3]).toMatchObject({ undo: null, cutStep: { reason: "not-a-step", last: 2 } });
    // An offer read before the cut moved on is refused, as any undo of the cut is.
    refused(await ask(offered.method, operatorKey, offered.path, offered.body), 409, "revision-conflict");
    // A cut changed outside the tools: the journal offers no step until that is settled.
    writeFileSync(join(unitDir(root, lamp), "artifacts", "cut.json"), JSON.stringify({ ...taken.cut, markers: [{ id: "m", at: 1 }] }));
    expect((await page())[1]).toMatchObject({ undo: null, cutStep: { reason: "changed-outside" } });
  });

  /** A shot of its own, with the cut's address, its history's folder, and the level's. */
  const shotOf = (slug: string) => {
    createShot(root, { film: "tide", scene: "010-shore", slug, title: slug, source: "generated" });
    const ref = shotUnit("tide", "010-shore", slug);
    return { ref, cut: `/api/films/tide/units/010-shore/${slug}/cut`, level: `/api/channels/tide/series/010-shore/episodes/${slug}`, kept: join(unitDir(root, ref), ".cut", "history") };
  };

  it("gives the agent back its own steps, an assembly it asked for among them, and never a clip a person took out", async () => {
    const { ref, cut } = shotOf("040-rain");
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 0, ops: [clip("a", 0), clip("b", 24)] })); // 1
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 1, ops: [{ op: "remove-clip", clip: "b" }] })); // 2
    refused(await ask("POST", token, `${cut}/undo`, { expectedRevision: 2 }), 403, "operator");
    expect(clips(answered(await ask("GET", token, cut)).cut)).toEqual(["a"]);
    answered(await ask("PUT", token, cut, { expectedRevision: 2, ops: [clip("c", 48)] })); // 3
    expect(clips(answered(await ask("POST", token, `${cut}/undo`, { expectedRevision: 3 })).cut)).toEqual(["a"]);
    expect(clips(answered(await ask("POST", token, `${cut}/redo`, { expectedRevision: 4 })).cut)).toEqual(["a", "c"]);
    // Taken back by a person, it is not the agent's to do again.
    answered(await ask("POST", operatorKey, `${cut}/undo`, { expectedRevision: 5 }));
    refused(await ask("POST", token, `${cut}/redo`, { expectedRevision: 6 }), 403, "operator");
    expect(clips(answered(await ask("GET", token, cut)).cut)).toEqual(["a"]);
    // An assembly is whose key asked for it. The media need not be there for its step to be told apart.
    const scene = "/api/films/tide/units/010-shore/_/cut";
    const made = async (key: string) => {
      const view = answered(await ask("GET", token, scene));
      const res = await ask("POST", key, `${scene}/assemble`, { expectedRevision: view.cut?.revision ?? 0 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(validateFilmCut("CutAssembled", res.body)).toEqual([]);
      return res.body;
    };
    await made(operatorKey); // the scene's first cut
    createShot(root, { film: "tide", scene: "010-shore", slug: "045-wind", title: "Wind", source: "generated" });
    const byPerson = await made(operatorKey);
    expect(byPerson.history.undo[0]).toMatchObject({ by: "assemble", askedBy: "person" });
    refused(await ask("POST", token, `${scene}/undo`, { expectedRevision: byPerson.cut.revision }), 403, "operator");
    const byAgent = await made(token);
    expect(byAgent.history.undo[0]).toMatchObject({ by: "assemble", askedBy: "agent" });
    answered(await ask("POST", token, `${scene}/undo`, { expectedRevision: byAgent.cut.revision }));
    expect(readFileSync(join(unitDir(root, ref), "journal", "events.jsonl"), "utf-8")).toContain('"undo"');
  });

  it.each([["a shot", "shot.yaml"], ["an episode", "episode.yaml"]])("takes back and does again what is in the cut alone: the agent's steps leave the own record of %s as it was, and its journal with every line it had", async (_what, record) => {
    const EPISODE = { channel: "harbour", series: "010-pier", episode: "010-dawn" };
    const ofEpisode = () => {
      mkdirSync(episodePath(root, EPISODE.channel, EPISODE.series, EPISODE.episode), { recursive: true });
      writeFileSync(join(episodePath(root, EPISODE.channel, EPISODE.series, EPISODE.episode), record), "title: Dawn\n");
      return { ref: EPISODE, cut: "/api/channels/harbour/series/010-pier/episodes/010-dawn/cut" };
    };
    const { ref, cut } = record === "shot.yaml" ? shotOf("044-gale") : ofEpisode();
    const dir = episodePath(root, ref.channel, ref.series, ref.episode);
    const journal = () => readFileSync(join(dir, "journal", "events.jsonl"), "utf-8");
    // All there is in the shot, but what the cut is kept in and what its steps are said in.
    const others = () => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)).filter((file) => !/\/(artifacts|\.cut|journal)\//.test(file.slice(dir.length))).map((file) => [file.slice(dir.length), readFileSync(file, "utf-8")]));
    answered(await ask("PUT", token, cut, { expectedRevision: 0, ops: [clip("a", 0)] })); // 1
    answered(await ask("PUT", token, cut, { expectedRevision: 1, ops: [clip("b", 24)] })); // 2
    writeFileSync(join(dir, "journal", "events.jsonl"), `${JSON.stringify({ type: "stage-claimed", stage: "cut", data: {} })}\n`, { flag: "a" });
    const was = others();
    expect(Object.keys(was)).toContain(`/${record}`);
    for (const [i, way] of (["undo", "redo", "undo"] as const).entries()) {
      const before = journal();
      answered(await ask("POST", token, `${cut}/${way}`, { expectedRevision: i + 2 }));
      expect(others(), way).toEqual(was);
      expect(journal().startsWith(before), way).toBe(true);
    }
  });

  it("leaves a step of the agent's that a person took back to the person, and says the same change made anew as a new edit", async () => {
    const { ref, cut } = shotOf("042-hail");
    const lines = () => readFileSync(join(unitDir(root, ref), "journal", "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line))
      .filter((line) => line.type === "cut-changed").map(({ data }) => [data.change, data.revision, data.origin, data.step ?? null]);
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 0, ops: [clip("a", 0)] })); // 1
    answered(await ask("PUT", token, cut, { expectedRevision: 1, ops: [clip("b", 24)] })); // 2: the agent
    answered(await ask("POST", operatorKey, `${cut}/undo`, { expectedRevision: 2 })); // 3: a person takes it back
    refused(await ask("POST", token, `${cut}/redo`, { expectedRevision: 3 }), 403, "operator");

    // The same change made anew is an edit of the agent's: the step taken back is gone from what can be done again.
    const anew = answered(await ask("PUT", token, cut, { expectedRevision: 3, ops: [clip("b", 24)] })); // 4
    expect(anew.history).toMatchObject({ undo: [{ revision: 4, by: "agent" }], redo: [] });
    refused(await ask("POST", token, `${cut}/redo`, { expectedRevision: 4 }), 409, "nothing-to-redo");
    refused(await ask("POST", operatorKey, `${cut}/redo`, { expectedRevision: 4 }), 409, "nothing-to-redo");
    // The journal names it so, after the person's undo, and a person takes it back again.
    expect(lines()).toEqual([["edit", 1, "human", null], ["edit", 2, "agent", null], ["undo", 3, "human", { revision: 2, by: "agent" }], ["edit", 4, "agent", null]]);
    expect(clips(answered(await ask("POST", operatorKey, `${cut}/undo`, { expectedRevision: 4 })).cut)).toEqual(["a"]); // 5
    refused(await ask("POST", token, `${cut}/redo`, { expectedRevision: 5 }), 403, "operator");

    // Done again by the person, the step is the agent's own again: to take back, and then to do again.
    expect(clips(answered(await ask("POST", operatorKey, `${cut}/redo`, { expectedRevision: 5 })).cut)).toEqual(["a", "b"]); // 6
    expect(clips(answered(await ask("POST", token, `${cut}/undo`, { expectedRevision: 6 })).cut)).toEqual(["a"]); // 7
    expect(clips(answered(await ask("POST", token, `${cut}/redo`, { expectedRevision: 7 })).cut)).toEqual(["a", "b"]); // 8
  });

  it("keeps the cuts it can go back to where no route of files writes, by either key", async () => {
    const { cut, level, kept } = shotOf("050-fog");
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 0, ops: [clip("a", 0)] }));
    answered(await ask("PUT", token, cut, { expectedRevision: 1, ops: [clip("b", 24)] }));
    answered(await ask("POST", operatorKey, `${cut}/undo`, { expectedRevision: 2 }));
    const files = () => Object.fromEntries(readdirSync(kept).sort().map((name) => [name, readFileSync(join(kept, name), "utf-8")]));
    const before = files();
    expect(Object.keys(before)).toEqual(["1.json", "2.json", "index.json"]);
    writeFileSync(join(kept, "..", "..", "mine.json"), "{}");
    for (const key of [token, operatorKey]) {
      for (const [what, res] of [
        ["a state written", await ask("PUT", key, `${level}/file/.cut/history/1.json`, { content: "{}" })],
        ["the steps written", await ask("PUT", key, `${level}/file/.cut/history/index.json`, { content: "{}" })],
        ["from the film's level", await ask("PUT", key, `/api/channels/tide/file/scenes/010-shore/shots/050-fog/.cut/history/1.json`, { content: "{}" })],
        ["one made", await ask("POST", key, `${level}/files`, { path: ".cut/history/9.json", content: "{}" })],
        ["one moved in", await ask("POST", key, `${level}/move`, { from: "mine.json", to: ".cut/history/9.json" })],
        ["one moved away", await ask("POST", key, `${level}/move`, { from: ".cut/history/1.json", to: "1.json" })],
        ["the folder moved away", await ask("POST", key, `${level}/move`, { from: ".cut", to: "cut-was" })],
        ["one deleted", await ask("DELETE", key, `${level}/files?path=.cut/history/1.json`)],
        ["the folder deleted", await ask("DELETE", key, `${level}/files?path=.cut/history&recursive=true`)],
      ] as const) {
        expect([res.status, res.body.error, res.body.details?.record], `${what}: ${JSON.stringify(res.body)}`).toEqual([403, "ENGINE_RECORD", "cut-history"]);
      }
    }
    expect(files()).toEqual(before);
    expect(clips(answered(await ask("POST", operatorKey, `${cut}/redo`, { expectedRevision: 3 })).cut)).toEqual(["a", "b"]);
  });

  it("offers what can be done and says what cannot, in an answer of its schema, when what was kept is damaged", async () => {
    const { cut, kept } = shotOf("060-dusk");
    for (const [i, id] of ["a", "b", "c"].entries()) answered(await ask("PUT", operatorKey, cut, { expectedRevision: i, ops: [clip(id, i * 24)] }));
    const file = join(kept, "index.json");
    const index = JSON.parse(readFileSync(file, "utf-8"));
    // A cut that was kept is another now.
    const state = join(kept, `${index.undo[1].before.state}.json`);
    const text = readFileSync(state, "utf-8");
    writeFileSync(state, text.replace('"duration":24', '"duration":12'));
    const view = answered(await ask("GET", token, cut));
    expect(view.history.undo).toEqual([]);
    expect(view.history.damaged).toMatch(/^the step that made revision 3 cannot be taken back, nor any before it: /);
    refused(await ask("POST", operatorKey, `${cut}/undo`, { expectedRevision: 3 }), 409, "history-damaged");
    expect(answered(await ask("GET", token, cut)).cut).toEqual(view.cut);
    writeFileSync(state, text);
    expect(answered(await ask("GET", operatorKey, cut)).history.undo).toHaveLength(2);
    // A step of the list is no step, then the list is none.
    delete index.undo[0].change.tracks;
    writeFileSync(file, JSON.stringify(index));
    expect(answered(await ask("GET", operatorKey, cut)).history).toMatchObject({ undo: [{ revision: 3 }], damaged: expect.any(String) });
    writeFileSync(file, "[]");
    expect(answered(await ask("GET", token, cut)).history).toMatchObject({ undo: [], redo: [], damaged: expect.any(String) });
    // The next edit is written, starts the history again and says so.
    const next = answered(await ask("PUT", token, cut, { expectedRevision: 3, ops: [clip("d", 72)] }));
    expect(next.historyNotKept).toMatch(/^the cut's history was damaged, and goes on from here: /);
    expect(next.history).toEqual({ undo: [expect.objectContaining({ revision: 4, by: "agent" })], redo: [] });
    expect(answered(await ask("GET", token, cut))).not.toHaveProperty("historyNotKept");
  });

  it("says in the answer that a step could not be kept, and writes the cut all the same", async () => {
    const { cut, kept } = shotOf("070-night");
    answered(await ask("PUT", operatorKey, cut, { expectedRevision: 0, ops: [clip("a", 0)] }));
    rmSync(kept, { recursive: true });
    writeFileSync(kept, "a file where the folder goes");
    for (const [i, key] of [token, operatorKey].entries()) {
      const written = answered(await ask("PUT", key, cut, { expectedRevision: i + 1, ops: [clip(`b${i}`, 24 * (i + 1))] }));
      expect(written.cut.revision).toBe(i + 2);
      expect(written.historyNotKept).toBe("the cut stands as it was written, but its history could not be: this step cannot be taken back by itself (a link, or a file, stands where its folder goes (.cut/history))");
    }
    rmSync(kept);
  });

  it("counts in the unit's space the cuts it can go back to, as what nothing makes again and nobody frees", async () => {
    const { cut, level, kept } = shotOf("080-dawn");
    for (const [i, id] of ["a", "b", "c"].entries()) answered(await ask("PUT", operatorKey, cut, { expectedRevision: i, ops: [clip(id, i * 24)] }));
    const bytes = readdirSync(kept).reduce((sum, name) => sum + readFileSync(join(kept, name)).length, 0);
    const space = (await ask("GET", token, `${level}/space`)).body;
    expect(validateUnitSpace("UnitSpace", space)).toEqual([]);
    expect(space.cutHistory).toMatchObject({ files: 4, bytes, again: { possible: false, how: expect.stringMatching(/no edit of these cuts can be undone/) } });
    expect(space.bytes).toBeGreaterThanOrEqual(bytes);
    expect(space.strays).toEqual([]);
    const pieces = space.notMeasured.find((one: any) => one.what === "cutPieces").why;
    expect(pieces).toMatch(/\.cut\/history\/ is what an undo puts back/);
    // Of a scene, with its shots'.
    expect((await ask("GET", token, "/api/channels/tide/series/010-shore/episodes/_/space")).body.cutHistory.bytes).toBeGreaterThan(bytes);
    const freed = await ask("POST", operatorKey, `${level}/space/free`, { dryRun: false, olderThanDays: 1, keepLast: 1, previews: true, mediaIndex: true, proxies: true });
    expect(freed.status, JSON.stringify(freed.body)).toBe(200);
    expect(answered(await ask("GET", operatorKey, cut)).history.undo).toHaveLength(2);
    expect((await ask("POST", operatorKey, `${level}/space/free`, { dryRun: true, cutHistory: true })).status).toBe(400);
  });

  it("answers a unit with no cut with an empty history, and no step to take", async () => {
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
    const sea = "/api/films/tide/units/010-shore/020-sea/cut";
    expect(answered(await ask("GET", token, sea)).history).toEqual({ undo: [], redo: [] });
    refused(await ask("POST", operatorKey, `${sea}/undo`, { expectedRevision: 0 }), 409, "nothing-to-undo");
    refused(await ask("POST", operatorKey, `${sea}/redo`, { expectedRevision: 0 }), 409, "nothing-to-redo");
  });
});

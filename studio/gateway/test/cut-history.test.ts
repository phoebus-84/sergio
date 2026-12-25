// ---------------------------------------------------------------------------
// A cut's history through the gateway (ADR-0112)
// ---------------------------------------------------------------------------
// `POST …/cut/undo` takes back the last step of a unit's cut, whoever made
// it, and `POST …/cut/redo` does it again: each a new revision, by the
// credential that asked, journaled and said on the stream as any write is.
// `GET …/cut` says what can be taken back and done again. Through a started
// gateway, so that the credential is the auth middleware's.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot, editCut, journalCutChange, shotUnit, unitDir } from "@studio/film";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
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
    expect(edited.history.undo.map((step: any) => [step.revision, step.by])).toEqual([[3, "agent"], [2, "person"]]);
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

    // Done again: the agent may, of what touches nothing locked.
    expect(clips(answered(await ask("POST", token, `${CUT}/redo`, { expectedRevision: 5 })).cut)).toEqual(["a", "b"]);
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
      ["redo", 6, 5, "agent", "gateway", { revision: 2, by: "person" }],
      ["redo", 7, 6, "human", "human", { revision: 3, by: "agent" }],
    ]);
    // The stream: as any write of the cut.
    expect(events.filter((event) => event.type === "cut.changed" && event.data.by !== "file").map((event) => [event.data.change, event.data.revision, event.data.by])).toEqual([
      ["edit", 1, "human"], ["edit", 2, "human"], ["edit", 3, "agent"], ["undo", 4, "human"], ["undo", 5, "human"], ["redo", 6, "agent"], ["redo", 7, "human"],
    ]);
  });

  it("refuses a step on a cut that moved on, a body it does not take, and the agent a step over a person's lock; nothing is written", async () => {
    refused(await ask("POST", operatorKey, `${CUT}/undo`, { expectedRevision: 3 }), 409, "revision-conflict");
    refused(await ask("POST", operatorKey, `${CUT}/undo`, {}), 400, "bad-input");
    refused(await ask("POST", operatorKey, `${CUT}/redo`, { expectedRevision: 7, cut: {} }), 400, "bad-input");
    refused(await ask("POST", operatorKey, "/api/films/tide/units/010-shore/nowhere/cut/undo", { expectedRevision: 0 }), 404, "no-unit");
    // A person locks a clip: the step that set the lock is a person's to take back.
    answered(await ask("PUT", operatorKey, CUT, { expectedRevision: 7, ops: [{ op: "set-clip", clip: "b", set: { locked: true } }] })); // 8
    refused(await ask("POST", token, `${CUT}/undo`, { expectedRevision: 8 }), 400, "bad-edit");
    const still = answered(await ask("GET", token, CUT));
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
    const page = async () => {
      const res = await ask("GET", token, "/api/channels/tide/series/010-shore/episodes/030-lamp/journal");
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
    const film = await ask("GET", token, "/api/films/tide/journal?limit=200");
    expect(validateJournalAnswer("FilmJournal", film.body)).toEqual([]);
    const lampEntries = (film.body.entries as any[]).filter((entry) => entry.unit === "tide/010-shore/030-lamp" && entry.event.type === "cut-changed");
    expect(lampEntries.map((entry) => [entry.event.data.revision, entry.undo?.kind ?? null, entry.cutStep?.reason ?? null])).toEqual([[3, "cut-undo", null], [2, null, "earlier"], [1, null, "not-kept"]]);

    // Asked as the journal offers it: the same step back as the cut's own route takes, the same line.
    const offered = before[2]!.undo;
    const taken = answered(await ask(offered.method, operatorKey, offered.path, offered.body));
    expect(taken.cut.revision).toBe(4);
    expect(clips(taken.cut)).toEqual(["a", "b"]);
    expect(taken.history.redo[0]).toMatchObject({ revision: 3, by: "agent" });
    const after = await page();
    expect(after.map(({ change, revision }) => [change, revision])).toEqual([["edit", 1], ["edit", 2], ["edit", 3], ["undo", 4]]);
    // The step taken back says so; the step before it is the last now, at the cut's new revision; the undo is no step.
    expect(after[2]).toMatchObject({ undo: null, cutStep: { reason: "taken-back", last: 2 } });
    expect(after[1]).toMatchObject({ undo: { kind: "cut-undo", path: `${cut}/undo`, body: { expectedRevision: 4 } }, cutStep: null });
    expect(after[3]).toMatchObject({ undo: null, cutStep: { reason: "not-a-step", last: 2 } });
    // An offer read before the cut moved on is refused, as any undo of the cut is.
    refused(await ask(offered.method, operatorKey, offered.path, offered.body), 409, "revision-conflict");
    // A cut changed outside the tools: the journal offers no step until that is settled.
    writeFileSync(join(unitDir(root, lamp), "artifacts", "cut.json"), JSON.stringify({ ...taken.cut, markers: [{ id: "m", at: 1 }] }));
    expect((await page())[1]).toMatchObject({ undo: null, cutStep: { reason: "changed-outside" } });
  });

  it("answers a unit with no cut with an empty history, and no step to take", async () => {
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
    const sea = "/api/films/tide/units/010-shore/020-sea/cut";
    expect(answered(await ask("GET", token, sea)).history).toEqual({ undo: [], redo: [] });
    refused(await ask("POST", operatorKey, `${sea}/undo`, { expectedRevision: 0 }), 409, "nothing-to-undo");
    refused(await ask("POST", operatorKey, `${sea}/redo`, { expectedRevision: 0 }), 409, "nothing-to-redo");
  });
});

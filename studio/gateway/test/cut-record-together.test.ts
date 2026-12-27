// ---------------------------------------------------------------------------
// A cut written by a file route and its record stand or fall together (ADR-0073)
// ---------------------------------------------------------------------------
// The record of a cut (artifacts/cut-record.json) says which bytes the studio
// stored, and whose they were. Whatever route puts a cut in its file asks for
// the record first: refused, nothing is written. Where the record cannot be
// written after, what was there is back and the answer is a 500; and no answer
// says that a cut was written of which there is no record.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looks } from "@studio/contracts/src/doors.mjs";
import { createFilm, createScene, createShot, cutHistory, cutPath, editCut, readCut, readCutRecord, recordPath, shotUnit, undoCut } from "@studio/film";
import { movesBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

/** What happens between the cut put in its file and its record written, and as it is put back. */
const during = vi.hoisted(() => ({ put: null as null | (() => void), back: null as null | (() => void) }));
vi.mock("@studio/film", async (original) => {
  const real = await original<typeof import("@studio/film")>();
  return {
    ...real,
    putCutWithRecord: (...[root, ref, by, text, how, options]: Parameters<typeof real.putCutWithRecord>) => real.putCutWithRecord(root, ref, by, text, {
      ...how,
      put: () => { how.put(); during.put?.(); },
      back: () => { during.back?.(); how.back(); },
    }, options),
  };
});

const SHOT = shotUnit("tide", "010-shore", "010-sky");
const FILM = "/api/films/tide/units/010-shore/010-sky";
const LEVEL = "/api/channels/tide/series/010-shore/episodes/010-sky";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let moves: ReturnType<typeof movesBeside>;
let top: string;
let root: string;
let person = "";
let text = "";
const dir = () => join(root, "tide/scenes/010-shore/shots/010-sky");
const cut = () => cutPath(root, SHOT);
const record = () => recordPath(root, SHOT);

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  moves = movesBeside(() => root);
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-cut-together-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "silent";
  gateway = await createGateway(config, "the-agent");
  await gateway.app.ready();
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
}, 60_000);
afterAll(async () => {
  await gateway?.app.close();
  moves?.end();
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

/** The cut as it is, with the clip a person locked, or the one nobody did, made otherwise. */
const changed = (clip: "held" | "free", duration: number, from = readFileSync(cut(), "utf-8")) => {
  const doc = JSON.parse(from);
  doc.tracks[0].clips.find((each: { id: string }) => each.id === clip).duration = duration;
  return `${JSON.stringify(doc, null, 2)}\n`;
};
beforeEach(() => {
  Object.assign(during, { put: null, back: null });
  moves.left = 0;
  moves.when = () => true;
  for (const each of readdirSync(root)) rmSync(join(root, each), { recursive: true });
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  editCut(root, SHOT, [
    { op: "add-clip", track: "v1", clip: { id: "held", source: { color: "#101820" }, duration: 24, locked: true } },
    { op: "add-clip", track: "v1", clip: { id: "free", source: { color: "#203050" }, duration: 24 } },
  ], { editor: "person" });
  text = readFileSync(cut(), "utf-8");
});

type Method = "PUT" | "POST" | "DELETE";
const STEP = "01JGMAKESTEP00000000000001";
const ask = (method: Method, url: string, payload?: object, by = person, headers: Record<string, string> = {}) =>
  gateway.app.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${by}`, ...headers } });
const upload = (files: [string, string][], by = person) => {
  const boundary = "----cut";
  const parts = files.map(([name, said]) => `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n${said}\r\n`);
  return gateway.app.inject({
    method: "POST", url: `${LEVEL}/upload`,
    headers: { authorization: `Bearer ${by}`, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: `--${boundary}\r\nContent-Disposition: form-data; name="dir"\r\n\r\nartifacts\r\n${parts.join("")}--${boundary}--\r\n`,
  });
};

/** Each way a route puts a cut in its file: what makes it ready, and the asking, of a cut whose clip `held` or `free` is otherwise. */
const WAYS: [what: string, ready: (clip: "held" | "free") => Promise<void> | void, go: (by?: string) => ReturnType<typeof ask>, status: number][] = [];
let next = "";
const say = (clip: "held" | "free") => { next = changed(clip, 11, text); };
WAYS.push(
  ["a text written", say, (by) => ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: next }, by), 200],
  ["a text written from the film's level", say, (by) => ask("PUT", "/api/channels/tide/files", { path: "scenes/010-shore/shots/010-sky/artifacts/cut.json", content: next }, by), 200],
  ["a text saved by the editor's route", say, (by) => ask("PUT", `${LEVEL}/file/artifacts/cut.json`, { content: next }, by), 200],
  ["a cut made", (clip) => { say(clip); rmSync(cut()); }, (by) => ask("POST", `${LEVEL}/files`, { path: "artifacts/cut.json", content: next }, by), 201],
  ["a cut uploaded", say, (by) => upload([["cut.json", next]], by), 201],
  ["a cut moved in", (clip) => { say(clip); rmSync(cut()); writeFileSync(join(dir(), "next.json"), next); }, (by) => ask("POST", `${LEVEL}/move`, { from: "next.json", to: "artifacts/cut.json" }, by), 200],
  ["a cut that comes with its folder", (clip) => {
    say(clip);
    renameSync(join(dir(), "artifacts"), join(dir(), "kept"));
    writeFileSync(join(dir(), "kept/cut.json"), next);
  }, (by) => ask("POST", `${LEVEL}/move`, { from: "kept", to: "artifacts" }, by), 200],
  ["a cut restored", async (clip) => {
    say(clip);
    const earlier = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: next });
    const back = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: text });
    expect([earlier.statusCode, back.statusCode]).toEqual([200, 200]);
    next = JSON.stringify({ id: back.json().previousRevision });
  }, (by) => ask("POST", `${LEVEL}/revisions/restore`, { path: "artifacts/cut.json", id: JSON.parse(next).id }, by), 200],
  ["a cut that a link leads to, written by its own name", (clip) => {
    say(clip);
    renameSync(cut(), join(dir(), "artifacts/first.json"));
    symlinkSync("first.json", cut());
  }, (by) => ask("PUT", `${LEVEL}/files`, { path: "artifacts/first.json", content: next }, by), 200],
  ["a step undone", async (clip) => {
    say(clip);
    writeFileSync(cut(), next);
    expect((await ask("POST", `${FILM}/cut/accept`)).statusCode).toBe(200);
    expect((await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: text }, person, { "x-correlation-id": STEP })).statusCode).toBe(200);
  }, () => ask("POST", `${LEVEL}/generations/undo`, { step: STEP }), 200],
);

/** Every file of the shot but the engine's journal and what it keeps: with what each says. */
const files = (at = dir(), all: Record<string, string> = {}) => {
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    if (["journal", ".revisions", ".requests"].includes(entry.name)) continue;
    if (entry.isDirectory()) files(join(at, entry.name), all);
    else all[join(at, entry.name).slice(dir().length + 1)] = readFileSync(join(at, entry.name), "utf-8");
  }
  return all;
};

describe.each(WAYS)("%s", (what, ready, go, status) => {
  // Against a lock, a person says it by writing the cut: a folder moved writes none (below).
  const mine = what === "a cut that comes with its folder" ? "free" : "held";
  it("has its record, by who asked", async () => {
    await ready(mine);
    const written = await go();
    expect(written.statusCode, written.body).toBe(status);
    const now = readCut(root, SHOT);
    expect([now.outside, readCutRecord(root, SHOT)?.hash, readCutRecord(root, SHOT)?.by]).toEqual([null, now.hash, "person"]);
    // And its step in the cut's history, by the same (ADR-0112).
    expect(cutHistory(root, SHOT).undo[0]).toMatchObject({ by: "person", change: { clips: { changed: 1 } } });
  });

  it("is not written where its record cannot be: what was there is back, and the answer says so", async () => {
    await ready(mine);
    const before = files();
    const history = cutHistory(root, SHOT);
    during.put = () => {
      // What the disk says of a record it has no place for.
      rmSync(record(), { force: true });
      mkdirSync(join(record(), "in the way"), { recursive: true });
    };
    during.back = () => { rmSync(record(), { recursive: true }); if (before["artifacts/cut-record.json"]) writeFileSync(record(), before["artifacts/cut-record.json"]); };
    const refused = await go();
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([500, "INTERNAL"]);
    expect(refused.json().message).toMatch(/was not written: the engine's record of it could not be, and what was there is back/);
    expect(refused.body).not.toContain(root);
    if (what !== "a cut that comes with its folder") expect(files()).toEqual(before);
    expect(cutHistory(root, SHOT)).toEqual(history);
    Object.assign(during, { put: null, back: null });
  });

  it("is said to be written, with no record, where what was there could not be put back either", async () => {
    await ready(mine);
    during.put = () => { rmSync(record(), { force: true, recursive: true }); mkdirSync(join(record(), "in the way"), { recursive: true }); };
    during.back = () => { throw new Error("EIO"); };
    const refused = await go();
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([500, "INTERNAL"]);
    expect(refused.json().message).toMatch(what === "a step undone" ? /could not be put back whole: artifacts\/cut\.json/ : /was written, and the engine's record of it was not/);
  });

  if (what !== "a step undone") {
    it("is refused before it is written where the record is not the asker's to write, or the library cannot be looked at", async () => {
      await ready("free");
      const before = files();
      const same = () => expect(files()).toEqual(before);
      // Its record is read as a person's settings, by a link.
      mkdirSync(join(root, "harbour/series/kept"), { recursive: true });
      symlinkSync(record(), join(root, "harbour/series/kept/settings.yaml"));
      const refused = await go("the-agent");
      expect(refused.statusCode, refused.body).toBe(403);
      same();
      rmSync(join(root, "harbour"), { recursive: true });
      // What is moved in the library is not known.
      rmSync(join(root, ".locks/moves"), { force: true });
      mkdirSync(join(root, ".locks/moves"), { recursive: true });
      const unknown = await go("the-agent");
      expect([unknown.statusCode, unknown.json().error, unknown.json().retryable], unknown.body).toEqual([409, "FILE_BUSY", true]);
      same();
      rmSync(join(root, ".locks/moves"), { recursive: true });
      // A folder that holds the record is no agent's to move, whatever is asked beside it.
      if (what === "a cut that comes with its folder") return;
      const written = await go("the-agent");
      expect(written.statusCode, written.body).toBe(status);
      expect(readCut(root, SHOT).outside).toBeNull();
    });
  }
});

it("a cut that comes with its folder, and went against a lock while it was away, is held whoever moves the folder, until a person keeps it", async () => {
  const [, ready, go] = WAYS.find(([what]) => what === "a cut that comes with its folder")!;
  await ready("held");
  expect((await go()).statusCode).toBe(200);
  expect(readCut(root, SHOT).outside).toMatchObject({ held: true, touched: ['clip "held"'] });
  expect((await ask("POST", `${FILM}/cut/accept`)).statusCode).toBe(200);
  expect(readCut(root, SHOT).outside).toBeNull();
});

it("a write and its record are made under the cut's lock: whoever edits the cut comes before both, or after both", async () => {
  let refused = "";
  during.put = () => {
    try {
      editCut(root, SHOT, [{ op: "set-clip", clip: "free", set: { duration: 7 } }], { editor: "agent", waitMs: 0 });
    } catch (error) { refused = (error as { code: string }).code; }
  };
  const written = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: changed("held", 11) });
  expect([written.statusCode, refused], written.body).toEqual([200, "cut-busy"]);
  during.put = null;
  // And after both, the agent's edit is not held for the person's.
  editCut(root, SHOT, [{ op: "set-clip", clip: "free", set: { duration: 7 } }], { editor: "agent" });
  expect(readCut(root, SHOT).outside).toBeNull();
});

it("only what a person wrote is accepted as theirs: what the agent puts in the file before the record is written is a change like any other", async () => {
  const theirs = changed("free", 30);
  const agents = changed("held", 5);
  during.put = () => writeFileSync(cut(), agents);
  const written = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: theirs });
  expect(written.statusCode, written.body).toBe(200);
  expect(readFileSync(cut(), "utf-8")).toBe(agents);
  expect(readCutRecord(root, SHOT)).toMatchObject({ by: "person", cut: JSON.parse(theirs) });
  expect(readCut(root, SHOT).outside).toMatchObject({ held: true, touched: ['clip "held"'] });
});

it("of several files uploaded, the answer says which was written before the cut whose record was not", async () => {
  during.put = () => { rmSync(record(), { force: true, recursive: true }); mkdirSync(join(record(), "in the way"), { recursive: true }); };
  const refused = await upload([["notes.json", "{}"], ["cut.json", changed("held", 11)]]);
  expect(refused.json(), refused.body).toMatchObject({ error: "INTERNAL", details: { path: "artifacts/cut.json", written: ["artifacts/notes.json"] } });
  expect([readFileSync(join(dir(), "artifacts/notes.json"), "utf-8"), readFileSync(cut(), "utf-8")]).toEqual(["{}", text]);
});

it("the cut's own route writes no cut whose record it cannot write", async () => {
  rmSync(record());
  mkdirSync(join(record(), "in the way"), { recursive: true });
  const refused = await ask("PUT", `${FILM}/cut`, { expectedRevision: 1, ops: [{ op: "set-clip", clip: "free", set: { duration: 7 } }] });
  expect(refused.statusCode, refused.body).toBe(500);
  expect(readFileSync(cut(), "utf-8")).toBe(text);
});

it("a file of that name in a series' episode is a file like another: written, and nothing recorded", async () => {
  expect((await ask("POST", "/api/channels", { slug: "harbour", title: "H" })).statusCode).toBe(201);
  expect((await ask("POST", "/api/channels/harbour/series", { slug: "boats", title: "B" })).statusCode).toBe(201);
  expect((await ask("POST", "/api/channels/harbour/series/boats/episodes", { slug: "one", title: "O" })).statusCode).toBe(201);
  for (const by of [person, "the-agent"]) {
    const written = await ask("PUT", "/api/channels/harbour/series/boats/episodes/one/files", { path: "artifacts/cut.json", content: `{"by":"${by.length}"}` }, by);
    expect(written.statusCode, written.body).toBe(200);
  }
  expect(existsSync(join(root, "harbour/series/boats/episodes/one/artifacts/cut-record.json"))).toBe(false);
});

it("a look that is never the same twice refuses the agent's cut, and nothing is written", async () => {
  const most = looks.most;
  looks.most = 3;
  moves.left = Infinity;
  try {
    const refused = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: changed("free", 30) }, "the-agent");
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([409, "FILE_BUSY"]);
    expect(readFileSync(cut(), "utf-8")).toBe(text);
  } finally {
    looks.most = most;
  }
});

describe.each(["undo", "redo"] as const)("%s, a step of the cut taken back or done again", (way) => {
  const STEP_BY = [["person", () => person], ["agent", () => "the-agent"]] as const;
  /** A step of each to take: the agent's own, that anyone may; `redo`, taken back by the agent. */
  const ready = () => {
    editCut(root, SHOT, [{ op: "set-clip", clip: "free", set: { duration: 30 } }], { editor: "agent" });
    if (way === "redo") undoCut(root, SHOT, { by: "agent" });
  };
  const take = (by: string) => ask("POST", `${FILM}/cut/${way}`, { expectedRevision: readCut(root, SHOT).cut!.revision }, by);
  const journal = () => (existsSync(join(dir(), "journal/events.jsonl")) ? readFileSync(join(dir(), "journal/events.jsonl"), "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> }) : []);

  it.each(STEP_BY)("by the %s: the cut, its record by who asked, its history and one line of the journal", async (by, key) => {
    ready();
    const [before, lines] = [readCut(root, SHOT), journal().length];
    const taken = await take(key());
    expect(taken.statusCode, taken.body).toBe(200);
    const now = readCut(root, SHOT);
    expect([now.cut!.revision, now.outside, readCutRecord(root, SHOT)]).toMatchObject([before.cut!.revision + 1, null, { by, hash: now.hash, revision: now.cut!.revision }]);
    expect(cutHistory(root, SHOT)[way === "undo" ? "redo" : "undo"][0]).toMatchObject({ by: "agent" });
    expect(journal().slice(lines)).toMatchObject([{ type: "cut-changed", data: { change: way, revision: now.cut!.revision, step: { by: "agent" }, origin: by === "person" ? "human" : "agent" } }]);
  });

  it.each(STEP_BY)("asked for by the %s, is not made where the record cannot be written: the cut, the history and the journal are as they were", async (_by, key) => {
    ready();
    rmSync(record());
    mkdirSync(join(record(), "in the way"), { recursive: true });
    const [cutNow, history, lines] = [readFileSync(cut(), "utf-8"), cutHistory(root, SHOT), journal()];
    const refused = await take(key());
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([500, "INTERNAL"]);
    expect(refused.json().message).toMatch(/was not written: the engine's record of it could not be, and what was there is back/);
    expect([readFileSync(cut(), "utf-8"), cutHistory(root, SHOT), journal()]).toEqual([cutNow, history, lines]);
  });

  it("asked for by the agent, is refused before it is written where the record is not its to write", async () => {
    ready();
    mkdirSync(join(root, "harbour/series/kept"), { recursive: true });
    symlinkSync(record(), join(root, "harbour/series/kept/settings.yaml"));
    const [cutNow, recordNow, history, lines] = [readFileSync(cut(), "utf-8"), readFileSync(record(), "utf-8"), cutHistory(root, SHOT), journal()];
    const refused = await take("the-agent");
    expect(refused.statusCode, refused.body).toBe(403);
    expect([readFileSync(cut(), "utf-8"), readFileSync(record(), "utf-8"), cutHistory(root, SHOT), journal()]).toEqual([cutNow, recordNow, history, lines]);
  });

  it("asked for by the agent, is refused where the step is a person's", async () => {
    editCut(root, SHOT, [{ op: "set-clip", clip: "free", set: { duration: 30 } }], { editor: "person" });
    if (way === "redo") undoCut(root, SHOT, { by: "person" });
    const before = [readFileSync(cut(), "utf-8"), readFileSync(record(), "utf-8")];
    const refused = await take("the-agent");
    expect([refused.statusCode, refused.json().error], refused.body).toEqual([403, "operator"]);
    expect([readFileSync(cut(), "utf-8"), readFileSync(record(), "utf-8")]).toEqual(before);
  });
});

it("a history that cannot be written is said, and stops neither the cut nor its record", async () => {
  rmSync(join(dir(), ".cut"), { recursive: true });
  writeFileSync(join(dir(), ".cut"), "a file in the way");
  const written = await ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: changed("held", 11) });
  expect(written.statusCode, written.body).toBe(200);
  expect([readCut(root, SHOT).outside, readCutRecord(root, SHOT)?.by]).toEqual([null, "person"]);
  const edited = await ask("PUT", `${FILM}/cut`, { expectedRevision: 1, ops: [{ op: "set-clip", clip: "free", set: { duration: 7 } }] });
  expect([edited.statusCode, edited.json().outside, typeof edited.json().historyNotKept], edited.body).toEqual([200, null, "string"]);
});

it("each write of a cut is one step of its history and one line of the journal, in one order, whoever writes it and by whatever route", async () => {
  const lines = () => readFileSync(join(dir(), "journal/events.jsonl"), "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; actor: string; data: Record<string, unknown> });
  const from = existsSync(join(dir(), "journal/events.jsonl")) ? lines().length : 0;
  const revision = () => readCut(root, SHOT).cut!.revision;
  const does: [string, () => ReturnType<typeof ask>][] = [
    ["cut-changed edit human", () => ask("PUT", `${FILM}/cut`, { expectedRevision: revision(), ops: [{ op: "set-clip", clip: "free", set: { duration: 7 } }] })],
    ["file-changed written human", () => ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: changed("free", 9) })],
    ["cut-changed edit agent", () => ask("PUT", `${FILM}/cut`, { expectedRevision: revision(), ops: [{ op: "set-clip", clip: "free", set: { duration: 8 } }] }, "the-agent")],
    ["cut-changed undo agent", () => ask("POST", `${FILM}/cut/undo`, { expectedRevision: revision() }, "the-agent")],
    ["cut-changed redo agent", () => ask("POST", `${FILM}/cut/redo`, { expectedRevision: revision() }, "the-agent")],
    ["file-changed written agent", () => ask("PUT", `${LEVEL}/files`, { path: "artifacts/cut.json", content: changed("free", 13) }, "the-agent")],
  ];
  for (const [, go] of does) {
    const done = await go();
    expect(done.statusCode, done.body).toBe(200);
    expect(readCut(root, SHOT).outside).toBeNull();
  }
  expect(lines().slice(from).map(({ type, data }) => `${type} ${String(data.change)} ${String(data.origin)}`)).toEqual(does.map(([said]) => said));
  // An undo and a redo are the same step gone back and forth; the agent's whole file is nobody's own step.
  expect(cutHistory(root, SHOT).undo.map(({ by }) => by)).toEqual(["outside", "agent", "person", "person"]);
});

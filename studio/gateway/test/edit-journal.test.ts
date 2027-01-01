// ---------------------------------------------------------------------------
// What is edited through the gateway leaves a line in the unit's journal (#229)
// ---------------------------------------------------------------------------
// A cut written or assembled, a manifest or a control changed, a file
// written, made, moved, restored or deleted: each was a change a film's
// history could not show, since the journal said nothing of it, and who made
// it was a constant or nothing. Each now appends one line, held to its
// definition in journal-event.schema.json, with whose credential asked.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import journalSchema from "@studio/contracts/schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import { createFilm, createScene, createShot, readCut, shotUnit } from "@studio/film";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
ajv.addSchema(journalSchema);
const validate = ajv.getSchema(`${journalSchema.$id}#/$defs/JournalEvent`)!;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const OPERATOR = { "x-test-principal": "operator" };
const SHOT = "/api/films/tide/units/010-shore/010-sky";
const SHOT_LEVEL = "/api/channels/tide/series/010-shore/episodes/010-sky";

interface Line { id: string; type: string; actor: string; episodeRef: Record<string, string>; data: Record<string, unknown> }

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-edit-journal-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  await mkdir(join(root, "lessons", "series", "physics", "episodes", "tides"), { recursive: true });
  const bus = new EventBus();
  const events: GatewayEvent[] = [];
  bus.subscribe({ send: (event) => events.push(event), close: () => undefined, isAlive: () => true });
  const logs: string[] = [];
  const app: FastifyInstance = Fastify({ logger: { level: "warn", stream: { write: (line: string) => void logs.push(line) } } });
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerFilmRoutes(app, { root, bus });
  for (const [level, prefix] of [
    ["channel", "/api/channels/:channel"],
    ["series", "/api/channels/:channel/series/:series"],
    ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
  ] as const) registerWorkspaceFileRoutes(app, { root, level, prefix, bus });
  registerEditorRoutes(app, { root, bus });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  await app.ready();

  const folderOf = (unit: "film" | "scene" | "shot" | "episode") => ({
    film: join(root, "tide"),
    scene: join(root, "tide", "scenes", "010-shore"),
    shot: join(root, "tide", "scenes", "010-shore", "shots", "010-sky"),
    episode: join(root, "lessons", "series", "physics", "episodes", "tides"),
  })[unit];
  /** The unit's journal, each line held to its definition. */
  const journal = async (unit: "film" | "scene" | "shot" | "episode"): Promise<Line[]> => {
    const file = join(folderOf(unit), "journal", "events.jsonl");
    if (!existsSync(file)) return [];
    const lines = (await readFile(file, "utf-8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line);
    for (const line of lines) expect(validate(line), `${line.type}: ${JSON.stringify(validate.errors)}`).toBe(true);
    return lines;
  };
  const edits = async (unit: "film" | "scene" | "shot" | "episode") =>
    (await journal(unit)).filter((line) => ["cut-changed", "file-changed", "manifest-changed"].includes(line.type));
  return { app, root, events, journal, edits, folderOf, logs };
}

const clip = (id: string) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 24 } });

describe("an edit of the cut is journaled (#229)", () => {
  it("says an edit and an assembly, the revisions before and after, its clips and tracks, and whose credential", async () => {
    const { app, edits } = await gateway();
    const put = await app.inject({ method: "PUT", url: `${SHOT}/cut`, headers: OPERATOR, payload: { ops: [clip("a"), clip("b")], expectedRevision: 0 } });
    expect(put.statusCode, put.body).toBe(200);
    expect(await edits("shot")).toEqual([
      expect.objectContaining({
        type: "cut-changed", actor: "human", episodeRef: { channel: "tide", series: "010-shore", episode: "010-sky" },
        data: { change: "edit", revision: 1, previousRevision: 0, clips: 2, tracks: 2, origin: "human" },
      }),
    ]);

    const assembled = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/assemble", payload: {} });
    expect(assembled.statusCode, assembled.body).toBe(200);
    const [line] = await edits("scene");
    expect(line).toMatchObject({ type: "cut-changed", actor: "gateway", data: { change: "assemble", revision: 1, previousRevision: 0, tracks: expect.any(Number), origin: "agent" } });
    expect(line!.data.clips).toBeGreaterThan(0);
  });

  it("writes no line for an edit that was refused", async () => {
    const { app, edits } = await gateway();
    const stale = await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { ops: [clip("a")], expectedRevision: 3 } });
    expect(stale.statusCode).toBe(409);
    expect(await edits("shot")).toEqual([]);
  });

  it("keeps the cut written and answers as it would when its line cannot be appended", async () => {
    const { app, root, folderOf, logs } = await gateway();
    // A journal that is a folder: the append fails, the edit does not.
    await rm(join(folderOf("shot"), "journal", "events.jsonl"));
    await mkdir(join(folderOf("shot"), "journal", "events.jsonl"));
    const put = await app.inject({ method: "PUT", url: `${SHOT}/cut`, headers: OPERATOR, payload: { ops: [clip("a")], expectedRevision: 0 } });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().cut.revision).toBe(1);
    expect(readCut(root, shotUnit("tide", "010-shore", "010-sky")).cut?.revision).toBe(1);
    // Said in the log, not to the client.
    expect(logs.join("\n")).toMatch(/cut-changed of tide\/010-shore\/010-sky could not be appended to its journal: the change stands/);
  });
});

describe("a change of a unit's manifest or control is journaled (#229)", () => {
  it("names the keys whose value changed, and writes nothing when none did", async () => {
    const { app, edits } = await gateway();
    const set = await app.inject({ method: "PUT", url: "/api/films/tide/units/010-shore/_/manifest", headers: OPERATOR, payload: { set: { title: "The long shore", summary: "Waves." } } });
    expect(set.statusCode, set.body).toBe(200);
    expect(await edits("scene")).toEqual([
      expect.objectContaining({ type: "manifest-changed", actor: "human", data: { document: "manifest", keys: ["summary", "title"], origin: "human" } }),
    ]);
    // The same values again: nothing changed, nothing is said.
    await app.inject({ method: "PUT", url: "/api/films/tide/units/010-shore/_/manifest", payload: { set: { title: "The long shore" } } });
    expect(await edits("scene")).toHaveLength(1);

    const control = await app.inject({ method: "PUT", url: "/api/films/tide/units/_/_/control", payload: { shots: "film-shot-directed" } });
    expect(control.statusCode, control.body).toBe(200);
    expect(await edits("film")).toEqual([
      expect.objectContaining({ type: "manifest-changed", actor: "gateway", data: { document: "control", keys: ["shots"], origin: "agent" } }),
    ]);
    await app.inject({ method: "PUT", url: "/api/films/tide/units/_/_/control", payload: { shots: "film-shot-directed" } });
    expect(await edits("film")).toHaveLength(1);
  });
});

describe("a file changed through the gateway is journaled in the unit whose folder is the level (#229)", () => {
  it("says a write, with the earlier content's id a restore takes, a create, a move, a restore and a delete", async () => {
    const { app, edits } = await gateway();
    const at = (path: string) => `${SHOT_LEVEL}${path}`;
    const made = await app.inject({ method: "POST", url: at("/files"), headers: OPERATOR, payload: { path: "notes.md", content: "one\n" } });
    expect(made.statusCode, made.body).toBe(201);
    const written = await app.inject({ method: "PUT", url: at("/files"), payload: { path: "notes.md", content: "two\n", expectedRevision: made.json().revision } });
    expect(written.statusCode, written.body).toBe(200);
    const previous = written.json().previousRevision as string;
    const folder = await app.inject({ method: "POST", url: at("/files"), headers: OPERATOR, payload: { path: "drafts", kind: "directory" } });
    expect(folder.statusCode).toBe(201);
    const moved = await app.inject({ method: "POST", url: at("/move"), payload: { from: "notes.md", to: "drafts/notes.md" } });
    expect(moved.statusCode, moved.body).toBe(200);
    const back = await app.inject({ method: "POST", url: at("/move"), payload: { from: "drafts/notes.md", to: "notes.md" } });
    expect(back.statusCode, back.body).toBe(200);
    const restored = await app.inject({ method: "POST", url: at("/revisions/restore"), headers: OPERATOR, payload: { path: "notes.md", id: previous } });
    expect(restored.statusCode, restored.body).toBe(200);
    const deleted = await app.inject({ method: "DELETE", url: at("/files?path=notes.md") });
    expect(deleted.statusCode, deleted.body).toBe(200);

    const lines = await edits("shot");
    expect(lines.map((line) => [line.actor, line.data])).toEqual([
      ["human", { change: "created", path: "notes.md", kind: "file", revision: made.json().revision, previous: null, origin: "human" }],
      ["gateway", { change: "written", path: "notes.md", kind: "file", revision: written.json().revision, previous, origin: "agent" }],
      ["human", { change: "created", path: "drafts", kind: "directory", previous: null, origin: "human" }],
      ["gateway", { change: "moved", path: "notes.md", to: "drafts/notes.md", kind: "file", previous: null, origin: "agent" }],
      ["gateway", { change: "moved", path: "drafts/notes.md", to: "notes.md", kind: "file", previous: null, origin: "agent" }],
      ["human", { change: "restored", path: "notes.md", kind: "file", revision: made.json().revision, previous: restored.json().previous, restored: previous, origin: "human" }],
      ["gateway", { change: "deleted", path: "notes.md", kind: "file", previous: expect.stringMatching(/__[0-9a-f]{16}$/), origin: "agent" }],
    ]);
  });

  it("says a write through file/* and an upload, and journals a film's and a scene's files in their own journals", async () => {
    const { app, edits } = await gateway();
    const put = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/file/artifacts/shot-direction.md`, headers: OPERATOR, payload: { content: "# Direction\n" } });
    expect(put.statusCode, put.body).toBe(200);
    expect((await edits("shot")).map((line) => line.data)).toEqual([
      { change: "written", path: "artifacts/shot-direction.md", kind: "file", revision: put.json().revision, previous: null, fromNothing: true, origin: "human" },
    ]);

    const boundary = "----journal";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="still.png"\r\nContent-Type: image/png\r\n\r\nPNG\r\n--${boundary}--\r\n`;
    const multipart = (await import("@fastify/multipart")).default;
    const uploads = Fastify();
    uploads.decorateRequest("principal", "agent");
    await uploads.register(multipart);
    const root = (await gateway()).root;
    registerWorkspaceFileRoutes(uploads, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
    const uploaded = await uploads.inject({ method: "POST", url: `${SHOT_LEVEL}/upload`, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const shotJournal = (await readFile(join(root, "tide", "scenes", "010-shore", "shots", "010-sky", "journal", "events.jsonl"), "utf-8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line);
    expect(shotJournal.map((line) => line.data)).toEqual([{ change: "uploaded", path: "still.png", kind: "file", revision: createHash("sha256").update("PNG").digest("hex").slice(0, 16), previous: null, fromNothing: true, origin: "agent" }]);

    const film = await app.inject({ method: "PUT", url: "/api/channels/tide/files", payload: { path: "treatment.md", content: "A film.\n" } });
    expect(film.statusCode, film.body).toBe(200);
    const scene = await app.inject({ method: "PUT", url: "/api/channels/tide/series/010-shore/file/notes.md", headers: OPERATOR, payload: { content: "A scene.\n" } });
    expect(scene.statusCode, scene.body).toBe(200);
    expect((await edits("film")).map((line) => line.data)).toEqual([
      { change: "written", path: "treatment.md", kind: "file", revision: film.json().revision, previous: null, fromNothing: true, origin: "agent" },
    ]);
    expect((await edits("scene")).map((line) => line.data)).toEqual([
      { change: "written", path: "notes.md", kind: "file", revision: scene.json().revision, previous: null, fromNothing: true, origin: "human" },
    ]);
  });

  it("journals a channel's or a series' own file in the journal of the level itself, and no unit's", async () => {
    const { app, root, edits } = await gateway();
    const own = (dir: string) => parseJournal(readFileSync(join(root, dir, "journal/events.jsonl"), "utf-8")).map((line) => [(line as { episodeRef: object }).episodeRef, (line as { data: { path: string } }).data.path]);
    expect((await app.inject({ method: "PUT", url: "/api/channels/lessons/files", payload: { path: "README.md", content: "Lessons\n" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: "/api/channels/lessons/series/physics/files", payload: { path: "format.md", content: "Format\n" } })).statusCode).toBe(200);
    expect(own("lessons")).toEqual([[{ channel: "lessons", series: "_", episode: "_" }, "README.md"]]);
    expect(own("lessons/series/physics")).toEqual([[{ channel: "lessons", series: "physics", episode: "_" }, "format.md"]]);
    // An episode's own file is in the episode's.
    expect((await app.inject({ method: "PUT", url: "/api/channels/lessons/series/physics/episodes/tides/files", payload: { path: "brief.md", content: "Brief\n" } })).statusCode).toBe(200);
    expect((await edits("episode")).map((line) => line.data.path)).toEqual(["brief.md"]);
  });

  it("says nothing of a unit's journal folder changed through the file routes, and goes on saying the rest", async () => {
    const { app, edits, journal } = await gateway();
    const at = (path: string) => `${SHOT_LEVEL}${path}`;
    const FILM_LEVEL = "/api/channels/tide/series/_/episodes/_";
    const lines = (await journal("shot")).length;
    // The shot's journal, refused to the file routes (#264), a note made beside it, and the journal through the film's level.
    const current = await app.inject({ method: "GET", url: at("/files?path=journal/events.jsonl") });
    expect(current.statusCode, current.body).toBe(200);
    const text = current.json().content as string;
    const own = await app.inject({ method: "PUT", url: at("/files"), headers: OPERATOR, payload: { path: "journal/events.jsonl", content: text, expectedRevision: current.json().revision } });
    expect(own.statusCode, own.body).toBe(403);
    expect(own.json().error).toBe("ENGINE_RECORD");
    const note = await app.inject({ method: "POST", url: at("/files"), headers: OPERATOR, payload: { path: "journal/notes.md", content: "a note\n" } });
    expect(note.statusCode, note.body).toBe(201);
    const moved = await app.inject({ method: "POST", url: at("/move"), headers: OPERATOR, payload: { from: "journal/notes.md", to: "notes.md" } });
    expect(moved.statusCode, moved.body).toBe(200);
    const film = await app.inject({ method: "PUT", url: `${FILM_LEVEL}/file/scenes/010-shore/shots/010-sky/journal/notes.md`, headers: OPERATOR, payload: { content: "again\n" } });
    expect(film.statusCode, film.body).toBe(200);
    const gone = await app.inject({ method: "DELETE", url: at("/files?path=journal/notes.md"), headers: OPERATOR });
    expect(gone.statusCode, gone.body).toBe(200);
    expect((await journal("shot")).length).toBe(lines);
    expect(await edits("film")).toEqual([]);
    // A folder named journal that is no unit's journal is a file like any other.
    const other = await app.inject({ method: "POST", url: at("/files"), headers: OPERATOR, payload: { path: "artifacts/journal/notes.md", content: "kept\n" } });
    expect(other.statusCode, other.body).toBe(201);
    expect((await edits("shot")).map((line) => line.data.path)).toEqual(["artifacts/journal/notes.md"]);
  });

  it("keeps a file written and answers as it would when its line cannot be appended", async () => {
    const { app, folderOf, logs } = await gateway();
    await rm(join(folderOf("shot"), "journal", "events.jsonl"));
    await mkdir(join(folderOf("shot"), "journal", "events.jsonl"));
    const put = await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, payload: { path: "notes.md", content: "kept\n" } });
    expect(put.statusCode, put.body).toBe(200);
    expect(await readFile(join(folderOf("shot"), "notes.md"), "utf-8")).toBe("kept\n");
    expect(logs.join("\n")).toMatch(/file-changed of tide\/010-shore\/010-sky could not be appended to its journal: the change stands/);
  });
});

describe("cut.changed says whose credential wrote the cut (#229)", () => {
  it("is human for the operator's key and agent for the gateway's token, and says how", async () => {
    const { app, events } = await gateway();
    await app.inject({ method: "PUT", url: `${SHOT}/cut`, headers: OPERATOR, payload: { ops: [clip("a")], expectedRevision: 0 } });
    await app.inject({ method: "PUT", url: `${SHOT}/cut`, payload: { ops: [clip("b")], expectedRevision: 1 } });
    await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/assemble", headers: OPERATOR, payload: {} });
    expect(events.filter((e) => e.type === "cut.changed").map((e) => e.data)).toEqual([
      { unit: "tide/010-shore/010-sky", revision: 1, previousRevision: 0, by: "human", change: "edit" },
      { unit: "tide/010-shore/010-sky", revision: 2, previousRevision: 1, by: "agent", change: "edit" },
      { unit: "tide/010-shore/_", revision: 1, previousRevision: 0, by: "human", change: "assemble" },
    ]);
  });
});

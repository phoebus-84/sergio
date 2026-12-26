// ---------------------------------------------------------------------------
// A unit's journal and a film's, read a page at a time and trusted (#228, #189)
// ---------------------------------------------------------------------------
// The journal was read one unit at a time, whole, with no cursor: `limit`
// kept the last N lines and `limit=0` returned everything; a journal that
// could not be read, and a line that did not parse, were answered as nothing
// at all. Every answer below comes from the routes over a scratch library and
// is held to journal-answers.schema.json.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { JOURNAL_ROUTES, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { registerJournalRoutes, undoOf } from "../src/routes/journal.js";
import { JournalReader } from "../src/journal/reader.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerProductionRoutes } from "../src/routes/production.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { EventBus } from "../src/events/bus.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";
import fixtures from "@studio/contracts/fixtures/journal-answers/valid.json" with { type: "json" };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const EPISODE_URL = "/api/channels/lessons/series/physics/episodes/tides/journal";

const OPERATOR = { "x-test-principal": "operator" };

async function library(options: { production?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "gw-journal-"));
  roots.push(root);
  await mkdir(join(root, "lessons", "series", "physics", "episodes", "tides", "journal"), { recursive: true });
  await writeFile(join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl"), "");
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
  const app: FastifyInstance = Fastify();
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerJournalRoutes(app, { root });
  if (options.production) {
    const pipelines: Record<string, string> = { "tide/_/_": "film-project" };
    const workspace = {
      getEpisode: async (channel: string, series: string, episode: string) => ({ pipeline: pipelines[`${channel}/${series}/${episode}`] }),
    } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    registerFilmRoutes(app, { root, bus: new EventBus() });
  }
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
  await app.ready();
  const folder = (ref: { channel: string; series: string; episode: string }) =>
    ref.channel === "lessons" ? join(root, "lessons", "series", ref.series, "episodes", ref.episode)
      : ref.series === "_" ? join(root, "tide")
        : ref.episode === "_" ? join(root, "tide", "scenes", ref.series)
          : join(root, "tide", "scenes", ref.series, "shots", ref.episode);
  /** Append a stage's lease to a unit's journal, with a note to tell it by. */
  const note = async (ref: { channel: string; series: string; episode: string }, n: number) => {
    const written = await appendJournalEvent(folder(ref), {
      type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief", decision: "requested", note: `n${n}` },
    });
    return written!;
  };
  /** GET a route's answer, held to its schema; a refusal held to JournalRefusal. */
  const get = async (url: string, route: keyof typeof JOURNAL_ROUTES, status = 200) => {
    const response = await app.inject({ method: "GET", url });
    expect(response.statusCode, `${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateJournalAnswer(status === 200 ? JOURNAL_ROUTES[route] : "JournalRefusal", body), url).toEqual([]);
    return body;
  };
  return { root, app, folder, note, get };
}

const UNIT_ROUTE = "GET /api/channels/:channel/series/:series/episodes/:episode/journal" as const;
const FILM_ROUTE = "GET /api/films/:film/journal" as const;

describe("GET …/episodes/:episode/journal (#228)", () => {
  it("pages a unit's journal by event id, oldest first in a page, with an earlier cursor", async () => {
    const { root, note, get } = await library();
    const written = [];
    for (let n = 0; n < 7; n += 1) written.push(await note(EPISODE, n));

    const latest = await get(`${EPISODE_URL}?limit=3`, UNIT_ROUTE);
    expect(latest.unit).toBe("lessons/physics/tides");
    expect(latest.events.map((e: { id: string }) => e.id)).toEqual(written.slice(4).map((e) => e.id));
    expect(latest.earlier).toBe(`${written[4]!.id}#${(await readFile(join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl"), "utf-8")).split("\n").slice(0, 4).join("\n").length + 1}`);
    expect(latest.malformed).toBe(0);

    const before = await get(`${EPISODE_URL}?limit=3&before=${encodeURIComponent(latest.earlier)}`, UNIT_ROUTE);
    expect(before.events.map((e: { id: string }) => e.id)).toEqual(written.slice(1, 4).map((e) => e.id));
    const first = await get(`${EPISODE_URL}?limit=3&before=${encodeURIComponent(before.earlier)}`, UNIT_ROUTE);
    expect(first.events.map((e: { id: string }) => e.id)).toEqual([written[0]!.id]);
    expect(first.earlier).toBeNull();

    // The default is a bounded page, and a page of a kind keeps to it.
    expect((await get(EPISODE_URL, UNIT_ROUTE)).events).toHaveLength(7);
    expect((await get(`${EPISODE_URL}?type=stage-leased`, UNIT_ROUTE)).events).toEqual([]);
  });

  it("keeps the events of one step alone, in a unit's journal and in a film's", async () => {
    const { folder, note, get } = await library();
    const film = { channel: "tide", series: "_", episode: "_" };
    const sky = { channel: "tide", series: "010-shore", episode: "010-sky" };
    const line = (ref: typeof EPISODE, type: string, data: Record<string, unknown>, correlationId?: string) =>
      appendJournalEvent(folder(ref), { type, actor: "human", episode: ref, data, ...(correlationId ? { correlationId } : {}) } as never);
    const changed = (path: string) => ({ change: "written", path, kind: "file", origin: "human", previous: null, fromNothing: true, revision: "0123456789abcdef" });
    for (const ref of [EPISODE, film, sky]) {
      await note(ref, 1);
      await line(ref, "file-changed", changed("a.png"), "run_1");
      await line(ref, "file-changed", changed("b.png"), "run_2");
      await line(ref, "file-changed", changed("a.json"), "run_1");
      // As a run's line was written before it carried the run's id itself.
      await line(ref, "tool-run", { tool: "pva_generate_image", origin: "human", outcome: "completed", correlationId: "run_1", params: {} });
      await note(ref, 2);
    }
    const all = await get(`${EPISODE_URL}?correlationId=run_1`, UNIT_ROUTE);
    expect(all.events.map((e: { type: string; data: { path?: string } }) => e.data.path ?? e.type)).toEqual(["a.png", "a.json", "tool-run"]);
    expect([all.earlier, all.undo.map((undo: unknown) => undo !== null)]).toEqual([null, [true, true, false]]);
    const last = await get(`${EPISODE_URL}?correlationId=run_1&limit=2`, UNIT_ROUTE);
    expect(last.events).toEqual(all.events.slice(1));
    expect((await get(`${EPISODE_URL}?correlationId=run_1&limit=2&before=${encodeURIComponent(last.earlier)}`, UNIT_ROUTE)).events).toEqual(all.events.slice(0, 1));
    expect((await get(`${EPISODE_URL}?correlationId=run_1&type=file-changed`, UNIT_ROUTE)).events).toEqual(all.events.slice(0, 2));
    expect(await get(`${EPISODE_URL}?correlationId=run_9`, UNIT_ROUTE)).toMatchObject({ events: [], earlier: null });
    const inFilm = await get("/api/films/tide/journal?correlationId=run_1", FILM_ROUTE);
    expect(inFilm.entries).toHaveLength(6);
    expect(new Set(inFilm.entries.map((e: { unit: string }) => e.unit))).toEqual(new Set(["tide/_/_", "tide/010-shore/010-sky"]));
    const page = await get("/api/films/tide/journal?correlationId=run_1&limit=4", FILM_ROUTE);
    expect([...page.entries, ...(await get(`/api/films/tide/journal?correlationId=run_1&limit=4&before=${encodeURIComponent(page.earlier)}`, FILM_ROUTE)).entries]).toEqual(inFilm.entries);
    await get(`${EPISODE_URL}?correlationId=`, UNIT_ROUTE, 400);
  });

  it("says of one step's events, in a unit's journal, which other journals of the film or the channel hold more, and how many", async () => {
    const { root, folder, get } = await library();
    const sky = { channel: "tide", series: "010-shore", episode: "010-sky" };
    const film = { channel: "tide", series: "_", episode: "_" };
    const put = (ref: typeof EPISODE, step: string) => appendJournalEvent(folder(ref), {
      type: "file-changed", actor: "human", episode: ref, correlationId: step, data: { change: "written", path: "a.png", kind: "file", origin: "human", previous: null, fromNothing: true, revision: "0123456789abcdef" },
    } as never);
    for (const ref of [sky, film, film]) await put(ref, "run_1");
    await put(sky, "run_2");
    const url = "/api/channels/tide/series/010-shore/episodes/010-sky/journal";
    expect((await get(`${url}?correlationId=run_1`, UNIT_ROUTE)).elsewhere).toEqual([{ unit: "tide/_/_", level: "film", events: 2 }]);
    expect((await get(`${url}?correlationId=run_1&limit=1&type=tool-run`, UNIT_ROUTE)).elsewhere).toEqual([{ unit: "tide/_/_", level: "film", events: 2 }]);
    expect((await get(`${url}?correlationId=run_2`, UNIT_ROUTE)).elsewhere).toEqual([]);
    expect(await get(url, UNIT_ROUTE)).not.toHaveProperty("elsewhere");
    expect((await get("/api/channels/tide/series/_/episodes/_/journal?correlationId=run_1", UNIT_ROUTE)).elsewhere).toEqual([{ unit: "tide/010-shore/010-sky", level: "shot", events: 1 }]);
    // A step the unit's own journal has nothing of, and one that cannot be read: said, not left out.
    await rm(join(folder(film), "journal", "events.jsonl"));
    await mkdir(join(folder(film), "journal", "events.jsonl"));
    expect((await get(`${url}?correlationId=run_1`, UNIT_ROUTE)).elsewhere).toEqual([{ unit: "tide/_/_", level: "film", events: null }]);
    // A run over several episodes of a channel.
    const other = { ...EPISODE, episode: "waves" };
    await mkdir(join(folder(other), "journal"), { recursive: true });
    await put(EPISODE, "run_3");
    await put(other, "run_3");
    expect((await get(`${EPISODE_URL}?correlationId=run_3`, UNIT_ROUTE)).elsewhere).toEqual([{ unit: "lessons/physics/waves", level: "episode", events: 1 }]);
    expect(root).toBeTruthy();
  });

  it("refuses a limit of 0, one past the bound, and a cursor the journal does not hold", async () => {
    const { note, get } = await library();
    await note(EPISODE, 0);
    for (const query of ["limit=0", "limit=201", "limit=-1", "limit=all", "before=nothing", "since=1"]) {
      expect((await get(`${EPISODE_URL}?${query}`, UNIT_ROUTE, 400)).error, query).toBe("BAD_REQUEST");
    }
    const elsewhere = buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: EPISODE, data: { stageId: "brief" } });
    expect((await get(`${EPISODE_URL}?before=${elsewhere.id}`, UNIT_ROUTE, 400)).message).toMatch(/does not hold/);
  });

  it("answers 404 for a unit that is not there, and an empty page for a unit with no journal file", async () => {
    const { root, get } = await library();
    expect((await get("/api/channels/lessons/series/physics/episodes/nobody/journal", UNIT_ROUTE, 404)).error).toBe("UNIT_NOT_FOUND");
    await rm(join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl"));
    expect(await get(EPISODE_URL, UNIT_ROUTE)).toEqual({ unit: "lessons/physics/tides", events: [], undo: [], noLongerKept: [], cutStep: [], earlier: null, malformed: 0, unfinished: [] });
  });

  it("refuses a journal that cannot be read, saying why with no path of the machine, never 200 with nothing", async () => {
    const { root, get } = await library();
    const file = join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl");
    await rm(file);
    await mkdir(file);
    const refused = await get(EPISODE_URL, UNIT_ROUTE, 500);
    expect(refused.error).toBe("JOURNAL_UNREADABLE");
    expect(refused.message).toMatch(/lessons\/physics\/tides/);
    expect(JSON.stringify(refused)).not.toContain(root);
  });

  it("counts the lines that do not parse, and those no event this version reads, and serves the rest", async () => {
    const { root, note, get } = await library();
    const file = join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl");
    const a = await note(EPISODE, 0);
    await appendFile(file, "{not json\n\n");
    await appendFile(file, `${JSON.stringify({ ...a, id: "evt_01KCAW2Q000000000000000099", type: "stage-paused" })}\n`);
    const b = await note(EPISODE, 1);
    const page = await get(EPISODE_URL, UNIT_ROUTE);
    expect(page.events.map((e: { id: string }) => e.id)).toEqual([a.id, b.id]);
    expect(page.malformed).toBe(2);
  });

  it("reads what was appended since it last read a journal, and a journal rewritten as another", async () => {
    const { root, note, get } = await library();
    const file = join(root, "lessons", "series", "physics", "episodes", "tides", "journal", "events.jsonl");
    const a = await note(EPISODE, 0);
    expect((await get(EPISODE_URL, UNIT_ROUTE)).events).toHaveLength(1);
    const b = await note(EPISODE, 1);
    expect((await get(EPISODE_URL, UNIT_ROUTE)).events.map((e: { id: string }) => e.id)).toEqual([a.id, b.id]);
    // Rewritten in place, with the same size: another journal, read again.
    const text = await readFile(file, "utf-8");
    await writeFile(file, text.replace(`"note":"n1"`, `"note":"n2"`));
    const again = await get(EPISODE_URL, UNIT_ROUTE);
    expect(again.events[1].data.note).toBe("n2");
    // Truncated: the index does not serve what is gone.
    await writeFile(file, `${JSON.stringify(a)}\n`);
    expect((await get(EPISODE_URL, UNIT_ROUTE)).events.map((e: { id: string }) => e.id)).toEqual([a.id]);
  });
});

describe("GET /api/films/:film/journal (#228, #189)", () => {
  it("reads the film's, its scenes' and its shots' journals as one list, newest first, each event with its unit, paged", async () => {
    const { note, get } = await library();
    const film = { channel: "tide", series: "_", episode: "_" };
    const scene = { channel: "tide", series: "010-shore", episode: "_" };
    const sky = { channel: "tide", series: "010-shore", episode: "010-sky" };
    const sea = { channel: "tide", series: "010-shore", episode: "020-sea" };
    const order = [film, sky, scene, sea, sky, film, sea];
    const written = [];
    for (const [n, ref] of order.entries()) written.push({ ref, event: await note(ref, n) });
    const newest = [...written].reverse();

    const page = await get("/api/films/tide/journal?limit=4", FILM_ROUTE);
    expect(page.film).toBe("tide");
    expect(page.entries.map((e: { event: { id: string } }) => e.event.id)).toEqual(newest.slice(0, 4).map((w) => w.event.id));
    expect(page.entries.map((e: { unit: string; level: string }) => [e.unit, e.level])).toEqual([
      ["tide/010-shore/020-sea", "shot"], ["tide/_/_", "film"], ["tide/010-shore/010-sky", "shot"], ["tide/010-shore/020-sea", "shot"],
    ]);
    expect(page.earlier).toMatch(new RegExp(`^${newest[3]!.event.id}@tide/010-shore/020-sea#[0-9]+$`));
    expect(page.unread).toEqual([]);

    const rest = await get(`/api/films/tide/journal?limit=4&before=${encodeURIComponent(page.earlier)}`, FILM_ROUTE);
    expect(rest.entries.map((e: { event: { id: string } }) => e.event.id)).toEqual(newest.slice(4).map((w) => w.event.id));
    expect(rest.earlier).toBeNull();
  });

  it("names a unit whose journal cannot be read, with why, and the lines it could not read; 404 for a film that is not there", async () => {
    const { root, note, get } = await library();
    await note({ channel: "tide", series: "_", episode: "_" }, 0);
    const sky = join(root, "tide", "scenes", "010-shore", "shots", "010-sky", "journal", "events.jsonl");
    await rm(sky);
    await mkdir(sky);
    await appendFile(join(root, "tide", "scenes", "010-shore", "journal", "events.jsonl"), "garbage\n");
    const page = await get("/api/films/tide/journal", FILM_ROUTE);
    expect(page.entries).toHaveLength(1);
    expect(page.unread).toEqual([{ unit: "tide/010-shore/010-sky", reason: expect.stringMatching(/folder|not a file/) }]);
    expect(page.malformed).toEqual([{ unit: "tide/010-shore/_", lines: 1 }]);
    expect(JSON.stringify(page)).not.toContain(root);

    expect((await get("/api/films/nowhere/journal", FILM_ROUTE, 404)).error).toBe("UNIT_NOT_FOUND");
    expect((await get("/api/films/tide/journal?limit=0", FILM_ROUTE, 400)).error).toBe("BAD_REQUEST");
  });

  it("names a journal it may not read as unread, with the system's reason", async () => {
    if (process.getuid?.() === 0) return; // root reads every file: there is nothing to refuse it.
    const { root, get } = await library();
    const file = join(root, "tide", "journal", "events.jsonl");
    await chmod(file, 0o000);
    try {
      const page = await get("/api/films/tide/journal", FILM_ROUTE);
      expect(page.unread).toEqual([{ unit: "tide/_/_", reason: expect.stringMatching(/EACCES/) }]);
    } finally {
      await chmod(file, 0o644);
    }
  });
});

describe("an event is its unit, its id and its line (#228)", () => {
  it("pages a film with a unit copied from another, and a journal holding a line twice, losing and repeating none", async () => {
    const { root, note } = await library();
    const sky = { channel: "tide", series: "010-shore", episode: "010-sky" };
    for (let n = 0; n < 5; n += 1) await note(sky, n);
    await note({ channel: "tide", series: "_", episode: "_" }, 9);
    // A shot copied from the sky: its journal holds the sky's ids.
    createShot(root, { film: "tide", scene: "010-shore", slug: "030-copy", title: "The copy", source: "generated" });
    const skyJournal = join(root, "tide", "scenes", "010-shore", "shots", "010-sky", "journal", "events.jsonl");
    const text = await readFile(skyJournal, "utf-8");
    await writeFile(join(root, "tide", "scenes", "010-shore", "shots", "030-copy", "journal", "events.jsonl"), text);
    // And the sea's journal holds one line twice.
    const seaJournal = join(root, "tide", "scenes", "010-shore", "shots", "020-sea", "journal", "events.jsonl");
    const twice = text.split("\n")[2]!.replace(/"episode":"010-sky"/g, '"episode":"020-sea"');
    await appendFile(seaJournal, `${twice}\n${twice}\n`);
    const total = 5 + 5 + 1 + 2;

    for (const reader of [new JournalReader(), new JournalReader({ maxBytes: 1 })]) {
      const app: FastifyInstance = Fastify();
      registerJournalRoutes(app, { root, reader });
      await app.ready();
      const get = async (url: string) => {
        const response = await app.inject({ method: "GET", url });
        expect(response.statusCode, response.body).toBe(200);
        const body = response.json();
        expect(validateJournalAnswer(JOURNAL_ROUTES[FILM_ROUTE], body)).toEqual([]);
        return body;
      };
      const all = (await get("/api/films/tide/journal?limit=200")).entries.map((e: { unit: string; event: { id: string } }) => `${e.unit} ${e.event.id}`);
      expect(all).toHaveLength(total);
      const paged: string[] = [];
      let cursor = "";
      for (;;) {
        const page = await get(`/api/films/tide/journal?limit=3${cursor}`);
        paged.push(...page.entries.map((e: { unit: string; event: { id: string } }) => `${e.unit} ${e.event.id}`));
        if (!page.earlier) break;
        cursor = `&before=${encodeURIComponent(page.earlier)}`;
      }
      expect(paged).toEqual(all);

      // The unit's own pages, one line at a time, hold its line twice.
      const unit = "/api/channels/tide/series/010-shore/episodes/020-sea/journal";
      const whole = (await app.inject({ method: "GET", url: `${unit}?limit=200` })).json().events.map((e: { id: string }) => e.id);
      const one: string[] = [];
      let before = "";
      for (;;) {
        const page = (await app.inject({ method: "GET", url: `${unit}?limit=1${before}` })).json();
        one.unshift(...page.events.map((e: { id: string }) => e.id));
        if (!page.earlier) break;
        before = `&before=${encodeURIComponent(page.earlier)}`;
      }
      expect(one).toEqual(whole);
      expect(whole).toHaveLength(2);
      await app.close();
    }
  });
});

describe("what a client asks to put back an entry of a film's journal (#189)", () => {
  it("names the restore of a file's earlier content, and the restore puts it back; nothing where none was kept", async () => {
    const { app, root, get } = await library();
    for (const [level, folder] of [
      ["/api/channels/tide/series/_/episodes/_", join(root, "tide")],
      ["/api/channels/tide/series/010-shore/episodes/010-sky", join(root, "tide", "scenes", "010-shore", "shots", "010-sky")],
    ] as const) {
      const made = await app.inject({ method: "POST", url: `${level}/files`, payload: { path: "notes.md", content: "one\n" } });
      expect(made.statusCode, made.body).toBe(201);
      const written = await app.inject({ method: "PUT", url: `${level}/files`, payload: { path: "notes.md", content: "two\n", expectedRevision: made.json().revision } });
      expect(written.statusCode, written.body).toBe(200);

      const [last, first] = (await get("/api/films/tide/journal?limit=2", FILM_ROUTE)).entries;
      expect(first.event.data.change).toBe("created");
      expect(first.undo).toBeNull();
      expect(last.event.data.change).toBe("written");
      expect(last.undo).toEqual({
        kind: "restore", method: "POST", path: `${level}/revisions/restore`,
        body: { path: "notes.md", id: written.json().previousRevision, expectedRevision: written.json().revision },
      });

      const undone = await app.inject({ method: last.undo.method, url: last.undo.path, payload: last.undo.body });
      expect(undone.statusCode, undone.body).toBe(200);
      expect(await readFile(join(folder, "notes.md"), "utf-8")).toBe("one\n");
      // Asked again, the file is no longer as the entry left it: refused, nothing overwritten.
      const again = await app.inject({ method: last.undo.method, url: last.undo.path, payload: last.undo.body });
      expect(again.statusCode).toBe(409);

      // A file deleted is put back from the content kept as it went.
      const gone = await app.inject({ method: "DELETE", url: `${level}/files?path=notes.md` });
      expect(gone.statusCode, gone.body).toBe(200);
      const [deleted] = (await get("/api/films/tide/journal?limit=1", FILM_ROUTE)).entries;
      expect(deleted.event.data.change).toBe("deleted");
      expect(deleted.undo).toMatchObject({ kind: "restore", body: { path: "notes.md", id: expect.any(String) } });
      expect(deleted.undo.body.expectedRevision).toBeNull();
      // A file made again at the path since: the delete's undo is refused, the new text kept.
      const anew = await app.inject({ method: "POST", url: `${level}/files`, payload: { path: "notes.md", content: "newer work\n" } });
      expect(anew.statusCode, anew.body).toBe(201);
      const over = await app.inject({ method: deleted.undo.method, url: deleted.undo.path, payload: deleted.undo.body });
      expect(over.statusCode, over.body).toBe(409);
      expect(over.json().details).toMatchObject({ path: "notes.md", expectedRevision: null, currentRevision: anew.json().revision });
      expect(await readFile(join(folder, "notes.md"), "utf-8")).toBe("newer work\n");
      // Gone again: the undo puts back what the delete took.
      expect((await app.inject({ method: "DELETE", url: `${level}/files?path=notes.md` })).statusCode).toBe(200);
      const back = await app.inject({ method: deleted.undo.method, url: deleted.undo.path, payload: deleted.undo.body });
      expect(back.statusCode, back.body).toBe(200);
      expect(await readFile(join(folder, "notes.md"), "utf-8")).toBe("one\n");
    }
  });

  it("names, for each kind its real writers put in a film's journal, the undo the engine can do, and each runs", async () => {
    const { app, root, get } = await library({ production: true });
    const FILM = "/api/channels/tide/series/_/episodes/_";
    const post = async (url: string, payload: Record<string, unknown>) => {
      const response = await app.inject({ method: "POST", url, headers: OPERATOR, payload });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    // Two takes of the film's development, made through the gateway, as the runtime records them.
    for (const text of ["# Treatment one\n", "# Treatment two\n"]) {
      const claim = await post(`${FILM}/stages/development/claim`, { rerun: true });
      await writeFile(join(root, "tide", "artifacts", "treatment.md"), text);
      const done = await post(`${FILM}/stages/development/complete`, { outputs: ["artifacts/treatment.md"], leaseId: claim.outcome.leaseId });
      expect(done.outcome.status).toBe("awaiting_review");
    }
    expect((await post(`${FILM}/stages/development/select`, { attempt: 1, expected: 2 })).outcome).toMatchObject({ status: "selected", attemptNumber: 1 });
    expect(await readFile(join(root, "tide", "artifacts", "treatment.md"), "utf-8")).toBe("# Treatment one\n");
    // A cut and a manifest edited, and a file made, through the gateway.
    const cut = await app.inject({ method: "PUT", url: "/api/films/tide/units/_/_/cut", headers: OPERATOR, payload: { ops: [], expectedRevision: 0 } });
    expect(cut.statusCode, cut.body).toBe(200);
    const manifest = await app.inject({ method: "PUT", url: "/api/films/tide/units/_/_/manifest", headers: OPERATOR, payload: { set: { logline: "The sea." } } });
    expect(manifest.statusCode, manifest.body).toBe(200);
    const made = await app.inject({ method: "POST", url: `${FILM}/files`, headers: OPERATOR, payload: { path: "notes.md", content: "one\n" } });
    expect(made.statusCode, made.body).toBe(201);

    const { entries } = await get("/api/films/tide/journal?limit=200", FILM_ROUTE);
    const byKind = new Map<string, Array<{ event: { type: string; data: Record<string, unknown> }; undo: Record<string, unknown> | null }>>();
    for (const entry of entries) byKind.set(entry.event.type, [...(byKind.get(entry.event.type) ?? []), entry]);
    // Every kind but a selection that put back a take has no undo.
    for (const [type, list] of byKind) {
      for (const entry of list) {
        if (type === "take-selected" && entry.event.data.previous !== null) continue;
        expect(entry.undo, `${type} ${JSON.stringify(entry.event.data)}`).toBeNull();
      }
    }
    expect([...byKind.keys()]).toEqual(expect.arrayContaining(["take-selected", "cut-changed", "manifest-changed", "file-changed", "stage-completed"]));

    // The person's selection of the first take, newest: its undo selects the second again, while the first is still the take.
    const chosen = byKind.get("take-selected")![0]!;
    expect(chosen.event.data).toMatchObject({ stageId: "development", previous: 2, binding: { attemptNumber: 1 } });
    expect(chosen.undo).toEqual({ kind: "select", method: "POST", path: `${FILM}/stages/development/select`, body: { attempt: 2, expected: 1 } });
    const undone = await app.inject({ method: "POST", url: chosen.undo!.path as string, headers: OPERATOR, payload: chosen.undo!.body as Record<string, unknown> });
    expect(undone.json().outcome, undone.body).toMatchObject({ status: "selected", attemptNumber: 2 });
    expect(await readFile(join(root, "tide", "artifacts", "treatment.md"), "utf-8")).toBe("# Treatment two\n");
    const takes = (await app.inject({ method: "GET", url: `${FILM}/takes`, headers: OPERATOR })).json();
    expect(takes.stages.find((s: { stageId: string }) => s.stageId === "development").selected.attemptNumber).toBe(2);
    // Asked again, the take is no longer the one the entry left: refused, nothing changed.
    const again = await app.inject({ method: "POST", url: chosen.undo!.path as string, headers: OPERATOR, payload: chosen.undo!.body as Record<string, unknown> });
    expect(again.json().outcome, again.body).toMatchObject({ status: "blocked", reason: expect.stringMatching(/changed since it was read/) });
    expect(await readFile(join(root, "tide", "artifacts", "treatment.md"), "utf-8")).toBe("# Treatment two\n");
  });

  it("holds the fixtures' entries to what undoOf makes of their events", () => {
    for (const answer of fixtures.UnitJournal) {
      const [channel, series, episode] = answer.unit.split("/");
      const made = answer.events.map((event) => undoOf({ channel, series, episode }, event as never));
      // One whose earlier content is no longer kept would have been the restore of that one (ADR-0094).
      const gone = answer.noLongerKept.map((one, i) => (one ? { i, id: one.id } : null)).filter((one) => one !== null);
      for (const { i, id } of gone) expect([made[i], answer.undo[i]]).toMatchObject([{ kind: "restore", body: { id } }, null]);
      expect(made.map((undo, i) => (answer.noLongerKept[i] ? null : undo))).toEqual(answer.undo);
    }
    for (const answer of fixtures.FilmJournal) {
      for (const entry of answer.entries) {
        const [channel, series, episode] = entry.unit.split("/");
        expect(undoOf({ channel, series, episode }, entry.event), entry.event.id).toEqual(entry.undo);
      }
    }
  });
});

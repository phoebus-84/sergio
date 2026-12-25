// ---------------------------------------------------------------------------
// What a change through the gateway replaces is kept, whatever its size (ADR-0084)
// ---------------------------------------------------------------------------
// A file over 8 MiB was replaced, deleted or restored over with only its
// metadata kept; an upload kept nothing of what it replaced; and a delete put
// back could not be taken away again. Each test asks what a person does from
// the history: the entry's `undo`, sent as it is answered.
//
// A large file here is a sparse one, a hair over the limit of a text.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runContext, withRunContext, type RunContext } from "@studio/agent/src/run-context.ts";
import { writeFiles } from "@studio/contracts/src/file-history.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { JOURNAL_ROUTES, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { createFilm } from "@studio/film";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { journalEdit } from "../src/journal/edits.js";
import { registerJournalRoutes } from "../src/routes/journal.js";
import { refuseChange, registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { TEXT_LIMIT } from "../src/lib/text-limit.js";

const roots: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const FILM = "/api/channels/tide/series/_/episodes/_";
const EPISODE = "/api/channels/lessons/series/physics/episodes/tides";
const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

type Undo = { kind: string; method: "POST" | "DELETE"; path: string; body: Record<string, unknown> | null };
interface Entry { event: { type: string; correlationId?: string; data: Record<string, unknown> }; undo: Undo | null }

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-kept-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  const episode = join(root, "lessons", "series", "physics", "episodes", "tides");
  await mkdir(episode, { recursive: true });
  const app = Fastify();
  apps.push(app);
  app.decorateRequest("principal", "operator");
  await app.register(multipart);
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
  registerJournalRoutes(app, { root });
  await app.ready();

  const film = join(root, "tide");
  /** A sparse file a hair over the limit of a text, told from another by its last byte. */
  const large = async (name: string, last: string): Promise<string> => {
    const handle = await open(join(film, name), "w");
    await handle.truncate(TEXT_LIMIT);
    await handle.write(last, TEXT_LIMIT);
    await handle.close();
    return hash(await readFile(join(film, name)));
  };
  const revisionOf = async (name: string) => hash(await readFile(join(film, name)));
  const entries = async (): Promise<Entry[]> => {
    const res = await app.inject({ url: "/api/films/tide/journal" });
    expect(res.statusCode, res.body).toBe(200);
    expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/films/:film/journal"], res.json())).toEqual([]);
    return res.json().entries.filter((entry: Entry) => entry.event.type === "file-changed");
  };
  const newest = async (): Promise<Entry> => (await entries())[0]!;
  const ask = (undo: Undo | null, status = 200) => {
    expect(undo).not.toBeNull();
    return app.inject({ method: undo!.method, url: undo!.path, ...(undo!.body ? { payload: undo!.body } : {}) }).then((res) => {
      expect(res.statusCode, res.body).toBe(status);
      return res;
    });
  };
  const upload = async (files: Record<string, string>, headers: Record<string, string> = {}, level = FILM) => {
    const parts = Object.entries(files).map(([name, text]) =>
      `--x\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${text}\r\n`);
    const res = await app.inject({
      method: "POST", url: `${level}/upload`, headers: { "content-type": "multipart/form-data; boundary=x", ...headers }, payload: `${parts.join("")}--x--\r\n`,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res;
  };
  return { app, root, film, episode, large, revisionOf, entries, newest, ask, upload };
}

it("an upload whose names are one file is refused before any is written", async () => {
  const { app, film, entries } = await gateway();
  const twice = await app.inject({
    method: "POST", url: `${FILM}/upload`, headers: { "content-type": "multipart/form-data; boundary=x" },
    payload: `${["a.txt", "a.txt"].map((name, i) => `--x\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n${i}\r\n`).join("")}--x--\r\n`,
  });
  expect([twice.statusCode, twice.json().details], twice.body).toEqual([400, { path: "a.txt", other: "a.txt" }]);
  expect(existsSync(join(film, "a.txt"))).toBe(false);
  expect((await entries()).filter((entry) => entry.event.type === "file-changed")).toEqual([]);
});

describe("a file of any size keeps its earlier content (ADR-0084)", () => {
  it("a large file replaced: the entry offers its undo, and the undo puts it back", async () => {
    const { app, large, revisionOf, newest, ask } = await gateway();
    const before = await large("clip.md", "a");
    const res = await app.inject({ method: "PUT", url: `${FILM}/files`, payload: { path: "clip.md", content: "short\n", expectedRevision: before } });
    expect(res.statusCode, res.body).toBe(200);
    await ask((await newest()).undo);
    expect(await revisionOf("clip.md")).toBe(before);
    // Undone, and undone again: the short text is back.
    await ask((await newest()).undo);
    expect(await revisionOf("clip.md")).toBe(hash(Buffer.from("short\n")));
  });

  it("a large file deleted: its undo brings it back", async () => {
    const { app, film, large, revisionOf, newest, ask } = await gateway();
    const before = await large("clip.mp4", "a");
    expect((await app.inject({ method: "DELETE", url: `${FILM}/files?path=clip.mp4` })).statusCode).toBe(200);
    expect(existsSync(join(film, "clip.mp4"))).toBe(false);
    await ask((await newest()).undo);
    expect(await revisionOf("clip.mp4")).toBe(before);
  });

  it("a restore over a large file keeps that file first", async () => {
    const { app, film, large, revisionOf, newest, ask } = await gateway();
    await writeFile(join(film, "clip.mp4"), "first");
    await app.inject({ method: "DELETE", url: `${FILM}/files?path=clip.mp4` });
    const kept = (await newest()).event.data.previous as string;
    const current = await large("clip.mp4", "b");
    const res = await app.inject({ method: "POST", url: `${FILM}/revisions/restore`, payload: { path: "clip.mp4", id: kept, expectedRevision: current } });
    expect(res.statusCode, res.body).toBe(200);
    expect(await readFile(join(film, "clip.mp4"), "utf-8")).toBe("first");
    const bytes = await app.inject({ url: `${FILM}/revisions?path=clip.mp4&id=${encodeURIComponent(res.json().previous)}` });
    expect(bytes.statusCode).toBe(200);
    expect(hash(bytes.rawPayload)).toBe(current);
    await ask((await newest()).undo);
    expect(await revisionOf("clip.mp4")).toBe(current);
  });
});

describe("an upload over a file keeps what it replaces (ADR-0084)", () => {
  it("offers the undo of a write, of media as of text", async () => {
    const { film, large, revisionOf, newest, ask, upload } = await gateway();
    const before = await large("still.png", "a");
    await upload({ "still.png": "PNG two" });
    const entry = await newest();
    expect(entry.event.data).toMatchObject({ change: "uploaded", path: "still.png", revision: hash(Buffer.from("PNG two")), previous: expect.any(String) });
    await ask(entry.undo);
    expect(await revisionOf("still.png")).toBe(before);
    await ask((await newest()).undo);
    expect(await readFile(join(film, "still.png"), "utf-8")).toBe("PNG two");
  });

  it("offers to take away a file that was not there, and says that nothing was; and to bring it back (ADR-0088)", async () => {
    const { film, newest, upload, ask } = await gateway();
    await upload({ "still.png": "PNG" });
    const entry = await newest();
    expect(entry.event.data).toMatchObject({ change: "uploaded", previous: null, fromNothing: true });
    expect(entry.undo).toEqual({ kind: "delete", method: "DELETE", path: `${FILM}/files?path=still.png&expectedRevision=${hash(Buffer.from("PNG"))}`, body: null });
    await ask(entry.undo);
    expect(existsSync(join(film, "still.png"))).toBe(false);
    await ask((await newest()).undo);
    expect(await readFile(join(film, "still.png"), "utf-8")).toBe("PNG");
    // Changed since: the file made there is no longer the one the entry left.
    await writeFile(join(film, "still.png"), "drawn over by hand");
    await ask(entry.undo, 409);
  });
});

describe("a delete undone can be done again (ADR-0084)", () => {
  it("offers to take the file away, guarded by its revision, and back again, as often as asked", async () => {
    const { app, film, newest, ask } = await gateway();
    await writeFile(join(film, "a & b.md"), "text\n");
    const revision = hash(Buffer.from("text\n"));
    await app.inject({ method: "DELETE", url: `${FILM}/files?path=${encodeURIComponent("a & b.md")}` });
    for (let round = 0; round < 2; round += 1) {
      await ask((await newest()).undo);
      expect(await readFile(join(film, "a & b.md"), "utf-8")).toBe("text\n");
      const back = await newest();
      expect(back.event.data).toMatchObject({ change: "restored", previous: null, fromNothing: true, revision });
      expect(back.undo).toEqual({ kind: "delete", method: "DELETE", path: `${FILM}/files?path=a%20%26%20b.md&expectedRevision=${revision}`, body: null });
      await ask(back.undo);
      expect(existsSync(join(film, "a & b.md"))).toBe(false);
    }
  });

  it("refuses to take away a file changed since, and leaves it", async () => {
    const { app, film, newest, ask } = await gateway();
    await writeFile(join(film, "notes.md"), "text\n");
    await app.inject({ method: "DELETE", url: `${FILM}/files?path=notes.md` });
    await ask((await newest()).undo);
    const { undo } = await newest();
    await writeFile(join(film, "notes.md"), "newer work\n");
    const refused = await ask(undo, 409);
    expect(refused.json()).toMatchObject({ error: "CONFLICT", details: { path: "notes.md", currentRevision: hash(Buffer.from("newer work\n")) } });
    expect(await readFile(join(film, "notes.md"), "utf-8")).toBe("newer work\n");
  });

  it("refuses a guard that names no revision, and a folder in the file's place", async () => {
    const { app, film } = await gateway();
    await writeFile(join(film, "notes.md"), "text\n");
    for (const guard of ["", "abc", "0123456789abcdef&expectedRevision=0123456789abcdef"]) {
      expect((await app.inject({ method: "DELETE", url: `${FILM}/files?path=notes.md&expectedRevision=${guard}` })).statusCode, guard).toBe(400);
    }
    await mkdir(join(film, "empty"));
    expect((await app.inject({ method: "DELETE", url: `${FILM}/files?path=empty&expectedRevision=0123456789abcdef` })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `${FILM}/files?path=gone.md&expectedRevision=0123456789abcdef` })).statusCode).toBe(409);
    expect(existsSync(join(film, "notes.md")) && existsSync(join(film, "empty"))).toBe(true);
  });
});

describe("an episode's journal says how to undo, as a film's does (ADR-0084)", () => {
  it("answers beside each event what puts it back, and it runs", async () => {
    const { app, episode, ask } = await gateway();
    const page = async (query = "") => {
      const res = await app.inject({ url: `${EPISODE}/journal${query}` });
      expect(res.statusCode, res.body).toBe(200);
      expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/channels/:channel/series/:series/episodes/:episode/journal"], res.json())).toEqual([]);
      return res.json() as { events: Array<Entry["event"]>; undo: Array<Undo | null> };
    };
    for (const content of ["one\n", "two\n"]) {
      expect((await app.inject({ method: "PUT", url: `${EPISODE}/files`, payload: { path: "brief.md", content } })).statusCode).toBe(200);
    }
    const { events, undo } = await page();
    expect(undo).toHaveLength(events.length);
    expect(undo[0]).toMatchObject({ kind: "delete", path: expect.stringContaining(`${EPISODE}/files?path=brief.md`) });
    expect(undo[1]).toMatchObject({ kind: "restore", path: `${EPISODE}/revisions/restore`, body: { id: events[1]!.data.previous } });
    await ask(undo[1]!);
    expect(await readFile(join(episode, "brief.md"), "utf-8")).toBe("one\n");
    // A page of its last event only is answered with that event's.
    const last = await page("?limit=1");
    expect(last.undo).toHaveLength(1);
    expect(last.undo[0]!.body).toMatchObject({ id: last.events[0]!.data.previous });
  });
});

describe("a file another process is changing (ADR-0084)", () => {
  it("is waited for by every route that changes one", async () => {
    const { app, root, film, upload } = await gateway();
    await writeFile(join(film, "notes.md"), "text\n");
    const kept = await app.inject({ method: "PUT", url: `${FILM}/files`, payload: { path: "notes.md", content: "more\n" } });
    const asks: Array<[string, () => Promise<{ statusCode: number; body: string }>]> = [
      ["a write", () => app.inject({ method: "PUT", url: `${FILM}/files`, payload: { path: "notes.md", content: "text two\n" } })],
      ["a restore", () => app.inject({ method: "POST", url: `${FILM}/revisions/restore`, payload: { path: "notes.md", id: kept.json().previousRevision } })],
      ["an upload", () => upload({ "notes.md": "up" })],
      ["a folder", () => app.inject({ method: "POST", url: `${FILM}/files`, payload: { path: "folder", kind: "directory" } })],
      ["a move", () => app.inject({ method: "POST", url: `${FILM}/move`, payload: { from: "notes.md", to: "moved.md" } })],
      ["a delete", () => app.inject({ method: "DELETE", url: `${FILM}/files?path=moved.md` })],
    ];
    for (const [name, ask] of asks) {
      // The film's folder, held by a process that died: a lock of everything in it, until it lapses.
      const until = Date.now() + 300;
      await writeFile(join(root, ".locks", "other.lock"), JSON.stringify({ token: "other", resource: await realpath(film), expiresAt: new Date(until).toISOString() }));
      const res = await ask();
      expect(res.statusCode, `${name}: ${res.body}`).toBeLessThan(300);
      expect(Date.now(), name).toBeGreaterThanOrEqual(until);
    }
    expect((await readdir(join(root, ".locks"))).filter((name) => name !== "moves")).toEqual([]);
  });

  it("moved onto the place of a file another process is making, stopped as it makes it: the person's stays", async () => {
    const { app, root, film } = await gateway();
    await writeFile(join(film, "mine.md"), "a person's\n");
    // Stopped just before the new file is given its name.
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import fsp from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const real = { ...fsp };
      for (const call of ["link", "rename"]) fsp[call] = async (from, to) => {
        if (String(to).endsWith("new.md")) { process.stdout.write("stopped\\n"); process.kill(process.pid, "SIGSTOP"); }
        return real[call](from, to);
      };
      syncBuiltinESMExports();
      const { writeFiles } = await import(${JSON.stringify(createRequire(import.meta.url).resolve("@studio/contracts/src/file-history.mjs"))});
      const result = await writeFiles({ root: ${JSON.stringify(root)}, unit: { channel: "tide", series: "_", episode: "_" }, origin: "agent", lockClock: { ttlMs: 1000 } },
        [{ path: "new.md", content: Buffer.from("the agent's") }]);
      process.stdout.write("ended " + result.outcome);
    `], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      let said = "";
      const ended = new Promise((resolve) => child.on("close", resolve));
      await new Promise<void>((resolve) => child.stdout.on("data", (chunk) => { said += chunk; if (said.includes("stopped")) resolve(); }));
      const res = await app.inject({ method: "POST", url: `${FILM}/move`, payload: { from: "mine.md", to: "new.md" } });
      expect(res.statusCode, res.body).toBe(200);
      child.kill("SIGCONT");
      await ended;
      expect(said).toContain("ended busy");
      expect(await readFile(join(film, "new.md"), "utf-8")).toBe("a person's\n");
      expect((await readdir(film)).filter((name) => name.includes(".sergio-") || name === "mine.md")).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("is refused 409 FILE_BUSY, retryable, when it does not come free", async () => {
    const app = Fastify();
    apps.push(app);
    registerErrorHandler(app);
    app.get("/write", (_request, reply) => refuseChange(reply, { outcome: "busy", path: "notes.md" }));
    const before = { path: "a.md", key: "a.md", revision: "0123456789abcdef", previous: null, size: 1, mtime: new Date(0) };
    app.get("/upload", (_request, reply) => refuseChange(reply, { outcome: "busy", path: "notes.md", written: [before] }));
    app.get("/move", async () => { throw new FilesBusyError(); });
    for (const [url, details] of [["/write", { path: "notes.md" }], ["/upload", { path: "notes.md", written: ["a.md"] }], ["/move", undefined]] as const) {
      const res = await app.inject({ url });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: "FILE_BUSY", retryable: true, ...(details ? { details } : {}) });
    }
  });
});

describe("a folder whose delete was killed midway (ADR-0084)", () => {
  it("is back when its place is listed, and no hidden name is ever listed", async () => {
    const { app, root, film } = await gateway();
    await mkdir(join(film, ".sub.99.1.sergio-removing"));
    await writeFile(join(film, ".sub.99.1.sergio-removing", "a.md"), "a");
    for (const what of ["write", "removed"]) await writeFile(join(film, `.b.md.99.2.sergio-${what}`), "b");
    await mkdir(join(root, ".locks"), { recursive: true });
    const lock = join(root, ".locks", "other.lock");
    const list = async (query = "") => (await app.inject({ url: `${FILM}/files${query}` })).json().entries.map((entry: { path: string }) => entry.path) as string[];
    // Its delete is under way in another process: left to it, and not waited for.
    await writeFile(lock, JSON.stringify({ token: "other", resource: join(await realpath(film), "sub"), expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    const during = await list("?recursive=true");
    expect(during.filter((path) => path.includes("sub") || path.includes(".sergio-"))).toEqual([]);
    await rm(lock);
    const after = await list("?recursive=true");
    expect(after).toEqual(expect.arrayContaining(["sub", "sub/a.md"]));
    expect(after.filter((path) => path.includes(".sergio-"))).toEqual([]);
    expect((await app.inject({ method: "POST", url: `${FILM}/files`, payload: { path: ".", kind: "directory" } })).statusCode).toBe(409);
  });
});

describe("the lines of one step share a correlation id (ADR-0084)", () => {
  it("two files uploaded at once are one step, undone and done again as one by the entries that share its id", async () => {
    const { app, film, entries, upload } = await gateway();
    await writeFile(join(film, "a.png"), "a1");
    await writeFile(join(film, "b.png"), "b1");
    await upload({ "a.png": "a2", "b.png": "b2" }, { "x-correlation-id": "step_00000000-0000-4000-8000-000000000001" });
    const text = async () => [await readFile(join(film, "a.png"), "utf-8"), await readFile(join(film, "b.png"), "utf-8")];
    /** Undo a step as the contract says: each of its entries' undo, newest first, under one new id. */
    const undoStep = async (id: string, as: string) => {
      const step = (await entries()).filter((entry) => entry.event.correlationId === id);
      expect(step).toHaveLength(2);
      for (const { undo } of step) {
        const res = await app.inject({ method: undo!.method, url: undo!.path, headers: { "x-correlation-id": as }, payload: undo!.body! });
        expect(res.statusCode, res.body).toBe(200);
      }
    };
    await undoStep("step_00000000-0000-4000-8000-000000000001", "step_00000000-0000-4000-8000-000000000002");
    expect(await text()).toEqual(["a1", "b1"]);
    await undoStep("step_00000000-0000-4000-8000-000000000002", "step_00000000-0000-4000-8000-000000000003");
    expect(await text()).toEqual(["a2", "b2"]);
  });

  it("carries an id made for a request that sent none, or one that is not of the shape the engine's have", async () => {
    const { newest, upload } = await gateway();
    await upload({ "a.png": "a" });
    expect((await newest()).event.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    await upload({ "a.png": "b" }, { "x-correlation-id": "x".repeat(129) });
    expect((await newest()).event.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("a tool's run in the history (ADR-0084, ADR-0085)", () => {
  const units = [
    { unit: { channel: "tide", series: "_", episode: "_" }, dir: "film" },
    { unit: { channel: "lessons", series: "physics", episode: "tides" }, dir: "episode" },
  ] as const;
  const contexts: RunContext[] = [
    { origin: "human", actor: "human", correlationId: "run_1" },
    { origin: "agent", actor: "pi", correlationId: "run_2" },
  ];

  it("its files' lines carry the run's context as it is, and undo; its own line has no undo", async () => {
    const made = await gateway();
    const { app, root } = made;
    for (const { unit, dir } of units) {
      await writeFile(join(made[dir], "notes.md"), "before\n");
      for (const context of contexts) {
        await withRunContext(context, async () => {
          const { origin, actor, correlationId } = runContext()!;
          const result = await writeFiles({ root, unit, origin, writer: actor, correlationId }, [{ path: "notes.md", content: Buffer.from(`${correlationId}\n`) }]);
          expect(result.outcome).toBe("written");
        });
        expect(await journalEdit(root, unit, {
          type: "tool-run", data: { tool: "pva_x", origin: context.origin, outcome: "completed", correlationId: context.correlationId, params: {} },
        }, undefined, context.correlationId)).toBe(true);
      }
      // Oldest first from the unit's own route, a film's spelled as a unit's too.
      const res = await app.inject({ url: `/api/channels/${unit.channel}/series/${unit.series}/episodes/${unit.episode}/journal` });
      expect(res.statusCode, res.body).toBe(200);
      const page = res.json() as { events: Array<Entry["event"] & { actor: string }>; undo: Array<Undo | null>; malformed: number };
      expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/channels/:channel/series/:series/episodes/:episode/journal"], page)).toEqual([]);
      expect(page.malformed).toBe(0);
      expect(page.undo).toHaveLength(page.events.length);
      const said = page.events.map((event, i) => [event.type, event.actor, event.data.origin, event.correlationId, page.undo[i]?.kind ?? null]);
      expect(said.slice(-4)).toEqual([
        ["file-changed", "human", "human", "run_1", "restore"], ["tool-run", "human", "human", "run_1", null],
        ["file-changed", "pi", "agent", "run_2", "restore"], ["tool-run", "gateway", "agent", "run_2", null],
      ]);
    }
    const res = await app.inject({ url: "/api/films/tide/journal" });
    expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/films/:film/journal"], res.json())).toEqual([]);
    const runs = (res.json().entries as Entry[]).filter((entry) => entry.event.type === "tool-run");
    expect(runs.map((entry) => entry.undo)).toEqual([null, null]);
  });
});

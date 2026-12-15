// ---------------------------------------------------------------------------
// The journal's routes and its feed, wired into a started gateway (#228)
// ---------------------------------------------------------------------------
// The routes and the feed have tests of their own, over a Fastify instance
// or a bus made for them; none of those fails when createGateway leaves them
// out. These go through a real started gateway: its routes answer the new
// shapes, and a line another writer appends to a journal is said on /events.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { JOURNAL_ROUTES, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const SKY = { channel: "tide", series: "010-shore", episode: "010-sky" };

describe("the journal in a started gateway", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  let before: { id: string };
  const savedRoot = process.env.AVG_LIBRARY_ROOT;
  const skyDir = () => join(root, "tide", "scenes", "010-shore", "shots", "010-sky");

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-journal-wiring-"));
    keys = mkdtempSync(join(tmpdir(), "gw-journal-wiring-keys-"));
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    before = (await appendJournalEvent(skyDir(), { type: "approval-requested", actor: "runtime", episode: SKY, data: { stageId: "plan", note: "before" } }))!;
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  const get = async (path: string) => {
    const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  it("answers a unit's journal and a film's in their shapes", async () => {
    const unit = await get("/api/channels/tide/series/010-shore/episodes/010-sky/journal?limit=5");
    expect(unit.status).toBe(200);
    expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/channels/:channel/series/:series/episodes/:episode/journal"], unit.body)).toEqual([]);
    expect(unit.body).toMatchObject({ unit: "tide/010-shore/010-sky", malformed: 0, earlier: null });
    expect((unit.body.events as Array<{ id: string }>).map((e) => e.id)).toContain(before.id);
    expect((await get("/api/channels/tide/series/010-shore/episodes/010-sky/journal?limit=0")).status).toBe(400);

    const film = await get("/api/films/tide/journal?limit=5");
    expect(film.status).toBe(200);
    expect(validateJournalAnswer(JOURNAL_ROUTES["GET /api/films/:film/journal"], film.body)).toEqual([]);
    expect((film.body.entries as Array<{ unit: string; event: { id: string } }>).map((e) => [e.unit, e.event.id]))
      .toContainEqual(["tide/010-shore/010-sky", before.id]);
  });

  it("says on /events a line another writer appends, once, and not the line there at the start", async () => {
    const response = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const said: Array<Record<string, unknown>> = [];
    let buffer = "";
    let written: { id: string } | null = null;
    const deadline = Date.now() + 20_000;
    // One read at a time: a read left waiting when the timer wins is the one
    // waited for next, so no chunk is lost.
    let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    try {
      while (Date.now() < deadline) {
        pending ??= reader.read();
        const read = await Promise.race([
          pending,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
        ]);
        if (read) {
          pending = null;
          if (read.done) break;
          buffer += decoder.decode(read.value, { stream: true });
        }
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
          buffer = buffer.slice(end + 2);
          if (data) said.push(JSON.parse(data) as Record<string, unknown>);
        }
        if (!written && said.length > 0) {
          written = (await appendJournalEvent(skyDir(), { type: "approval-requested", actor: "runtime", episode: SKY, data: { stageId: "plan", note: "after" } }))!;
        }
        const lines = said.filter((e) => e.type === "journal.appended");
        if (written && lines.length > 0) {
          // A moment more, for a second saying of it.
          await new Promise((done) => setTimeout(done, 1200));
          break;
        }
      }
    } finally {
      await reader.cancel();
    }
    expect(written).not.toBeNull();
    // Whatever else arrived meanwhile (the watcher's own reading), the lines said are this one, once.
    const lines = said.filter((e) => e.type === "journal.appended");
    expect(lines.map((e) => [e.channel, (e.data as { unit: string }).unit, ((e.data as { entry: { id: string } }).entry).id]))
      .toEqual([["pipeline", "tide/010-shore/010-sky", written!.id]]);
  });
});

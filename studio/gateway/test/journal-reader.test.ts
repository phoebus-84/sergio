// ---------------------------------------------------------------------------
// The journals' reader keeps what it indexed, and no more than its bound (#228)
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdtemp, open, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { JournalReader } from "../src/journal/reader.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function unitWith(lines: number) {
  const dir = await mkdtemp(join(tmpdir(), "gw-journal-reader-"));
  roots.push(dir);
  const ref = { channel: "lessons", series: "physics", episode: "tides" };
  const ids: string[] = [];
  for (let n = 0; n < lines; n += 1) {
    const written = await appendJournalEvent(dir, { type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief", note: `n${n}` } });
    ids.push(written!.id);
  }
  return { file: join(dir, "journal", "events.jsonl"), ids };
}

describe("JournalReader", () => {
  it("keeps the lines of no more journals than its bound in bytes, a summary of the others, and drops only tables left idle", async () => {
    const a = await unitWith(3);
    const b = await unitWith(3);
    const probe = new JournalReader();
    await probe.current(a.file);
    const one = probe.tableBytes;
    expect(one).toBeGreaterThan(0);
    let clock = 0;
    const reader = new JournalReader({ maxBytes: one + one / 2, idleMs: 1000, now: () => clock });
    expect((await reader.current(a.file))!.indexed).toBe(true);
    const ib = (await reader.current(b.file))!;
    // b does not fit while a was read lately: b keeps its summary, a its lines.
    expect([ib.indexed, ib.count, reader.indexedJournals, reader.tableBytes]).toEqual([false, 3, 1, one]);
    const backwards = [];
    for await (const line of reader.backwards(ib)) backwards.push(line.event()!.id);
    expect(backwards).toEqual([...b.ids].reverse());
    // Read again unchanged, the summary is served as it is: nothing of the file is read.
    const before = reader.bytesRead;
    expect((await reader.current(b.file))!.indexed).toBe(false);
    expect(reader.bytesRead).toBe(before);
    // Once a is idle, b's lines fit in its place; a keeps its summary.
    clock = 2000;
    expect((await reader.current(b.file))!.indexed).toBe(true);
    const ia = (await reader.current(a.file))!;
    expect([ia.indexed, ia.count, reader.indexedJournals]).toEqual([false, 3, 1]);
    expect(reader.tableBytes).toBeLessThanOrEqual(reader.maxBytes);
  });

  it("keeps the index of a journal that did not change, and reads on from where it stopped when one grew", async () => {
    const reader = new JournalReader();
    const { file, ids } = await unitWith(2);
    const first = (await reader.current(file))!;
    expect(await reader.current(file)).toBe(first);
    const ref = { channel: "lessons", series: "physics", episode: "tides" };
    const more = await appendJournalEvent(join(file, "..", ".."), { type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief" } });
    const grown = (await reader.current(file))!;
    expect(grown).toBe(first);
    expect(grown.count).toBe(3);
    expect((await reader.events(grown, [0, 1, 2])).map((e) => e.id)).toEqual([...ids, more!.id]);
  });
});

describe("a film over the reader's bound (#228)", () => {
  it("is paged as a film within it is, and read again it reads its pages, not its journals whole", async () => {
    const { createFilm, createScene, createShot } = await import("@studio/film");
    const Fastify = (await import("fastify")).default;
    const { registerJournalRoutes } = await import("../src/routes/journal.js");
    const { buildJournalEvent } = await import("@studio/contracts/src/journal.mjs");
    const { stat, writeFile } = await import("node:fs/promises");
    const root = await mkdtemp(join(tmpdir(), "gw-journal-bound-"));
    roots.push(root);
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    const files: string[] = [];
    const pad = "x".repeat(200);
    for (let n = 0; n < 6; n += 1) {
      const shot = `0${n}0-shot`;
      createShot(root, { film: "tide", scene: "010-shore", slug: shot, title: shot, source: "generated" });
      const ref = { channel: "tide", series: "010-shore", episode: shot };
      const lines = [];
      for (let i = 0; i < 1000; i += 1) {
        lines.push(JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "plan", note: `${n}-${i}-${pad}` } })));
      }
      const file = join(root, "tide", "scenes", "010-shore", "shots", shot, "journal", "events.jsonl");
      await writeFile(file, `${lines.join("\n")}\n`);
      files.push(file);
    }
    const probe = new JournalReader();
    await probe.current(files[0]!);
    const bounded = new JournalReader({ maxBytes: probe.tableBytes * 2 });
    const apps = await Promise.all([bounded, new JournalReader()].map(async (reader) => {
      const app = Fastify();
      registerJournalRoutes(app, { root, reader });
      await app.ready();
      return app;
    }));
    const page = async (app: (typeof apps)[number], query: string) => {
      const response = await app.inject({ method: "GET", url: `/api/films/tide/journal?${query}` });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as { entries: Array<{ unit: string; event: { id: string } }>; earlier: string | null };
    };

    const first = await page(apps[0]!, "limit=50");
    const whole = (await Promise.all(files.map((file) => stat(file)))).reduce((sum, s) => sum + s.size, 0);
    const kept = (await Promise.all(files.map((file) => bounded.current(file)))).filter((index) => !index!.indexed).length;
    expect(kept).toBeGreaterThanOrEqual(3);
    // Read again: what it reads is its page from the end of each file, not the files.
    const read = bounded.bytesRead;
    const again = await page(apps[0]!, "limit=50");
    expect(again).toEqual(first);
    const perFile = (bounded.bytesRead - read) / files.length;
    expect(perFile).toBeLessThan(whole / files.length / 2);

    // And every page, to the first event, is the one a reader with room for all answers.
    for (const limit of [50, 7]) {
      let cursor = "";
      const seen: string[][] = [[], []];
      for (;;) {
        const [a, b] = [await page(apps[0]!, `limit=${limit}${cursor}`), await page(apps[1]!, `limit=${limit}${cursor}`)];
        expect(a).toEqual(b);
        seen[0]!.push(...a.entries.map((e) => `${e.unit} ${e.event.id}`));
        if (!a.earlier) break;
        cursor = `&before=${encodeURIComponent(a.earlier)}`;
      }
      expect(seen[0]).toHaveLength(6000);
    }
    // A unit's page of a journal whose lines are not kept is the same too.
    for (const query of ["", "?limit=3", "?type=approval-requested&limit=10"]) {
      const url = `/api/channels/tide/series/010-shore/episodes/050-shot/journal${query}`;
      const [a, b] = await Promise.all(apps.map(async (app) => (await app.inject({ method: "GET", url })).json()));
      expect(a).toEqual(b);
      const back = `/api/channels/tide/series/010-shore/episodes/050-shot/journal?limit=5&before=${encodeURIComponent(a.earlier)}`;
      const [c, d] = await Promise.all(apps.map(async (app) => (await app.inject({ method: "GET", url: back })).json()));
      expect(c).toEqual(d);
      expect(c.events).toHaveLength(5);
    }
    await Promise.all(apps.map((app) => app.close()));
  });
});

describe("what the reader holds to (#228)", () => {
  const ref = { channel: "lessons", series: "physics", episode: "tides" };
  const line = (note: string) => JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief", note } }));
  const ids = async (reader: JournalReader, file: string) => {
    const index = (await reader.current(file))!;
    if (!index.indexed) throw new Error("not indexed");
    return (await reader.events(index, [...Array(index.count).keys()])).map((e) => e.id);
  };

  it("counts once a last line that is no event, when the file grows after it", async () => {
    const { file } = await unitWith(1);
    await appendFile(file, `{"not":"an event"}`);
    const reader = new JournalReader();
    expect((await reader.current(file))!.malformed).toBe(1);
    await appendFile(file, `\n${line("after")}\n{half`);
    expect((await reader.current(file))!.malformed).toBe(1);
    // A last line that does not parse yet is one being written: counted once it ends, once.
    await appendFile(file, `\n`);
    const index = (await reader.current(file))!;
    expect([index.malformed, index.count]).toEqual([2, 2]);
  });

  it("reads again a journal changed at its size and its mtime, by its ctime", async () => {
    const { file } = await unitWith(3);
    // A time a file system keeps exactly, to be put back exactly.
    const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    const atime = mtime;
    await utimes(file, atime, mtime);
    const reader = new JournalReader();
    const before = (await reader.current(file))!;
    expect(before.malformed).toBe(0);
    await new Promise((done) => setTimeout(done, 20));
    // The first line replaced by one of its length that is no event, the mtime put back.
    const text = await readFile(file, "utf-8");
    const first = text.slice(0, text.indexOf("\n"));
    await writeFile(file, `${"{" + "\"x\":\"" + "y".repeat(first.length - 8) + "\"}"}${text.slice(first.length)}`);
    await utimes(file, atime, mtime);
    expect([(await stat(file)).size, (await stat(file)).mtimeMs]).toEqual([text.length, mtime.getTime()]);
    const after = (await reader.current(file))!;
    expect([after.malformed, after.count]).toEqual([1, 2]);
  });

  it("reads whole again a last line with no end of line once the file grows, not twice", async () => {
    const { file, ids: written } = await unitWith(1);
    const last = line("last");
    await appendFile(file, last);
    const reader = new JournalReader();
    expect(await ids(reader, file)).toEqual([written[0], JSON.parse(last).id]);
    const next = line("next");
    await appendFile(file, `\n${next}\n`);
    expect(await ids(reader, file)).toEqual([written[0], JSON.parse(last).id, JSON.parse(next).id]);
  });

  it("reads whole again a journal rewritten larger in place, whose old end is no longer an end of line", async () => {
    const { file } = await unitWith(2);
    const reader = new JournalReader();
    expect((await reader.current(file))!.count).toBe(2);
    const size = (await stat(file)).size;
    // The same inode, written over: a longer first line moves every end of line.
    const lines = [line(`a${"z".repeat(40)}`), line("b"), line("c")];
    const handle = await open(file, "r+");
    await handle.write(`${lines.join("\n")}\n`, 0);
    await handle.close();
    expect((await stat(file)).size).toBeGreaterThan(size);
    const text = await readFile(file);
    expect(text[size - 1]).not.toBe(0x0a);
    expect(await ids(reader, file)).toEqual(lines.map((l) => JSON.parse(l).id));
    expect((await reader.current(file))!.malformed).toBe(0);
  });

  it("serves no line that is no longer the one it read: a journal changed between its reading and its page is refused", async () => {
    const { file } = await unitWith(2);
    const reader = new JournalReader();
    const index = (await reader.current(file))!;
    // Rewritten with other events at the same places.
    const text = await readFile(file, "utf-8");
    const other = text.split("\n").filter(Boolean).map((l) => {
      const event = JSON.parse(l);
      return JSON.stringify({ ...event, id: buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief" } }).id });
    });
    await writeFile(file, `${other.join("\n")}\n`);
    await expect(reader.events(index, [0, 1])).rejects.toThrow(/changed while it was read/);
  });
});

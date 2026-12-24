// ---------------------------------------------------------------------------
// The journals' reader keeps what it indexed, and no more than its bound (#228)
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, open, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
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
    // Long lines among short ones: half a megabyte a journal, eight times what is read at once, in 300 lines. The
    // test's time is its pages, one for each seven lines and asked of two readers, and nothing it holds needs more lines.
    const LINES = 300;
    const pads = ["x".repeat(200), "x".repeat(2500)];
    for (let n = 0; n < 6; n += 1) {
      const shot = `0${n}0-shot`;
      createShot(root, { film: "tide", scene: "010-shore", slug: shot, title: shot, source: "generated" });
      const ref = { channel: "tide", series: "010-shore", episode: shot };
      const lines = [];
      for (let i = 0; i < LINES; i += 1) {
        lines.push(JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: ref, correlationId: `step_${i % 30 === 7 ? "rare" : "often"}`, data: { stageId: "plan", note: `${n}-${i}-${pads[i % 2]}` } })));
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
      expect(seen[0]).toHaveLength(6 * LINES);
    }
    // The events of one step alone, page after page, are each of them once, whether the lines are kept or not.
    for (const app of apps) {
      const seen: string[] = [];
      let cursor = "";
      for (;;) {
        const { entries, earlier } = await page(app, `limit=7&correlationId=step_rare${cursor}`);
        seen.push(...entries.map((e) => e.event.id));
        expect(entries.every((e) => (e.event as { correlationId?: string }).correlationId === "step_rare")).toBe(true);
        if (!earlier) break;
        cursor = `&before=${encodeURIComponent(earlier)}`;
      }
      expect(seen).toHaveLength(60);
      expect(new Set(seen).size).toBe(60);
      expect([...seen].sort().reverse()).toEqual(seen);
    }
    // A unit's page of a journal whose lines are not kept is the same too.
    for (const query of ["", "?limit=3", "?type=approval-requested&limit=10", "?limit=5&correlationId=step_rare"]) {
      const url = `/api/channels/tide/series/010-shore/episodes/050-shot/journal${query}`;
      const [a, b] = await Promise.all(apps.map(async (app) => (await app.inject({ method: "GET", url })).json()));
      expect(a).toEqual(b);
      const back = `/api/channels/tide/series/010-shore/episodes/050-shot/journal?limit=5${query.includes("correlationId") ? "&correlationId=step_rare" : ""}&before=${encodeURIComponent(a.earlier)}`;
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

describe("a journal whose lines are not in the order of their ids, over the reader's bound (#228)", () => {
  // Journals are merged with git's union merge (ADR-0045): two branches'
  // blocks of lines can sit in either order, and writers' clocks disagree.
  // Whatever the order of a journal's lines, the pages of a reader that keeps
  // none of them are those of one that keeps them all, entry for entry, on
  // both routes, at any limit.
  const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const encode = (value: number, length: number) => {
    let out = "";
    for (let i = 0; i < length; i += 1) {
      out = CROCKFORD[value % 32]! + out;
      value = Math.floor(value / 32);
    }
    return out;
  };
  const BASE = Date.UTC(2026, 0, 1);
  /** An id of a millisecond after BASE, with `n` for its random part. */
  const idOf = (ms: number, n: number) => `evt_${encode(BASE + ms, 10)}${encode(n, 16)}`;
  type Spec = Array<[number, number]>;
  const range = (count: number, ms: (i: number) => number, n: (i: number) => number): Spec =>
    Array.from({ length: count }, (_, i) => [ms(i), n(i)] as [number, number]);
  const pad = "p".repeat(300);

  /** Each unit's lines, by the ids they carry, in the order of the file. */
  const shapes: Record<string, Spec> = {
    // The film's journal: in order.
    film: range(300, (i) => i * 10, (i) => i),
    // Two blocks swapped: the newer branch's lines first, the older's appended after.
    scene: [...range(400, (i) => 100_000 + i, (i) => i), ...range(400, (i) => 50_000 + i, (i) => i)],
    // Two branches interleaved by blocks of 40, their times overlapping.
    "010-interleaved": Array.from({ length: 10 }, (_, b) => range(40, (i) => (b % 2 === 0 ? 20_000 : 20_003) + (b >> 1) * 400 + i * 10, (i) => b * 100 + i)).flat(),
    // In order, and one stray line, older than all, at the end.
    "020-stray": [...range(500, (i) => 30_000 + i, (i) => i), [1, 0]],
    // One millisecond for all: a swap told by the ids' random part alone.
    "030-same-ms": [...range(300, () => 70_000, (i) => 1000 + i), ...range(300, () => 70_000, (i) => i)],
    // In order.
    "040-plain": range(300, (i) => 60_000 + i * 3, (i) => i),
  };

  async function film() {
    const { createFilm, createScene, createShot } = await import("@studio/film");
    const root = await mkdtemp(join(tmpdir(), "gw-journal-order-"));
    roots.push(root);
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    const folders: Record<string, { dir: string; ref: { channel: string; series: string; episode: string } }> = {
      film: { dir: join(root, "tide"), ref: { channel: "tide", series: "_", episode: "_" } },
      scene: { dir: join(root, "tide", "scenes", "010-shore"), ref: { channel: "tide", series: "010-shore", episode: "_" } },
    };
    for (const shot of Object.keys(shapes).filter((name) => /^\d/.test(name))) {
      createShot(root, { film: "tide", scene: "010-shore", slug: shot, title: shot, source: "generated" });
      folders[shot] = { dir: join(root, "tide", "scenes", "010-shore", "shots", shot), ref: { channel: "tide", series: "010-shore", episode: shot } };
    }
    for (const [name, spec] of Object.entries(shapes)) {
      const { dir, ref } = folders[name]!;
      const lines = spec.map(([ms, n], i) => {
        const type = i % 3 === 0 ? "approval-granted" : "approval-requested";
        const event = buildJournalEvent({ type, actor: "runtime", episode: ref, data: { stageId: "plan", note: `${name}-${i}-${pad}` } });
        return JSON.stringify({ ...event, id: idOf(ms, n) });
      });
      await mkdir(join(dir, "journal"), { recursive: true });
      await writeFile(join(dir, "journal", "events.jsonl"), `${lines.join("\n")}\n`);
    }
    return { root, folders };
  }

  it("pages the film and each unit as a reader that keeps every line does", async () => {
    const Fastify = (await import("fastify")).default;
    const { registerJournalRoutes } = await import("../src/routes/journal.js");
    const { root, folders } = await film();
    const bounded = new JournalReader({ maxBytes: 1 });
    const apps = await Promise.all([bounded, new JournalReader()].map(async (reader) => {
      const app = Fastify();
      registerJournalRoutes(app, { root, reader });
      await app.ready();
      return app;
    }));
    const get = async (app: (typeof apps)[number], url: string) => {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as { entries?: Array<{ unit: string; event: { id: string } }>; events?: Array<{ id: string }>; earlier: string | null };
    };
    /** Every page from the newest, both readers side by side; what the bounded one said. */
    const walk = async (url: string, limit: number) => {
      const said: string[] = [];
      let cursor = "";
      for (;;) {
        const [a, b] = [await get(apps[0]!, `${url}limit=${limit}${cursor}`), await get(apps[1]!, `${url}limit=${limit}${cursor}`)];
        expect(a).toEqual(b);
        said.push(...(a.entries?.map((e) => `${e.unit} ${e.event.id}`) ?? a.events!.map((e) => e.id)));
        if (!a.earlier) return said;
        cursor = `&before=${encodeURIComponent(a.earlier)}`;
      }
    };
    const total = Object.values(shapes).reduce((sum, spec) => sum + spec.length, 0);
    for (const limit of [7, 50, 200]) expect(await walk("/api/films/tide/journal?", limit)).toHaveLength(total);
    for (const [name, spec] of Object.entries(shapes)) {
      const { ref } = folders[name]!;
      const url = `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}/journal?`;
      for (const limit of [7, 200]) expect(await walk(url, limit)).toHaveLength(spec.length);
      expect(await walk(`${url}type=approval-granted&`, 50)).toHaveLength(Math.ceil(spec.length / 3));
    }
    // The bounded reader kept no line: it answered every page from the files.
    expect(bounded.indexedJournals).toBe(0);
    await Promise.all(apps.map((app) => app.close()));
  });
});

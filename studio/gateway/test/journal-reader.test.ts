// ---------------------------------------------------------------------------
// The journals' reader keeps what it indexed, and no more than its bound (#228)
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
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

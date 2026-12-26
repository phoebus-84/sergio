// ---------------------------------------------------------------------------
// A journal removed and made again is another journal (#391)
// ---------------------------------------------------------------------------
// A disk may give the new file the inode of the old one, and lines as long put
// an end of line where the old file ended: neither says that it only grew. And
// one made again while a request reads it is begun again from, once. (That a
// file which cannot be opened for another reason is not taken for one replaced
// is not held here: it would cost a second try, and no answer. Nor that a
// listing leaves its own unit out of the ledgers by its name, not as the first
// of them: it is the first unless its folder is gone, and then the listing is
// refused before a ledger is read.)
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent, ulid } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { moneyOfRun } from "../src/generations/spends.js";
import { JournalReader, JournalReplaced, JournalUnreadable, begunAgain, type JournalIndex } from "../src/journal/reader.js";
import { registerGenerationRoutes } from "../src/routes/generations.js";
import { registerJournalRoutes } from "../src/routes/journal.js";
import { registerSeriesRoutes } from "../src/routes/series.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "gw-journal-remade-"));
  roots.push(root);
  return root;
}

const REF = { channel: "lessons", series: "physics", episode: "tides" };
const FILM = { channel: "tide", series: "_", episode: "_" };
type Ref = typeof REF;

/** A run's first line, as long whatever the run: its ids and its time are of one length. */
const started = (ref: Ref, run = `run_${ulid()}`, prompt = "a lamp") => {
  const event = buildJournalEvent({
    type: "tool-run-started", actor: "human", episode: ref, correlationId: run,
    data: { tool: "pva_generate_image", origin: "human", params: { sceneId: "s1", prompt }, assets: [{ asset: "assets/images/s1", kind: "image" }] },
  });
  return { id: event.id, run, line: `${JSON.stringify(event)}\n` };
};
const textOf = (lines: { line: string }[]) => lines.map(({ line }) => line).join("");

const idsOf = async (reader: JournalReader, file: string) => {
  const index = (await reader.current(file))!;
  return (await reader.events(index, [...Array(index.count).keys()])).map(({ id }) => id);
};

describe("a journal removed and made again between two readings", () => {
  const journal = async (lines: { line: string }[]) => {
    const file = join(await scratch(), "events.jsonl");
    writeFileSync(file, textOf(lines));
    return file;
  };

  it("is read as a new one, though it has the old one's inode and an end of line where that one ended", async () => {
    const old = [started(REF), started(REF)];
    const made = [started(REF), started(REF), started(REF)];
    const file = await journal(old);
    const { size } = statSync(file);
    const reader = new JournalReader();
    // Again until the disk gives the inode back; on one that never does (some
    // number each file anew) it is written over, which is the same to a reader.
    for (let tries = 0, same = false; !same; tries += 1) {
      writeFileSync(file, textOf(old));
      const { ino } = statSync(file);
      expect(await idsOf(reader, file)).toEqual(old.map(({ id }) => id));
      if (tries < 200) rmSync(file);
      writeFileSync(file, textOf(made));
      same = statSync(file).ino === ino;
    }
    expect(textOf(made)[size - 1]).toBe("\n");
    expect(statSync(file).size).toBeGreaterThan(size);

    const index = (await reader.current(file))!;
    expect([...Array(index.count).keys()].map((place) => index.idAt(place))).toEqual(made.map(({ id }) => id));
    expect(await idsOf(reader, file)).toEqual(made.map(({ id }) => id));
  });

  it("and one that only grew is read from where it was, after a check no longer for a longer journal or a longer line", async () => {
    const more = started(REF);
    const read: number[] = [];
    for (const lines of [[started(REF)], [...Array(3_000)].map(() => started(REF)), [started(REF), started(REF, undefined, "a lamp ".repeat(20_000))]]) {
      const file = await journal(lines);
      const reader = new JournalReader();
      await reader.current(file);
      const before = reader.bytesRead;
      appendFileSync(file, more.line);
      expect((await reader.current(file))!.count).toBe(lines.length + 1);
      read.push(reader.bytesRead - before - Buffer.byteLength(more.line));
    }
    // The start of the last line, and the byte that ends it.
    for (const bytes of read) expect(bytes).toBeLessThanOrEqual(513);
  });
});

describe("what says that a journal only grew", () => {
  const written = async (text: string) => {
    const file = join(await scratch(), "events.jsonl");
    writeFileSync(file, text);
    return file;
  };
  /** Written over: its inode is the one it had, on any disk. */
  const over = async (reader: JournalReader, old: string, made: string) => {
    const file = await written(old);
    await reader.current(file);
    writeFileSync(file, made);
    return (await reader.current(file))!;
  };
  /** What a refresh reads once `more` is appended, besides `more`. */
  const besides = async (reader: JournalReader, file: string, more: string) => {
    await reader.current(file);
    const before = reader.bytesRead;
    appendFileSync(file, more);
    await reader.current(file);
    return reader.bytesRead - before - Buffer.byteLength(more);
  };

  it.each([["no event", (length: number) => `${"x".repeat(length - 1)}\n`], ["empty lines", (length: number) => "\n".repeat(length)]])("is not an end of line after %s: the events in its place are read", async (_what, held) => {
    const made = [started(REF), started(REF)];
    const index = await over(new JournalReader(), held(made[0]!.line.length), textOf(made));
    expect([index.count, index.malformed]).toEqual([2, 0]);
  });

  it("and a journal with no event in it yet costs no more for its length", async () => {
    const file = await written(`{"not":"an event"}\n`.repeat(20_000));
    const reader = new JournalReader();
    for (const more of [`{"nor":"this"}\n`, `{"nor":"that"}\n`]) expect(await besides(reader, file, more)).toBeLessThanOrEqual(513);
    expect((await reader.current(file))!.malformed).toBe(20_002);
  });

  it.each([["kept", undefined], ["not kept, for the bound", 1]])("is the last line of the last reading, not of the first: its lines %s", async (_what, maxBytes) => {
    // More of them than the check reads, so that reading them again is told.
    const first = [...Array(20)].map(() => started(REF));
    const [second, other, third] = [started(REF), started(REF), started(REF)];
    const reader = new JournalReader(maxBytes === undefined ? {} : { maxBytes });
    const file = await written(textOf(first));
    expect(await besides(reader, file, second!.line)).toBeLessThanOrEqual(513);
    // What the first reading ended with is the same, and the last read is not.
    const made = [...first, other!, third!];
    writeFileSync(file, textOf(made));
    const index = (await reader.current(file))!;
    expect(index.count).toBe(made.length);
    const found: string[] = [];
    for await (const { id } of reader.backwards(index)) found.unshift(id);
    expect(found).toEqual(made.map(({ id }) => id));
    if (index.indexed) expect(found.map((_id, place) => index.idAt(place))).toEqual(found);
  });

  it("is the last event, whatever lines that are none came after it", async () => {
    const [old, made, next] = [started(REF), started(REF), started(REF)];
    const index = await over(new JournalReader(), `${old!.line}{half\n`, `${made!.line}{half\n${next!.line}`);
    expect([index.idAt(0), index.idAt(1), index.count, index.malformed]).toEqual([made!.id, next!.id, 2, 1]);
  });

  it("is its end of line too: a line after the last event that is longer now is read whole", async () => {
    const [event, next] = [started(REF), started(REF)];
    const index = await over(new JournalReader(), `${event!.line}{"a":1}\n`, `${event!.line}{"a":1,"b":2}\n${next!.line}`);
    expect([index.count, index.malformed]).toEqual([2, 1]);
  });

  it("is held though more than a reading at a time came after it", async () => {
    const file = await written(`${started(REF).line}${"x".repeat(3 << 20)}\n`);
    expect(await besides(new JournalReader(), file, started(REF).line)).toBeLessThanOrEqual(513);
  });

  it("and what its lines cost is counted once, however often it grew", async () => {
    const file = await written(started(REF).line);
    const reader = new JournalReader();
    for (let i = 0; i < 5; i += 1) {
      const index = (await reader.current(file))!;
      expect(reader.tableBytes).toBe(index.table!.bytes);
      appendFileSync(file, textOf([...Array(20)].map(() => started(REF))));
    }
  });
});

describe("a journal whose lines are dropped for another's", () => {
  it("is still the one it was read as", async () => {
    const root = await scratch();
    const [one, other] = [join(root, "one.jsonl"), join(root, "other.jsonl")];
    for (const file of [one, other]) writeFileSync(file, textOf([started(REF), started(REF)]));
    const probe = new JournalReader();
    await probe.current(one);
    let clock = 0;
    const reader = new JournalReader({ maxBytes: probe.tableBytes, idleMs: 10, now: () => clock });
    const { origin, indexed } = (await reader.current(one))!;
    clock += 10;
    await reader.current(other);
    const now = (await reader.current(one))!;
    expect([indexed, now.indexed]).toEqual([true, false]);
    expect(now.origin).toBe(origin);
  });
});

describe("a reading is begun again", () => {
  const times = async (error: Error) => {
    let asked = 0;
    await expect(begunAgain(async () => { asked += 1; throw error; })).rejects.toBe(error);
    return asked;
  };
  it("once for a journal replaced, and never for one that cannot be read, nor for a fault", async () => {
    expect(await times(new JournalReplaced("it changed while it was read"))).toBe(2);
    expect(await times(new JournalUnreadable("it may not be read (EACCES)"))).toBe(1);
    expect(await times(new TypeError("a fault"))).toBe(1);
  });
});

/** A reader in whose way the journal is made again, just before it reads the lines it has been asked for. */
class Overtaken extends JournalReader {
  /** How many times the lines were asked for. */
  asked = 0;
  constructor(private readonly meanwhile: (asked: number) => void) { super(); }
  private overtake(places: readonly number[]): void {
    if (places.length > 0) this.meanwhile(this.asked += 1);
  }
  override events(index: JournalIndex, places: number[]) {
    this.overtake(places);
    return super.events(index, places);
  }
  override eventsNear(index: JournalIndex, places: readonly number[]) {
    this.overtake(places);
    return super.eventsNear(index, places);
  }
}

describe("a journal made again while a request reads it", () => {
  const run = `run_${ulid()}`;
  const spend = (ref: Ref) => ({ line: `${JSON.stringify(buildJournalEvent({ type: "spend-reserved", actor: "human", episode: ref, correlationId: run, data: { reserveId: `rsv_${ulid()}`, capability: "image.generate", provider: "fal", purpose: "image s1", estimate: { currency: "USD", micros: 25_000 } } }))}\n` });

  /** A library whose unit's journal is made again before the first reading of its lines, or before each. */
  async function library(ref: Ref, each: boolean) {
    const root = await scratch();
    if (ref === FILM) createFilm(root, { slug: "tide", title: "Tide" });
    const file = join(episodePath(root, ref.channel, ref.series, ref.episode), JOURNAL_RELATIVE_PATH);
    mkdirSync(join(file, ".."), { recursive: true });
    const write = () => {
      const lines = [started(ref, run), started(ref, run), started(ref, run)];
      writeFileSync(file, textOf([...lines, spend(ref)]));
      return lines.map(({ id }) => id);
    };
    let ids = write();
    // A loop with no end would ask on: it is told here.
    const reader = new Overtaken((asked) => { if (asked > 20) throw new Error("asked without an end"); if (each || asked === 1) ids = write(); });
    const app = Fastify();
    registerGenerationRoutes(app, { root, reader, hashOf: async () => "0".repeat(64), live: () => null });
    registerJournalRoutes(app, { root, reader });
    const get = async (url: string) => {
      const res = await app.inject({ method: "GET", url });
      return { status: res.statusCode, body: res.json() };
    };
    return { root, reader, get, ids: () => ids };
  }
  const UNIT = "/api/channels/lessons/series/physics/episodes/tides";
  const WORDS = "The journal of lessons/physics/tides cannot be read: it changed while it was read.";

  it("the listing of generations begins again from it", async () => {
    const { get, ids } = await library(REF, false);
    const { status, body } = await get(`${UNIT}/generations`);
    expect([status, body.message]).toEqual([200, undefined]);
    expect(body.generations).toMatchObject([{ run, asset: "assets/images/s1", reserved: { micros: 25_000 } }]);
    expect(ids()).toHaveLength(3);
  });

  it.each(["", "?type=tool-run-started", `?correlationId=${run}`])("the unit's journal does: journal%s", async (query) => {
    const { get, ids } = await library(REF, false);
    const { status, body } = await get(`${UNIT}/journal${query}`);
    expect([status, body.message]).toEqual([200, undefined]);
    expect(body.events.map(({ id }: { id: string }) => id).slice(0, 3)).toEqual(ids());
  });

  it.each(["", `?correlationId=${run}`])("the film's journal does: journal%s", async (query) => {
    const { get, ids } = await library(FILM, false);
    const { status, body } = await get(`/api/films/tide/journal${query}`);
    expect([status, body.unread]).toEqual([200, []]);
    const listed = body.entries.map(({ event }: { event: { id: string } }) => event.id);
    expect(listed).toHaveLength(4);
    expect(listed).toEqual(expect.arrayContaining(ids()));
  });

  it("another unit's, looked in for a step, is counted anew", async () => {
    const { root, get } = await library(REF, false);
    mkdirSync(join(episodePath(root, "lessons", "physics", "moons"), "journal"), { recursive: true });
    const { status, body } = await get(`/api/channels/lessons/series/physics/episodes/moons/journal?correlationId=${run}`);
    expect([status, body.elsewhere]).toEqual([200, [{ unit: "lessons/physics/tides", level: "episode", events: 4 }]]);
  });

  it("what a run spent is read from it", async () => {
    const { root, reader } = await library(REF, false);
    expect(await moneyOfRun(reader, root, REF, run)).toMatchObject({ reserved: { micros: 25_000 } });
  });

  it("and one that is another at each reading is refused in words, after beginning again once", async () => {
    for (const path of ["generations", "journal", `journal?correlationId=${run}`]) {
      const { get, reader } = await library(REF, true);
      const { status, body } = await get(`${UNIT}/${path}`);
      expect([path, status, body.error, body.message]).toEqual([path, 500, "JOURNAL_UNREADABLE", WORDS]);
      expect(reader.asked, path).toBeLessThanOrEqual(4);
    }
    for (const query of ["", `?correlationId=${run}`]) {
      const { get } = await library(FILM, true);
      const { status, body } = await get(`/api/films/tide/journal${query}`);
      expect([status, body.entries, body.unread]).toEqual([200, [], [{ unit: "tide/_/_", reason: "it changed while it was read" }]]);
    }
    const { root, reader } = await library(REF, true);
    expect(await moneyOfRun(reader, root, REF, run)).toEqual({ reserved: null, settled: null });
  });
});

/** A reader that says each time it is asked for a journal or for lines of one: before it reads, and once it has. */
class Watched extends JournalReader {
  asked = 0;
  meanwhile: (asked: number, what: "a journal" | "lines") => void = () => {};
  since: (asked: number) => void = () => {};
  private async told<T>(what: "a journal" | "lines", read: () => Promise<T>): Promise<T> {
    const nth = this.asked += 1;
    this.meanwhile(nth, what);
    const found = await read();
    this.since(nth);
    return found;
  }
  override current(file: string) { return this.told("a journal", () => super.current(file)); }
  override events(index: JournalIndex, places: number[]) { return this.told("lines", () => super.events(index, places)); }
  override eventsNear(index: JournalIndex, places: readonly number[]) { return this.told("lines", () => super.eventsNear(index, places)); }
}

describe("whenever in a request a journal is made again, or removed", () => {
  const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
  const fileOf = (root: string, ref: Ref) => join(episodePath(root, ref.channel, ref.series, ref.episode), JOURNAL_RELATIVE_PATH);
  const spent = (ref: Ref, run: string, micros: number) => {
    const line = (type: "spend-reserved" | "spend-settled", data: Record<string, unknown>) => `${JSON.stringify(buildJournalEvent({ type, actor: "human", episode: ref, correlationId: run, data }))}\n`;
    const reserveId = `rsv_${ulid()}`;
    return line("spend-reserved", { reserveId, capability: "image.generate", provider: "fal", purpose: "image s1", estimate: { currency: "USD", micros } })
      + line("spend-settled", { reserveId, cost: { currency: "USD", micros }, basis: "estimate" });
  };
  /** Runs that began and have no end, each with what it spent. */
  const runs = (ref: Ref, names: readonly string[], micros: number) => names.map((run) => started(ref, run).line + spent(ref, run, micros)).join("");
  const names = (n: number) => [...Array(n)].map(() => `run_${ulid()}`);
  const STEP = names(1)[0]!;

  type Ask = (root: string, reader: JournalReader) => Promise<unknown>;
  const get = (url: string): Ask => async (root, reader) => {
    const app = Fastify();
    registerGenerationRoutes(app, { root, reader, hashOf: async () => "0".repeat(64), live: () => null });
    registerJournalRoutes(app, { root, reader });
    registerSeriesRoutes(app, { root, operatorKey: null, reader });
    const res = await app.inject({ method: "GET", url });
    await app.close();
    const { correlationId: _each, ...body } = res.json();
    return { status: res.statusCode, body };
  };
  const EPISODE = "/api/channels/lessons/series/physics/episodes/tides";
  const ASKED: [string, Ref, Ask][] = [
    ["a unit's generations", REF, get(`${EPISODE}/generations`)],
    ["a page of them", REF, get(`${EPISODE}/generations?limit=2`)],
    ["a shot's generations, its film's ledger made again", FILM, get("/api/channels/tide/series/010-shore/episodes/010-sky/generations")],
    ["a unit's journal", REF, get(`${EPISODE}/journal`)],
    ["a step of it", REF, get(`${EPISODE}/journal?correlationId=${STEP}`)],
    ["a film's journal", FILM, get("/api/films/tide/journal")],
    ["a step of a film's", FILM, get(`/api/films/tide/journal?correlationId=${STEP}`)],
    ["a series' journal", REF, get("/api/channels/lessons/series/physics/journal")],
    ["a step looked for in another unit", REF, get(`/api/channels/lessons/series/physics/episodes/moons/journal?correlationId=${STEP}`)],
    ["what a run spent", REF, (root, reader) => moneyOfRun(reader, root, REF, STEP)],
    ["a shot's own generations", SHOT, get("/api/channels/tide/series/010-shore/episodes/010-sky/generations")],
    ["a film's journal, a shot's made again", SHOT, get("/api/films/tide/journal")],
    ["what a shot's run spent", SHOT, (root, reader) => moneyOfRun(reader, root, SHOT, STEP)],
  ];

  async function library() {
    const root = await scratch();
    mkdirSync(join(root, "lessons"), { recursive: true });
    writeFileSync(join(root, "lessons", "channel.json"), JSON.stringify({ title: "Lessons" }));
    createFilm(root, { slug: "tide", title: "Tide" });
    createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
    createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
    for (const ref of [REF, { ...REF, episode: "moons" }, FILM, SHOT]) mkdirSync(join(fileOf(root, ref), ".."), { recursive: true });
    writeFileSync(fileOf(root, SHOT), runs(SHOT, [STEP], 1));
    return root;
  }
  type Point = { point: number; answer: unknown; before: unknown; after: unknown };
  /** The request made once for each reading of it, with the journals as they were at first, and `change` made at that reading: before it, or once it is done. */
  async function each(ask: Ask, old: readonly [Ref, string][], change: (root: string) => void, when: "before" | "after"): Promise<Point[]> {
    const root = await library();
    const answers = [];
    for (let point = 1; ; point += 1) {
      expect(point, "readings of one request").toBeLessThan(200);
      for (const [ref, text] of old) {
        mkdirSync(join(fileOf(root, ref), ".."), { recursive: true });
        writeFileSync(fileOf(root, ref), text);
      }
      const reader = new Watched();
      const before = await ask(root, reader);
      const asked = reader.asked;
      reader[when === "before" ? "meanwhile" : "since"] = (now: number) => { if (now === asked + point) change(root); };
      const answer = await ask(root, reader);
      if (reader.asked < asked + point) return answers;
      answers.push({ point, answer, before, after: await ask(root, new JournalReader()) });
    }
  }
  /**
   * The points at which the answer is none a request alone would have had. It
   * is that of a request made after; or, when all it says of the journal may
   * have been read before the change (`or before`), that of one made before.
   */
  const wrong = (points: Point[], orBefore: boolean) => {
    expect(points.length).toBeGreaterThan(0);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    return points.filter(({ answer, before, after }) => !same(answer, after) && !(orBefore && same(answer, before))).map(({ point, answer }) => [point, answer]);
  };
  const remade = (root: string, ref: Ref, text: string) => { rmSync(fileOf(root, ref)); writeFileSync(fileOf(root, ref), text); };

  describe.each(["before", "after"] as const)("%s a reading", (when) => {
    for (const [name, ref, ask] of ASKED) {
      it.each([["other runs", false], ["the same runs", true]])(`${name}: with %s in it, the answer is of one journal, whole`, async (_what, same) => {
        const first = [STEP, ...names(2)];
        const made = runs(ref, same ? first : [...names(3), STEP], 2) + runs(ref, names(1), 2);
        expect(wrong(await each(ask, [[ref, runs(ref, first, 1)]], (root) => remade(root, ref, made), when), when === "after" || ref !== REF)).toEqual([]);
      });

      it.each([["its journal", false], ["its folder", true]])(`${name}: with %s gone, the answer is that of a request made alone`, async (_what, folder) => {
        const gone = (root: string) => rmSync(folder && ref !== FILM ? join(fileOf(root, ref), "..", "..") : fileOf(root, ref), { recursive: true });
        expect(wrong(await each(ask, [[ref, runs(ref, [STEP, names(1)[0]!], 1)]], gone, when), when === "after" || ref !== REF)).toEqual([]);
      });
    }

    it.each(ASKED.filter(([name, ref]) => ref === SHOT && !name.startsWith("a film's journal")).flatMap(([name, , ask]) => [
      [name, "the run in both", [STEP], ask] as const, [name, "the run in the film's alone at first", names(1), ask] as const,
    ]))("%s, with the shot's journal and its film's made again at once, %s: never from the old one and the new", async (_name, _what, first, ask) => {
      const change = (root: string) => { remade(root, SHOT, runs(SHOT, [STEP], 2)); remade(root, FILM, runs(FILM, [STEP], 20)); };
      expect(wrong(await each(ask, [[SHOT, runs(SHOT, first, 1)], [FILM, runs(FILM, [STEP], 10)]], change, when), true)).toEqual([]);
    });
  });

  it.each([
    ["on its own route", EPISODE + "/journal"], ["by step", `${EPISODE}/journal?correlationId=${STEP}`],
    ["counted for another's step", `/api/channels/lessons/series/physics/episodes/moons/journal?correlationId=${STEP}`],
  ])("a unit that is gone has no journal: %s", async (_name, url) => {
    // With a journal in the folder the process works in.
    const here = process.cwd();
    const elsewhere = await scratch();
    mkdirSync(join(elsewhere, "journal"));
    writeFileSync(join(elsewhere, JOURNAL_RELATIVE_PATH), runs(REF, [STEP], 3));
    process.chdir(elsewhere);
    try {
      for (const when of ["before", "after"] as const) {
        const points = await each(get(url), [[REF, runs(REF, [STEP], 1)]], (root) => rmSync(join(fileOf(root, REF), "..", ".."), { recursive: true }), when);
        expect(wrong(points, when === "after"), when).toEqual([]);
      }
    } finally {
      process.chdir(here);
    }
  });

  it("a listing whose journal is asked for again holds to where its lines were: the same ones moved are another journal's", async () => {
    const root = await library();
    const old = runs(REF, [STEP, ...names(2)], 1);
    const moved = runs(REF, names(1), 1) + old;
    const ask = get(`${EPISODE}/generations?limit=2`);
    writeFileSync(fileOf(root, REF), moved);
    const after = await ask(root, new JournalReader());
    for (let point = 1; ; point += 1) {
      writeFileSync(fileOf(root, REF), old);
      const reader = new Watched();
      let journals = 0;
      reader.meanwhile = (_asked, what) => { if (what === "a journal" && (journals += 1) === point) writeFileSync(fileOf(root, REF), moved); };
      const answer = await ask(root, reader);
      if (journals < point) {
        expect(point).toBeGreaterThan(2);
        return;
      }
      expect(answer, `journal ${point}`).toEqual(after);
    }
  });

  it("a journal made again, and gone by the time it is read whole for that, is one that is gone", async () => {
    const root = await library();
    const file = fileOf(root, REF);
    writeFileSync(file, runs(REF, [STEP], 1));
    const reader = new Watched();
    reader.meanwhile = (asked) => { if (asked === 2) remade(root, REF, runs(REF, names(1), 2)); };
    // Between the lines found to be others and the reading of the whole.
    const inside = reader as unknown as { readPlaces(...of: unknown[]): Promise<unknown> };
    const readPlaces = inside.readPlaces;
    inside.readPlaces = async (...of) => {
      const read = await readPlaces.apply(reader, of);
      if (read === null) rmSync(file);
      return read;
    };
    expect(await get(`${EPISODE}/journal`)(root, reader)).toMatchObject({ status: 200, body: { events: [] } });
    expect(existsSync(file)).toBe(false);
  });

  it.each(ASKED)("%s: a journal gone as it was opened is asked for again, and is not said to be unread", async (_name, ref, ask) => {
    const root = await library();
    writeFileSync(fileOf(root, ref), runs(ref, [STEP, ...names(2)], 1));
    const answer = await ask(root, new JournalReader());
    for (let point = 1; ; point += 1) {
      const reader = new Watched();
      reader.meanwhile = (asked) => { if (asked === point) throw new JournalReplaced("it was removed while it was read"); };
      expect(await ask(root, reader), `reading ${point}`).toEqual(answer);
      if (reader.asked < point) return;
    }
  });

  it("a journal that no longer fits the reader's memory once made again is read from its file", async () => {
    const root = await library();
    const file = fileOf(root, REF);
    for (const path of ["generations", "journal", `journal?correlationId=${STEP}`]) {
      writeFileSync(file, runs(REF, [STEP, ...names(1)], 1));
      const probe = new JournalReader();
      await probe.current(file);
      const reader = new Watched({ maxBytes: probe.tableBytes });
      const made = runs(REF, [...names(8), STEP], 2);
      reader.meanwhile = (asked) => { if (asked === 2) { rmSync(file); writeFileSync(file, made); } };
      const answer = await get(`${EPISODE}/${path}`)(root, reader);
      expect(answer, path).toMatchObject({ status: 200 });
      expect(reader.indexedJournals).toBe(0);
      expect(answer).toEqual(await get(`${EPISODE}/${path}`)(root, new JournalReader()));
    }
  });
});

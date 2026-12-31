// The threads that read records: how many there are, when each ends, and whose
// turn it is. The reader is the source's, and its Worker one that is counted and
// runs the built thread, with less memory where a test says so.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Worker as RealWorker, WorkerOptions } from "node:worker_threads";

const threads = vi.hoisted(() => ({ count: { alive: 0, begun: 0 }, memory: false, refuse: false, silent: false, file: null as string | null, cells: null as SharedArrayBuffer | null }));
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  class Worker extends (real.Worker as typeof RealWorker) {
    constructor(_file: URL, options: WorkerOptions) {
      if (threads.refuse) throw new Error("no thread begins at /somewhere/on/the/machine");
      super(new URL(threads.file ?? "../dist/record-thread.js", import.meta.url), { ...options, workerData: { cells: threads.cells, silent: threads.silent } });
      // Of its own test, whenever it ends.
      const { count } = threads;
      count.begun += 1;
      count.alive += 1;
      this.on("exit", () => { count.alive -= 1; });
      // As Node says that a thread is at its limit. A real one depends on how the process was begun.
      if (threads.memory) setImmediate(() => this.emit("error", Object.assign(new Error("Worker terminated due to reaching memory limit"), { code: "ERR_WORKER_OUT_OF_MEMORY" })));
    }
  }
  return { ...real, Worker };
});

const HEAD = "apiVersion: studio.video/v1alpha1\nkind: Character\nid: fox\nname: Fox\n";
/** Minutes to read. */
const ENDLESS = HEAD + "}".repeat(200_000);
const MS = 60_000;
type Reader = typeof import("../src/record-reader.js");
let reader: Reader;
const read = (text: string, options: Partial<Parameters<Reader["readRecord"]>[1]> = {}) => reader.readRecord({ kind: "character", id: "fox", text }, { ms: MS, waitMs: MS, ...options });
const why = (one: Promise<unknown>) => one.then(() => "read", (error: Error & { why?: string }) => error.why ?? error.message);

beforeEach(async () => {
  Object.assign(threads, { count: { alive: 0, begun: 0 }, memory: false, refuse: false, silent: false, file: null, cells: new SharedArrayBuffer(4) });
  vi.resetModules();
  reader = await import("../src/record-reader.js");
  // No line gives a record up but where a test says so: how fast the machine is decides nothing.
  Object.assign(reader.TIMES, { quick: MS, middle: () => MS, slow: MS });
});
const leaving = new Set<AbortController>();
afterEach(() => { for (const one of leaving) one.abort(new Error("over")); leaving.clear(); });
const endless = () => {
  const one = new AbortController();
  leaving.add(one);
  return why(read(ENDLESS, { signal: one.signal }));
};

it("one that takes more memory than it is given ends its thread, not who asked, and the next is read", async () => {
  threads.memory = true;
  expect(await why(read(ENDLESS))).toBe("memory");
  threads.memory = false;
  expect(await why(read(HEAD))).toBe("read");
  await vi.waitUntil(() => threads.count.alive === 1, { timeout: MS });
});

it("a thread that was given up, or that read a long record, is ended; one that read a short one is kept", async () => {
  for (let i = 0; i < 5; i++) await read(HEAD);
  expect([threads.count.begun, threads.count.alive]).toEqual([1, 1]);
  expect(await why(read(ENDLESS, { ms: 20 }))).toBe("time");
  await read(`${HEAD}#${"x".repeat(70_000)}\n`);
  expect(threads.count.begun).toBe(3);
  await vi.waitUntil(() => threads.count.alive === 1, { timeout: MS });
});

it("however many are asked, two long ones are read at once and one short of each who asks", async () => {
  const long = (i: number) => `${HEAD}#${i}${"x".repeat(70_000)}\n`;
  await Promise.all(Array.from({ length: 4 }, (_, i) => [read(long(i)), read(`${HEAD}#${i}\n`), read(`${HEAD}#${i}\n`, { person: true })]).flat());
  // One that was ended goes a little after the next has begun.
  expect(threads.count.begun).toBe(6);
  const slow = Array.from({ length: 6 }, endless);
  await vi.waitUntil(() => threads.count.begun === 8, { timeout: MS });
  await read(HEAD);
  await vi.waitUntil(() => threads.count.alive === 4, { timeout: MS });
  expect(threads.count.begun).toBe(8);
  for (const one of leaving) one.abort(new Error("gone"));
  expect(await Promise.all(slow)).toEqual(Array(6).fill("gone"));
});

/** Threads that do what their text tells: each case by its order, and none by a clock. */
const told = () => {
  threads.file = "./support/told-thread.mjs";
  Object.assign(reader.TIMES, { slow: 50 });
};
/** Let the threads that hold give their answers, those they hold and those to come. */
const go = () => {
  const cells = new Int32Array(threads.cells!);
  Atomics.store(cells, 0, 1);
  Atomics.notify(cells, 0);
};
/** Told of, and too long for the quick line. */
const long = (what: string, more = 20_000) => `${what} ${"x".repeat(more)}`;
/** What each ends as, in the order they end. */
const inOrder = (asked: Record<string, () => Promise<unknown>>) => {
  const order: string[] = [];
  return { order, all: Promise.all(Object.entries(asked).map(([name, one]) => one().then(() => { order.push(name); }))) };
};
/** How many times the thread that answered had read, that and before. */
const readBefore = async (one: Promise<unknown>) => ((await one) as { manifest: { read: number } }).manifest.read;

it("an ordinary list is read whatever a slow record holds: one unchanged that two ask over and over costs its line once", async () => {
  told();
  // As a text that takes a quarter of a second: read to its end in the quick line, the first time.
  const slowish = "240 fine";
  expect(await read(slowish)).toMatchObject({ slow: true, took: 240 });
  expect(reader.remembered()).toBe(1);
  threads.refuse = true;
  // What came of it is given again: no thread reads it, whoever asks.
  for (let i = 0; i < 20; i++) expect(await read(slowish, { person: i % 2 === 0 })).toMatchObject({ manifest: { name: "Fox", read: 1 }, took: 0, waited: 0, slow: false });
  threads.refuse = false;
  for (let i = 0; i < 40; i++) expect(await readBefore(read(`0 fine ${i}`))).toBe(i + 2);
});

it("one too long to keep is read again, and not in the quick line: a small one meanwhile is", async () => {
  told();
  await read("240 long");
  const { begun } = threads.count;
  expect(await read("240 long")).toMatchObject({ took: 240, manifest: { read: 1 } });
  expect(threads.count.begun).toBe(begun + 1);
  // Its asker changes what it was given, and the next is given it whole.
  const given = await read("60 fine") as { manifest: { name: string } };
  given.manifest.name = "Wolf";
  const again = await read("60 fine") as { manifest: { name: string } };
  again.manifest.name = "Wolf";
  expect(await read("60 fine")).toMatchObject({ manifest: { name: "Fox" } });
});

it("new slow texts at every ask, by three who are not a person: a person's list has a line of its own", async () => {
  told();
  const slow = Array.from({ length: 3 }, (_, i) => why(read(`hold fine ${i}`)));
  for (let i = 0; i < 40; i++) expect(await why(read(`0 fine ${i}`, { person: true }))).toBe("read");
  go();
  expect(await Promise.all(slow)).toEqual(["read", "read", "read"]);
});

it("in the middle line a person's asks and the others' are served in turn, whoever came first", async () => {
  told();
  // One of its two threads is taken for good: the other serves all, one after another, and the order is that of the turns.
  const leaves = new AbortController();
  leaving.add(leaves);
  const taken = why(read(long("never"), { signal: leaves.signal }));
  await vi.waitUntil(() => threads.count.begun === 1, { timeout: MS });
  const names = ["a", "b", "c", "d", "person1", "person2"];
  const { order, all } = inOrder(Object.fromEntries(names.map((name, i) => [name, () => read(long(`${i === 0 ? "hold" : "0"} fine ${name}`), { person: name.startsWith("person") })])));
  go();
  await all;
  expect(order).toEqual(["a", "person1", "b", "person2", "c", "d"]);
  for (const one of leaving) one.abort(new Error("gone"));
  expect(await taken).toBe("gone");
});

it("in the last line too: a person's waits behind one of the others', and they behind one of a person's", async () => {
  told();
  // Slow already: the middle line gave each of them up.
  reader.TIMES.middle = () => 1;
  const names = ["a", "b", "c", "person1", "person2"];
  const of = (name: string) => ({ person: name.startsWith("person") });
  for (const name of names) expect(await why(read(long(`never ${name}`), { ...of(name), ms: 2 }))).toBe("time");
  const { order, all } = inOrder(Object.fromEntries(names.map((name) => [name, () => why(read(long(`never ${name}`), { ...of(name), ms: 20 }))])));
  await all;
  expect(order).toEqual(["a", "person1", "b", "person2", "c"]);
});

it("one given up by a line is read in the next, a legitimate one whole: only later", async () => {
  told();
  Object.assign(reader.TIMES, { quick: 1 });
  // The quick line's time is over before a thread that holds has answered.
  const held = read("hold fine");
  await vi.waitUntil(() => threads.count.begun === 2, { timeout: MS });
  go();
  expect(await held).toMatchObject({ manifest: { name: "Fox" }, slow: true });
  expect(reader.remembered()).toBe(1);
});

it("one found broken is said so again without being read, and in another folder it is another record", async () => {
  told();
  const first = await read("240 broken");
  threads.refuse = true;
  expect(await read("240 broken")).toEqual({ ...first, took: 0, waited: 0, slow: false });
  threads.refuse = false;
  expect(await reader.readRecord({ kind: "character", id: "owl", text: "240 broken" }, { ms: MS, waitMs: MS })).toMatchObject({ took: 240 });
  await read("0 broken");
  expect(reader.remembered()).toBe(2);
});

it("one not read in all the time there is is not tried again for a while, which it says, and then is", async () => {
  told();
  Object.assign(reader.TIMES, { middle: () => 1, again: MS });
  threads.memory = true;
  const first = await read(long("never")).catch((error: InstanceType<Reader["RecordNotRead"]>) => error) as InstanceType<Reader["RecordNotRead"]>;
  threads.memory = false;
  expect([first.why, first.retryMs]).toEqual(["memory", MS]);
  const { begun } = threads.count;
  const again = await read(long("never")).catch((error: InstanceType<Reader["RecordNotRead"]>) => error) as InstanceType<Reader["RecordNotRead"]>;
  expect([again.why, again.retryMs! > 0 && again.retryMs! <= MS, threads.count.begun]).toEqual(["memory", true, begun]);
  // The while is over at once here.
  reader.TIMES.again = 0;
  threads.memory = true;
  expect(await why(read(long("never 2")))).toBe("memory");
  threads.memory = false;
  const leaves = new AbortController();
  const later = why(read(long("never 2"), { signal: leaves.signal }));
  const { begun: before } = threads.count;
  await vi.waitUntil(() => threads.count.begun > before - 1, { timeout: MS });
  leaves.abort(new Error("gone"));
  expect(await later).toBe("gone");
});

it("one that its asker had too little time for is not taken for one that cannot be read", async () => {
  told();
  expect(await why(read("hold fine", { ms: 1 }))).toBe("time");
  go();
  expect(await why(read("hold fine"))).toBe("read");
});

it("a thread that never says that it is ready is not waited for without end", async () => {
  told();
  threads.silent = true;
  reader.TIMES.ready = 1;
  expect(await why(read("never"))).toBe("failed");
  threads.silent = false;
  reader.TIMES.ready = MS;
  expect(await why(read("0 fine"))).toBe("read");
});

it("no more than so many texts are remembered, the latest", async () => {
  told();
  const { REMEMBERED } = reader;
  for (let i = 0; i < REMEMBERED + 3; i++) await read(`60 fine ${i}`);
  expect(reader.remembered()).toBe(REMEMBERED);
  expect([(await read(`60 fine ${REMEMBERED}`)).took, (await read("60 fine 0")).took]).toEqual([0, 60]);
});

it("an asker of a slow one does not take the quick line again, and one whose turn does not come is told so", async () => {
  told();
  expect(await read("240 fine")).toMatchObject({ slow: true });
  const [first, second] = [0, 1].map((i) => why(read(long(`hold fine ${i}`))));
  expect(await why(read("0 fine", { slow: true, waitMs: 1 }))).toBe("busy");
  expect(await why(read("0 fine", { waitMs: 1 }))).toBe("read");
  go();
  expect(await Promise.all([first, second])).toEqual(["read", "read"]);
});

it("a thread that really runs out of memory is one record not read: the process goes on, and reads the next", () => {
  const { NODE_OPTIONS: _lifted, ...env } = process.env;
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./support/out-of-memory.mjs", import.meta.url))], { env, encoding: "utf-8" });
  expect([run.status, run.signal, run.stdout]).toEqual([0, null, '["memory","Fox"]']);
});

it("a record's length with its aliases written out is known before it is held to its schema", async () => {
  // 54 KB that stand for 5 MB of releases with nothing in them: held to the schema, a gigabyte of problems.
  const text = `${HEAD}forms:\n  - {id: f0, medium: images, releases: &r [${"{},".repeat(18_000)}]}\n${Array.from({ length: 99 }, (_, i) => `  - {id: g${i}, medium: images, releases: *r}\n`).join("")}`;
  expect(await read(text)).toMatchObject({ manifest: null, problems: [], written: expect.any(Number) });
  expect((await read(text) as { written: number }).written).toBeGreaterThan(reader.WRITTEN_MOST);
});

it("a thread that cannot begin, or whose file is not there, is one record not read, and no more", async () => {
  threads.refuse = true;
  const refused = await read(HEAD).catch((error) => error);
  expect([refused.why, refused.message]).toEqual(["failed", expect.not.stringContaining("/somewhere")]);
  threads.refuse = false;
  threads.file = "./no-such-thread.js";
  expect(await Promise.all([why(read(HEAD)), why(read(HEAD)), why(read(ENDLESS))])).toEqual(["failed", "failed", "failed"]);
  threads.file = null;
  expect(await Promise.all([why(read(HEAD)), why(read(HEAD))])).toEqual(["read", "read"]);
});

it("a text whose merges copy more than a record may hold is not built, and says that it is too long", async () => {
  const merging = (keys: number, times: number) => `%YAML 1.1\n---\n${HEAD}metadata:\n  a: &a {${Array.from({ length: keys }, (_, i) => `k${i}: 1`).join(", ")}}\n${Array.from({ length: times }, (_, i) => `  b${i}: {<<: *a}\n`).join("")}`;
  // 220 KB that would be built as 27 million nodes; and 13 KB, 600,000.
  for (const text of [merging(3000, 9000), merging(700, 400)]) expect(await read(text)).toMatchObject({ manifest: null, problems: [], written: Infinity });
  expect(await read(merging(20, 5))).toMatchObject({ manifest: { name: "Fox" }, problems: [] });
});

it("a cast is written out by a thread as the tools write it, and a long one's thread ends with it", async () => {
  const { recordText } = await import("../src/characters.js");
  const shared = { b: [1, "two", null] };
  const cast = (metadata: object) => ({ apiVersion: "studio.video/v1alpha1", kind: "Cast", roles: [{ role: "guide", character: "fox", note: "a: b # c" }], metadata }) as Parameters<Reader["writeOut"]>[0];
  const small = cast({ one: shared, two: shared }), long = cast({ text: "x".repeat(100_000) });
  expect(await reader.writeOut(small, { length: 100, waitMs: MS })).toBe(recordText(small));
  expect(await reader.writeOut(small, { length: 100, waitMs: MS })).toMatch(/one: &a1\n.*two: \*a1/s);
  expect(threads.count.begun).toBe(1);
  expect(await reader.writeOut(long, { length: 100_000, waitMs: MS })).toBe(recordText(long));
  await vi.waitFor(() => expect(threads.count).toEqual({ alive: 1, begun: 2 }), { timeout: MS });
});

// The threads that read records: how many there are, when each ends, and whose
// turn it is. The reader is the source's, and its Worker one that is counted and
// runs the built thread, with less memory where a test says so.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Worker as RealWorker, WorkerOptions } from "node:worker_threads";

const threads = vi.hoisted(() => ({ count: { alive: 0, begun: 0 }, memory: false, refuse: false, file: null as string | null }));
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  class Worker extends (real.Worker as typeof RealWorker) {
    constructor(_file: URL, options: WorkerOptions) {
      if (threads.refuse) throw new Error("no thread begins at /somewhere/on/the/machine");
      super(new URL(threads.file ?? "../dist/record-thread.js", import.meta.url), options);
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
  Object.assign(threads, { count: { alive: 0, begun: 0 }, memory: false, refuse: false, file: null });
  vi.resetModules();
  reader = await import("../src/record-reader.js");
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

it("however many are asked, two long ones are read at once and one short", async () => {
  const all = Array.from({ length: 12 }, () => read(`${HEAD}#${"x".repeat(70_000)}\n`)).concat(Array.from({ length: 12 }, () => read(HEAD)));
  await Promise.all(all);
  // One that was ended goes a little after the next has begun.
  expect(threads.count.begun).toBe(13);
  const slow = Array.from({ length: 6 }, endless);
  await read(HEAD);
  await vi.waitUntil(() => threads.count.alive === 3, { timeout: MS });
  expect(threads.count.begun).toBe(15);
  for (const one of leaving) one.abort(new Error("gone"));
  expect(await Promise.all(slow)).toEqual(Array(6).fill("gone"));
});

/** Threads that do what their text tells: each case by its order, and none by how fast the machine is. */
const told = () => { threads.file = "./support/told-thread.mjs"; };
/** Told of, and as long as said. */
const long = (what: string, length: number) => `${what} ${"x".repeat(length)}`;

it("an ordinary list does not wait behind others' slow records, and neither does a longer one of its own", async () => {
  told();
  const slow = Array.from({ length: 6 }, (_, i) => {
    const one = new AbortController();
    leaving.add(one);
    return why(read(long(`never ${i}`, 20_000), { signal: one.signal }));
  });
  let ended = 0;
  for (const one of slow) void one.then(() => { ended += 1; });
  for (let i = 0; i < 40; i++) expect(await read(`0 fine ${i}`)).toMatchObject({ slow: false });
  // The middle line gives each of those before it its time and no more.
  expect(await read(long("0 fine", 80_000))).toMatchObject({ manifest: { name: "Fox" } });
  expect(ended).toBe(0);
});

it("a text that was slow is read among the slow ones from then on, whoever asks, and leaves the others their line", async () => {
  told();
  const slow = "700 fine";
  expect(await read(slow)).toMatchObject({ slow: true, manifest: { name: "Fox" } });
  // The quick line gave it a thread, and ended it; the last one's is kept, and is all it takes now.
  const { begun } = threads.count;
  await read(slow);
  expect(threads.count.begun).toBe(begun);
  const order: string[] = [];
  const again = read(slow).then(() => order.push("slow"));
  await read("0 fine");
  order.push("ordinary");
  await again;
  expect(order).toEqual(["ordinary", "slow"]);
});

it("one found broken after its time is said so again without being read, and one read in time is not remembered", async () => {
  told();
  const first = await read("700 broken");
  const { begun } = threads.count;
  threads.refuse = true;
  expect(await read("700 broken")).toEqual({ ...first, took: 0, waited: 0, slow: false });
  expect(threads.count.begun).toBe(begun);
  // Of the same words in another character's folder nothing is known.
  expect(await why(reader.readRecord({ kind: "character", id: "owl", text: "700 broken" }, { ms: MS, waitMs: MS }))).toBe("failed");
  threads.refuse = false;
  await read("0 broken");
  expect(reader.remembered()).toBe(1);
});

it("one not read in all the time there is, or that ended its thread, is not tried again for a while, and then is", async () => {
  told();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const one = why(read("never", { ms: reader.RECORD_MS }));
    while (threads.count.begun < 2) { await new Promise((resolve) => setImmediate(resolve)); await vi.advanceTimersByTimeAsync(100); }
    await new Promise<void>((resolve) => { const go = () => { void vi.advanceTimersByTimeAsync(100); if (done) resolve(); else setImmediate(go); }; let done = false; void one.then(() => { done = true; }); go(); });
    expect(await one).toBe("time");
    const { begun } = threads.count;
    expect([await why(read("never")), threads.count.begun]).toEqual(["time", begun]);
    await vi.advanceTimersByTimeAsync(60_001);
    const leaves = new AbortController();
    const later = why(read("never", { signal: leaves.signal }));
    await vi.waitUntil(() => threads.count.begun === begun + 1, { timeout: MS });
    leaves.abort(new Error("gone"));
    expect(await later).toBe("gone");
  } finally {
    vi.useRealTimers();
  }
});

it("one that its asker had too little time for is not taken for one that cannot be read", async () => {
  told();
  expect(await why(read("300 fine", { ms: 50 }))).toBe("time");
  expect(await why(read("300 fine"))).toBe("read");
});

it("no more than so many texts are remembered, the latest", async () => {
  threads.memory = true;
  const { REMEMBERED } = reader;
  for (let i = 0; i < REMEMBERED + 3; i++) expect(await why(read(`${HEAD}#${i}\n`))).toBe("memory");
  expect(reader.remembered()).toBe(REMEMBERED);
  threads.memory = false;
  expect([await why(read(`${HEAD}#0\n`)), await why(read(`${HEAD}#${REMEMBERED}\n`))]).toEqual(["read", "memory"]);
});

it("an asker of a slow one does not take the quick line again, and one whose turn does not come is told so", async () => {
  told();
  expect(await read("300 fine")).toMatchObject({ slow: true });
  const [first, second] = [0, 1].map((i) => { const one = new AbortController(); leaving.add(one); return why(read(long(`never ${i}`, 60_000), { signal: one.signal })); });
  expect(await why(read("0 fine", { slow: true, waitMs: 20 }))).toBe("busy");
  expect(await why(read("0 fine", { waitMs: 20 }))).toBe("read");
  for (const one of leaving) one.abort(new Error("gone"));
  expect(await Promise.all([first, second])).toEqual(["gone", "gone"]);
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

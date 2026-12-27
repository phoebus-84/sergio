// The threads that read records: how many there are, when each ends, and whose
// turn it is. The reader is the source's, and its Worker one that is counted and
// runs the built thread, with less memory where a test says so.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
/** Longer than the quick line takes, and minutes to read. */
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

it("a list of ordinary ones does not wait behind another's slow ones", async () => {
  const slow = Array.from({ length: 6 }, endless);
  let ended = 0;
  for (const one of slow) void one.then(() => { ended += 1; });
  for (let i = 0; i < 20; i++) expect(await read(HEAD)).toMatchObject({ slow: false });
  expect(ended).toBe(0);
});

it("a short one that is slow holds the short ones back for half a second, not for its own time", async () => {
  const order: string[] = [];
  const leaves = new AbortController();
  leaving.add(leaves);
  // Seconds to read, given a minute.
  const slow = why(read(HEAD + "}".repeat(60_000), { signal: leaves.signal })).then(() => { order.push("slow"); });
  await read(HEAD);
  order.push("ordinary");
  leaves.abort(new Error("gone"));
  await slow;
  expect(order).toEqual(["ordinary", "slow"]);
});

it("a short one that is slow is begun again in the slow line, and says so to its asker", async () => {
  const short = HEAD + "}".repeat(60_000);
  expect(await reader.readRecord({ kind: "character", id: "fox", text: short }, { ms: 600, waitMs: MS }).catch((error) => [error.why, error.cost.slow, error.cost.took >= 1000])).toEqual(["time", true, true]);
  // An asker known to be slow has no thread of the quick line begun.
  const before = threads.count.begun;
  const [first, second] = [endless(), endless()];
  expect(await why(read(HEAD, { slow: true, waitMs: 20 }))).toBe("busy");
  expect(threads.count.begun).toBe(before + 2);
  for (const one of leaving) one.abort(new Error("gone"));
  expect(await Promise.all([first, second])).toEqual(["gone", "gone"]);
  expect(await why(read(HEAD, { slow: true }))).toBe("read");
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

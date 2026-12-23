// What a write meets that is not a crash of its own: other writers, a lock
// left behind, a lock taken from it, a link where its file should be.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Called at each fsync: where a test acts in the middle of a write. */
const during = vi.hoisted(() => ({ sync: null as null | (() => void) }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, fsyncSync: (fd: number) => { fs.fsyncSync(fd); during.sync?.(); } };
});
const { MediaIndex } = await import("../src/media-index.js");
const { fakeEmbedder, indexOf, scratch, still, v } = await import("./fake.js");

afterEach(() => { during.sync = null; });
const open = (dir: string) => MediaIndex.open(dir, fakeEmbedder());
const LOCK = "writer.lock";
/** A lock as another process leaves it. */
const leave = (dir: string, token: string, holder: object): void => {
  mkdirSync(join(dir, LOCK));
  writeFileSync(join(dir, LOCK, `${token}.json`), JSON.stringify(holder));
};
const GONE = { pid: 2 ** 30, host: hostname() };

describe("the lock", () => {
  it("is never there without saying whose it is, whenever its taker is killed", async () => {
    const dir = scratch();
    await indexOf([still("a", v(1, 0, 0))], dir);
    const seen: string[][] = [];
    during.sync = () => { seen.push(readdirSync(join(dir, LOCK))); };
    await open(dir).write({ put: [still("b", v(0, 1, 0))] });
    expect(seen.length).toBeGreaterThan(0);
    for (const names of seen) {
      expect(names).toHaveLength(1);
      expect(JSON.parse(JSON.stringify(names))[0]).toMatch(/^[0-9a-f-]{36}\.json$/);
    }
    expect(existsSync(join(dir, LOCK))).toBe(false);
  });

  it("left by a process that is gone, or emptied as its holder died, holds nobody up", async () => {
    const dir = scratch();
    leave(dir, "dead", GONE);
    const start = performance.now();
    await open(dir).write({ put: [still("a", v(1, 0, 0))] });
    mkdirSync(join(dir, LOCK));
    await open(dir).write({ put: [still("b", v(1, 0, 0))] });
    expect(performance.now() - start).toBeLessThan(2000);
    expect(open(dir).size).toBe(2);
    expect(readdirSync(dir).filter((name) => name.startsWith(LOCK))).toEqual([]);
  });

  it("left behind and found by many at once goes to one at a time: no write is lost", async () => {
    for (let round = 0; round < 10; round++) {
      const dir = scratch();
      leave(dir, "dead", GONE);
      await Promise.all(Array.from({ length: 12 }, (_, k) => open(dir).write({ put: [still(`${k}`, v(1, k, 0))] })));
      expect(open(dir).size).toBe(12);
    }
  }, 30_000);

  it("is free again when the writer is killed at any moment", async () => {
    const dir = scratch();
    await indexOf([still("a", v(1, 0, 0))], dir);
    // Another process that does nothing but take and leave the lock, as fast as it can.
    const script = join(dir, "..", `writer-${Date.now()}.mjs`);
    writeFileSync(script, `import { MediaIndex } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
      const e = { model: "fake@1", dimension: 3, pictures: async () => [], text: async () => [] };
      console.log("on"); for (let k = 0; ; k++) await MediaIndex.open(${JSON.stringify(dir)}, e).write({ put: [{ id: "k", stamp: String(k), moments: [{ at: null, vector: Float32Array.of(1, k, 0) }] }] });`);
    try {
      for (let round = 0; round < 12; round++) {
        const writer = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
        await new Promise((on) => writer.stdout.once("data", on));
        await new Promise((on) => setTimeout(on, 5 + Math.random() * 30));
        const gone = new Promise((on) => writer.once("exit", on));
        writer.kill("SIGKILL");
        await gone;
        const start = performance.now();
        await open(dir).write({ put: [still(`r${round}`, v(0, 1, 0))] });
        expect(performance.now() - start).toBeLessThan(2000);
      }
      expect(open(dir).size).toBeGreaterThanOrEqual(13);
    } finally {
      rmSync(script, { force: true });
    }
  }, 60_000);

  it("taken from a writer that overstayed stops it before its write counts", async () => {
    const dir = scratch();
    const index = await indexOf([still("a", v(1, 0, 0))], dir);
    const head = readFileSync(join(dir, "index.json"), "utf-8");
    during.sync = () => {
      during.sync = null;
      rmSync(join(dir, LOCK), { recursive: true, force: true });
      leave(dir, "other", { pid: process.pid, host: hostname() });
    };
    await expect(index.write({ put: [still("b", v(0, 1, 0))] })).rejects.toMatchObject({ code: "busy" });
    expect(readFileSync(join(dir, "index.json"), "utf-8")).toBe(head);
    // The other's lock is not this writer's to give back.
    expect(readdirSync(join(dir, LOCK))).toEqual(["other.json"]);
  });

  it("taken while the living are copied stops the copy: the write stays, the old files with it", async () => {
    const dir = scratch();
    const index = await indexOf(Array.from({ length: 1100 }, (_, k) => still(`x${k}`, v(1, k, 0))), dir);
    during.sync = () => {
      if (!existsSync(join(dir, "vectors.2.f32"))) return;
      during.sync = null;
      rmSync(join(dir, LOCK), { recursive: true, force: true });
      leave(dir, "other", { pid: process.pid, host: hostname() });
    };
    await index.write({ remove: Array.from({ length: 1090 }, (_, k) => `x${k}`) });
    expect(JSON.parse(readFileSync(join(dir, "index.json"), "utf-8")).head.generation).toBe(1);
    expect(open(dir).size).toBe(10);
  });

  it("of a live process counts, until no write could take so long", async () => {
    const dir = scratch();
    leave(dir, "old", { pid: process.pid, host: hostname() });
    const long = new Date(Date.now() - 11 * 60_000);
    utimesSync(join(dir, LOCK, "old.json"), long, long);
    await open(dir).write({ put: [still("a", v(1, 0, 0))] });
    expect(open(dir).size).toBe(1);
  });
});

describe("a link where a file of the index should be", () => {
  it("is refused in a sentence that says what to remove, neither read nor written through", async () => {
    for (const name of ["index.json", "rows.1.jsonl", "vectors.1.f32", "writer.lock"]) {
      for (const made of [true, false]) {
        const dir = join(scratch(), "media-index");
        mkdirSync(dir);
        if (made) await indexOf([still("a", v(1, 0, 0))], dir);
        const outside = join(scratch(), "outside");
        writeFileSync(outside, "");
        rmSync(join(dir, name), { force: true });
        symlinkSync(outside, join(dir, name));
        const says = { code: "in-the-way", message: expect.stringMatching(new RegExp(`/media-index/${name.replaceAll(".", "\\.")} is a link.*: remove it, then try again$`)) };
        if (name !== "writer.lock") expect(() => open(dir)).toThrow(expect.objectContaining(says));
        else await expect(open(dir).write({ put: [still("b", v(1, 0, 0))] })).rejects.toMatchObject(says);
        expect(readFileSync(outside, "utf-8")).toBe("");
        rmSync(join(dir, name));
        await MediaIndex.remove(dir);
        await open(dir).write({ put: [still("a", v(1, 0, 0))] });
        expect(open(dir).size).toBe(1);
      }
    }
  });

  it("or a file where the lock's folder should be", async () => {
    const dir = scratch();
    writeFileSync(join(dir, LOCK), "");
    const start = performance.now();
    await expect(open(dir).write({ put: [still("a", v(1, 0, 0))] })).rejects.toMatchObject({ code: "in-the-way", message: expect.stringContaining("writer.lock is a file") });
    await expect(MediaIndex.remove(dir)).rejects.toMatchObject({ code: "in-the-way" });
    expect(performance.now() - start).toBeLessThan(1000);
    expect(readdirSync(dir)).toEqual([LOCK]);
  });
});

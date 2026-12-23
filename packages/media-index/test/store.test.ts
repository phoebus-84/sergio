import { appendFileSync, closeSync, copyFileSync, openSync, readFileSync, readdirSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MediaIndex } from "../src/media-index.js";
import { fakeEmbedder, indexOf, scratch, still, v } from "./fake.js";

const open = (dir: string): MediaIndex => MediaIndex.open(dir, fakeEmbedder());
const find = async (index: MediaIndex, text = "sea"): Promise<string[]> => (await index.byDescription(text, { limit: 100 })).map(({ item }) => item.id);

describe("what is kept", () => {
  it("adds, replaces and removes, and is read back the same", async () => {
    const dir = scratch();
    const index = await indexOf([still("a", v(1, 0, 0), "one", { n: 1 }), still("b", v(0.5, 1, 0)), still("c", v(0, 1, 0))], dir);
    await index.write({ put: [still("c", v(2, 0.1, 0))], remove: ["a", "nobody"] });
    for (const same of [index, open(dir)]) {
      expect(await find(same)).toEqual(["c", "b"]);
      expect(same.size).toBe(2);
      expect(same.get("a")).toBeUndefined();
    }
  });

  it("changes words and meta without touching the vectors", async () => {
    const dir = scratch();
    const index = await indexOf([still("a", v(1, 0, 0), "old", { n: 1 })], dir);
    const vectors = statSync(join(dir, "vectors.1.f32")).size;
    await index.write({ update: [{ id: "a", words: "new", meta: { n: 2 } }, { id: "nobody", words: "x" }] });
    expect(open(dir).get("a")).toMatchObject({ words: "new", meta: { n: 2 }, stamp: "s-a" });
    expect(statSync(join(dir, "vectors.1.f32")).size).toBe(vectors);
  });

  it("keeps what another writer wrote since it was opened", async () => {
    const dir = scratch();
    const [one, two] = [open(dir), open(dir)];
    await one.write({ put: [still("a", v(1, 0, 0))] });
    await two.write({ put: [still("b", v(1, 1, 0))] });
    await Promise.all([one.write({ put: [still("c", v(1, 2, 0))] }), two.write({ put: [still("d", v(1, 3, 0))] })]);
    expect(await find(open(dir))).toEqual(["a", "b", "c", "d"]);
  });

  it("gives an item's vectors back, for a copy of it", async () => {
    const index = await indexOf([still("a", v(3, 0, 0)), { id: "clip", stamp: "c", moments: [{ at: 1, vector: v(0, 2, 0) }, { at: 2, vector: v(0, 0, 4) }] }]);
    expect(await index.momentsOf("clip")).toEqual([{ at: 1, vector: v(0, 1, 0) }, { at: 2, vector: v(0, 0, 1) }]);
  });

  it("refuses a vector of another length and one with no direction, writing nothing", async () => {
    const dir = scratch();
    const index = open(dir);
    await expect(index.write({ put: [still("a", v(1, 0, 0)), still("b", v(1, 0))] })).rejects.toMatchObject({ code: "bad-input" });
    await expect(index.write({ put: [still("b", v(0, 0, 0))] })).rejects.toMatchObject({ code: "bad-input" });
    await expect(index.write({ put: [{ id: "c", stamp: "", moments: [] }] })).rejects.toMatchObject({ code: "bad-input" });
    expect(open(dir).size).toBe(0);
  });

  it("lets go of replaced vectors once most are dead, and answers the same", async () => {
    const dir = scratch();
    const index = await indexOf([still("keep", v(1, 0.2, 0), "kept")], dir);
    for (let round = 0; round < 6; round++) {
      await index.write({ put: Array.from({ length: 400 }, (_, k) => still(`x${k}`, v(0.1, 1, k / 400 + round))) });
    }
    expect(readdirSync(dir).sort()).toEqual(["index.json", "rows.2.jsonl", "vectors.2.f32"]);
    expect(statSync(join(dir, "vectors.2.f32")).size).toBeLessThan(401 * 3 * 4 * 3);
    const again = open(dir);
    expect(again.size).toBe(401);
    expect((await again.byDescription("sea", { limit: 1 }))[0]).toMatchObject({ item: { id: "keep", words: "kept" } });
    expect((await again.byDescription("sea", { limit: 1 }))[0]!.picture).toBeCloseTo(1 / Math.sqrt(1.04), 5);
  });
});

describe("a crash in the middle of a write", () => {
  const before = async (): Promise<{ dir: string; head: string }> => {
    const dir = scratch();
    await indexOf([still("a", v(1, 0, 0)), still("b", v(1, 1, 0))], dir);
    return { dir, head: readFileSync(join(dir, "index.json"), "utf-8") };
  };
  /** What the next opening, and a write after it, have to find. */
  const wholeAndWritable = async (dir: string): Promise<void> => {
    expect(await find(open(dir))).toEqual(["a", "b"]);
    await open(dir).write({ put: [still("c", v(1, 9, 0))] });
    expect(await find(open(dir))).toEqual(["a", "b", "c"]);
    expect((await open(dir).byDescription("street", { limit: 1 }))[0]!.item.id).toBe("c");
  };

  it("after the rows and before the vectors: the index is as it was", async () => {
    const { dir } = await before();
    appendFileSync(join(dir, "rows.1.jsonl"), `${JSON.stringify({ id: "half", stamp: "", words: "", meta: null, at: [null], slot: 2 })}\n{"drop":"a"}\n{"id":"to`);
    await wholeAndWritable(dir);
  });

  it("after some of the vectors: the index is as it was", async () => {
    const { dir } = await before();
    appendFileSync(join(dir, "vectors.1.f32"), Buffer.alloc(17, 7));
    await wholeAndWritable(dir);
  });

  it("after both, before they count: the index is as it was", async () => {
    const { dir, head } = await before();
    await open(dir).write({ put: [still("a", v(0, 0, 1)), still("lost", v(9, 1, 0))], remove: ["b"] });
    writeFileSync(join(dir, "index.json"), head);
    await wholeAndWritable(dir);
  });

  it("in the very first write: there is no index yet", async () => {
    const { dir } = await before();
    const crashed = scratch();
    for (const name of ["rows.1.jsonl", "vectors.1.f32"]) copyFileSync(join(dir, name), join(crashed, name));
    expect(open(crashed).size).toBe(0);
    await open(crashed).write({ put: [still("c", v(1, 0, 0))] });
    expect(await find(open(crashed))).toEqual(["c"]);
  });
});

describe("an index that cannot be trusted", () => {
  it("refuses another model, and another dimension, and is built again once removed", async () => {
    const dir = scratch();
    await indexOf([still("a", v(1, 0, 0))], dir);
    expect(() => MediaIndex.open(dir, fakeEmbedder("fake@2"))).toThrow(/built with the model fake@1 .*not fake@2.*built again/);
    try {
      MediaIndex.open(dir, fakeEmbedder("fake@1", 4));
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "other-model" });
    }
    writeFileSync(join(dir, "note.txt"), "not the index's");
    await MediaIndex.remove(dir);
    expect(readdirSync(dir)).toEqual(["note.txt"]);
    const other = MediaIndex.open(dir, fakeEmbedder("fake@2"));
    await other.write({ put: [still("b", v(1, 0, 0))] });
    expect(MediaIndex.open(dir, fakeEmbedder("fake@2")).size).toBe(1);
  });

  it("says it is damaged when its files are shorter than it counts, or say nothing", async () => {
    const damaged = async (harm: (dir: string) => void): Promise<void> => {
      const dir = scratch();
      await indexOf([still("a", v(1, 0, 0)), still("b", v(1, 1, 0))], dir);
      harm(dir);
      expect(() => open(dir)).toThrow(expect.objectContaining({ code: "damaged" }));
      await MediaIndex.remove(dir);
      expect(open(dir).size).toBe(0);
    };
    await damaged((dir) => truncateSync(join(dir, "vectors.1.f32"), 20));
    await damaged((dir) => truncateSync(join(dir, "rows.1.jsonl"), 20));
    await damaged((dir) => writeFileSync(join(dir, "index.json"), "{"));
  });

  it("knows a changed index.json, whichever bit of what it says it is", async () => {
    const dir = scratch();
    await indexOf([still("a", v(1, 0, 0)), still("b", v(1, 1, 0))], dir);
    const file = join(dir, "index.json");
    const whole = readFileSync(file);
    const said = JSON.stringify(JSON.parse(whole.toString("utf-8")));
    let changed = 0;
    for (let bit = 0; bit < whole.length * 8; bit++) {
      const bytes = Buffer.from(whole);
      bytes[bit >> 3]! ^= 1 << (bit & 7);
      let same = false;
      try { same = JSON.stringify(JSON.parse(bytes.toString("utf-8"))) === said; } catch { /* no JSON: damage */ }
      if (same) continue;
      changed++;
      writeFileSync(file, bytes);
      let found: unknown = "opened";
      try { open(dir); } catch (error) { found = (error as { code?: string }).code; }
      expect(found, `bit ${bit}`).toBe("damaged");
    }
    expect(changed).toBeGreaterThan(500);
  });

  it("never answers from bytes that changed under it", async () => {
    const three = async (): Promise<string> => {
      const dir = scratch();
      await indexOf([still("a", v(1, 0, 0)), still("b", v(0, 1, 0)), { id: "clip", stamp: "c", moments: [{ at: 1, vector: v(0, 0, 1) }, { at: 2, vector: v(0, 1, 1) }] }], dir);
      return dir;
    };
    const rows = async (harm: (text: string) => string): Promise<void> => {
      const dir = await three();
      const file = join(dir, "rows.1.jsonl");
      const text = readFileSync(file, "utf-8");
      expect(harm(text)).not.toBe(text);
      expect(harm(text)).toHaveLength(text.length);
      writeFileSync(file, harm(text));
      expect(() => open(dir)).toThrow(expect.objectContaining({ code: "damaged" }));
    };
    await rows((text) => text.replace('"slot":0', '"slot":1'));
    await rows((text) => text.replace('"at":[1,2]', '"at":[1,9]'));
    const vectors = async (offset: number, value: number): Promise<void> => {
      const dir = await three();
      const file = openSync(join(dir, "vectors.1.f32"), "r+");
      writeSync(file, new Uint8Array(Float32Array.of(value).buffer), 0, 4, offset);
      closeSync(file);
      const index = open(dir);
      for (const asked of [() => index.byDescription("sea"), () => index.like("clip"), () => index.mostDifferent(["a", "b", "clip"], 2)]) {
        await expect(asked()).rejects.toMatchObject({ code: "damaged" });
      }
    };
    await vectors(0, Number.NaN);
    await vectors(4, 0.25);
    await vectors(12, Number.POSITIVE_INFINITY);
  });
});

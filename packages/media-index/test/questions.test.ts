import { describe, expect, it } from "vitest";
import { wordScores } from "../src/words.js";
import { indexOf, still, v } from "./fake.js";

const ids = (found: { item: { id: string } }[]): string[] => found.map(({ item }) => item.id);

describe("by description", () => {
  const beach = () => indexOf([
    still("bay", v(5, 1, 0)), still("harbour", v(1, 1, 0)), still("alley", v(0, 1, 0.1)), still("face", v(0, 0, 2)),
  ]);

  it("answers the nearest first, by the cosine and not by a vector's length", async () => {
    const hits = await (await beach()).byDescription("sea");
    expect(ids(hits)).toEqual(["bay", "harbour", "alley", "face"]);
    expect(hits[0]!.score).toBeCloseTo(5 / Math.sqrt(26), 5);
    expect(hits[1]!.picture).toBeCloseTo(Math.SQRT1_2, 5);
    expect(hits[0]!.words).toBeNull();
  });

  it("answers no more than asked", async () => {
    expect(ids(await (await beach()).byDescription("sea", { limit: 1 }))).toEqual(["bay"]);
  });

  it("answers a clip once, with the moment that matched best", async () => {
    const index = await indexOf([
      still("face", v(0.1, 0, 1)),
      { id: "walk", stamp: "w", moments: [{ at: 0.5, vector: v(0, 1, 0) }, { at: 7.25, vector: v(9, 1, 0) }, { at: 12, vector: v(3, 1, 0) }] },
    ]);
    const hits = await index.byDescription("sea");
    expect(hits.map(({ item, at }) => [item.id, at])).toEqual([["walk", 7.25], ["face", null]]);
    expect((await index.byDescription("street"))[0]).toMatchObject({ at: 0.5 });
  });

  it("blends in the items' own words by the weight given", async () => {
    const index = await indexOf([still("bay", v(1, 0, 0), "DSC 0012"), still("wall", v(0.5, 1, 0), "the sea, painted"), still("face", v(0, 0, 1), "")]);
    expect(ids(await index.byDescription("sea", { wordsWeight: 0 }))).toEqual(["bay", "wall", "face"]);
    expect(ids(await index.byDescription("sea", { wordsWeight: 0.2 }))).toEqual(["bay", "wall", "face"]);
    const byWords = await index.byDescription("sea", { wordsWeight: 0.8 });
    expect(ids(byWords)).toEqual(["wall", "bay", "face"]);
    expect(byWords[0]).toMatchObject({ words: 1 });
    expect(byWords[1]!.score).toBeCloseTo(0.2, 5);
    const only = await index.byDescription("sea", { wordsWeight: 1 });
    expect(only.map(({ score }) => score)).toEqual([1, 0, 0]);
  });

  it("reads the words a caller knows to be newer than those indexed", async () => {
    const index = await indexOf([still("bay", v(1, 0, 0)), still("wall", v(0, 1, 0))]);
    expect(ids(await index.byDescription("sea", { wordsWeight: 1, wordsOf: ({ id }) => (id === "wall" ? "sea" : "") }))).toEqual(["wall", "bay"]);
  });

  it("never answers what the caller leaves out, by id or by a predicate", async () => {
    const index = await beach();
    expect(ids(await index.byDescription("sea", { ids: ["face", "alley", "nobody"] }))).toEqual(["alley", "face"]);
    expect(ids(await index.byDescription("sea", { where: ({ id }) => id !== "bay" }))).toEqual(["harbour", "alley", "face"]);
    expect(await index.byDescription("sea", { ids: ["bay"], where: () => false })).toEqual([]);
  });

  it("refuses an empty description, a weight that is none and a number of answers that is none", async () => {
    const index = await beach();
    await expect(index.byDescription("  ")).rejects.toMatchObject({ code: "bad-input" });
    await expect(index.byDescription("sea", { wordsWeight: 1.2 })).rejects.toMatchObject({ code: "bad-input" });
    await expect(index.byDescription("sea", { limit: 0 })).rejects.toMatchObject({ code: "bad-input" });
  });

  it("stops when it is told to", async () => {
    await expect((await beach()).byDescription("sea", { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
  });
});

describe("the words' own score", () => {
  it("counts a rare word for more than a common one, in any case and without accents", () => {
    const [both, rare, common, none] = wordScores("Caffè notte", ["caffe NOTTE", "caffè", "notte", ""]);
    expect(both).toBe(1);
    expect(none).toBe(0);
    expect(rare).toBeCloseTo(common!, 5);
    const [once, often] = wordScores("notte faro", ["faro", "notte", "notte", "notte"]);
    expect(once!).toBeGreaterThan(often!);
  });

  it("takes whole words, and lets one or two letters say nothing", () => {
    const [romance, rome] = wordScores("a man in Rome", ["in a romance", "Rome"]);
    expect(romance).toBe(0);
    // One of the two words that count, "man" being the rarer.
    expect(rome!).toBeGreaterThan(0.3);
    expect(rome!).toBeLessThan(0.5);
    expect(wordScores("a", ["a"])).toEqual([0]);
  });
});

describe("like this one", () => {
  // Three near-copies of one picture close to the seed, and two others a little further, on different sides.
  const set = () => indexOf([
    still("seed", v(1, 0, 0)), still("copy1", v(1, 0.1, 0)), still("copy2", v(1, 0.11, 0)), still("copy3", v(1, 0.12, 0)),
    still("left", v(1, -0.6, 0)), still("up", v(1, 0, 0.8)),
  ]);

  it("is simply the nearest without diversity, and never the seed", async () => {
    expect(ids(await (await set()).like("seed", { limit: 3, diversity: 0 }))).toEqual(["copy1", "copy2", "copy3"]);
  });

  it("leaves near-duplicates of what it chose for later as diversity grows", async () => {
    const chosen = ids(await (await set()).like("seed", { limit: 3, diversity: 0.6 }));
    expect(chosen[0]).toBe("copy1");
    expect([...chosen.slice(1)].sort()).toEqual(["left", "up"]);
  });

  it("does not depend on how many copies there are", async () => {
    // 150 near-copies of the seed, and three others far behind them.
    const many = await indexOf([
      still("seed", v(1, 0, 0)), ...Array.from({ length: 150 }, (_, k) => still(`copy${k}`, v(1, 0.0001 * k, 0))),
      still("left", v(1, -1.5, 0)), still("up", v(1, 0, 1.6)), still("away", v(0.3, 1, -1)),
    ]);
    for (const diversity of [0.1, 0.5, 0.9]) {
      const chosen = ids(await many.like("seed", { limit: 5, diversity }));
      expect(chosen).toHaveLength(5);
      expect(chosen.filter((id) => !id.startsWith("copy")).sort(), `diversity ${diversity}`).toEqual(["away", "left", "up"]);
    }
    expect(ids(await many.like("seed", { limit: 5, diversity: 0 })).every((id) => id.startsWith("copy"))).toBe(true);
  });

  it("starts from the moment asked of a clip", async () => {
    const index = await indexOf([
      { id: "clip", stamp: "c", moments: [{ at: 1, vector: v(1, 0, 0) }, { at: 9, vector: v(0, 0, 1) }] }, still("bay", v(1, 0.1, 0)), still("face", v(0, 0.1, 1)),
    ]);
    expect(ids(await index.like("clip", { at: 0, limit: 1 }))).toEqual(["bay"]);
    expect(ids(await index.like("clip", { at: 8, limit: 1 }))).toEqual(["face"]);
  });

  it("holds to the caller's filter and refuses a seed it does not know", async () => {
    const index = await set();
    expect(ids(await index.like("seed", { diversity: 0, limit: 2, where: ({ id }) => !id.startsWith("copy") }))).toEqual(["left", "up"]);
    await expect(index.like("nobody")).rejects.toMatchObject({ code: "not-indexed" });
    await expect(index.like("seed", { diversity: 2 })).rejects.toMatchObject({ code: "bad-input" });
  });
});

describe("keep the different ones", () => {
  const set = () => indexOf([still("sea1", v(1, 0, 0)), still("sea2", v(1, 0.05, 0)), still("street", v(0, 1, 0)), still("face", v(0.2, 0.2, 1)), still("sea3", v(1, 0, 0.05))]);
  const all = ["sea1", "sea2", "street", "face", "sea3"];

  it("keeps the most unlike each other", async () => {
    const picks = await (await set()).mostDifferent(all, 3);
    expect(ids(picks).filter((id) => !id.startsWith("sea")).sort()).toEqual(["face", "street"]);
    expect(picks).toHaveLength(3);
    expect(picks[0]!.apart).toBeNull();
    expect(picks[1]!.apart!).toBeGreaterThanOrEqual(picks[2]!.apart!);
  });

  it("answers only of the list, each once, and all of it when it is short", async () => {
    const index = await set();
    expect(ids(await index.mostDifferent(["sea1", "sea2", "sea1"], 5)).sort()).toEqual(["sea1", "sea2"]);
    expect(ids(await index.mostDifferent(all, 3, { where: ({ id }) => id !== "face" }))).not.toContain("face");
    expect(ids(await index.mostDifferent(["street"], 4))).toEqual(["street"]);
    await expect(index.mostDifferent(["sea1", "nobody"], 2)).rejects.toMatchObject({ code: "not-indexed" });
  });
});

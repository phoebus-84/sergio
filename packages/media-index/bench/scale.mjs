#!/usr/bin/env node
// How long an index of many vectors takes, on this machine:
//   npm run build && node bench/scale.mjs [vectors=50000] [dimension=768] [moments per clip=10]
// Vectors are random: the time does not depend on what they say.

import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MediaIndex } from "../dist/index.js";

const [vectors = 50_000, dimension = 768, moments = 10] = process.argv.slice(2).map(Number);
const random = () => Float32Array.from({ length: dimension }, () => Math.random() - 0.5);
const embedder = { model: "random", dimension, pictures: async () => [], text: async (texts) => texts.map(random) };
const dir = mkdtempSync(join(tmpdir(), "media-index-scale-"));
const timed = async (what, work, runs = 5) => {
  const took = [];
  let result;
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    result = await work();
    took.push(performance.now() - start);
  }
  took.sort((a, b) => a - b);
  console.log(`${what}: ${took[Math.floor(runs / 2)].toFixed(0)} ms (median of ${runs}; ${took[0].toFixed(0)} to ${took.at(-1).toFixed(0)})`);
  return result;
};
try {
  const index = MediaIndex.open(dir, embedder);
  const clips = Math.ceil(vectors / moments);
  await timed(`write ${vectors} vectors of ${dimension}, 100 clips at a time`, async () => {
    for (let from = 0; from < clips; from += 100) {
      await index.write({
        put: Array.from({ length: Math.min(100, clips - from) }, (_, k) => ({
          id: `clip-${from + k}`, stamp: `${from + k}`, words: `rain street ${from + k}`,
          moments: Array.from({ length: moments }, (_, at) => ({ at, vector: random() })),
        })),
      });
    }
  }, 1);
  console.log(`on disk: ${(readdirSync(dir).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0) / 1e6).toFixed(0)} MB`);
  const opened = await timed(`open (${clips} clips)`, async () => MediaIndex.open(dir, embedder));
  const before = process.memoryUsage().rss;
  await timed("by description", () => opened.byDescription("x", { limit: 20 }));
  await timed("by description, with words", () => opened.byDescription("rain 12", { limit: 20, wordsWeight: 0.3 }));
  await timed("by description, one clip in a hundred admitted", () => opened.byDescription("x", { limit: 20, where: ({ id }) => id.endsWith("00") }));
  await timed("like this one", () => opened.like("clip-7", { limit: 20 }));
  await timed("the 20 most different of 200", () => opened.mostDifferent(Array.from({ length: 200 }, (_, k) => `clip-${k}`), 20));
  console.log(`memory the questions added: ${((process.memoryUsage().rss - before) / 1e6).toFixed(0)} MB`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { measureSync, pearson } from "../src/index.js";

const FPS = 24;
// A voice over 4 s: syllables about five a second, silent between 1.5 s and 2 s.
const loudness = (t: number) => (t >= 1.5 && t < 2 ? 0 : Math.max(0, Math.sin(t * Math.PI * 5)) ** 2);
const voice = Array.from({ length: 4 * FPS }, (_, f) => loudness(f / FPS));

test("pearson: the same series correlates fully, a reversed one not", () => {
  assert.equal(pearson([1, 2, 3, 4], [1, 2, 3, 4]), 1);
  assert.ok(pearson([1, 2, 3, 4], [4, 3, 2, 1]) < -0.99);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]), 0);
});

test("a mouth that opens a frame before the voice is found to lead by one frame", () => {
  const areas = voice.map((_, f) => Math.round((voice[f + 1] ?? 0) * 400));
  const report = measureSync({ areas, fps: FPS, energyAt: loudness, from: 0, to: 4, bilabials: [] });
  assert.equal(report.seen, true);
  assert.equal(report.bestLead!.frames, 1);
  assert.ok(report.bestLead!.r > 0.95);
  // The silence in the middle is shut in every frame.
  assert.equal(report.silencesShut, 1);
});

test("a closing shut in one frame counts as shut, not as held for two", () => {
  const areas = voice.map((v) => Math.round(v * 400) + 50);
  areas[24] = 0; // shut at 1 s, for one frame
  areas[60] = 0; areas[61] = 0; // shut at 2.5 s, for two
  const report = measureSync({
    areas, fps: FPS, energyAt: loudness, from: 0, to: 4,
    bilabials: [{ t: 1.0, end: 1.03 }, { t: 2.5, end: 2.53 }, { t: 3.2, end: 3.23 }],
  });
  assert.deepEqual(report.bilabialsShut, { shut: 2, of: 3, twoFrames: 1 });
});

test("a face not seen is said not seen, with no numbers, not with zeros", () => {
  const report = measureSync({ areas: voice.map(() => 0), fps: FPS, energyAt: loudness, from: 0, to: 4, bilabials: [{ t: 1, end: 1.03 }] });
  assert.deepEqual(report, { seen: false, pearson: null, bestLead: null, bilabialsShut: null, silencesShut: null });
});

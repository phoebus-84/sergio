import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPRESSIONS, faceTrack, parseFeels, parseLooks, type FaceTrack, type TrackInput } from "../src/index.js";

// The words of a 4.64 s Italian line, timed as a forced aligner timed them: "ponte" got 0.08 s.
const WORDS = [
  ["Buongiorno,", 0, 0.72], ["maestro!", 0.72, 1.196], ["Mi", 1.684, 1.764], ["porti", 1.764, 2.08],
  ["a", 2.08, 2.16], ["vedere", 2.16, 2.56], ["le", 2.56, 2.64], ["lampade", 2.64, 3.12],
  ["del", 3.12, 3.224], ["ponte,", 3.604, 3.684], ["per", 3.933, 4.013], ["favore?", 4.013, 4.54],
].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number }));

/** 30 Hz energy: loud inside the words, and a voice between "del" and "ponte" where the aligner put none. */
function energy(seconds = 4.64, voicedGaps: [number, number][] = [[3.3, 3.5]]) {
  const values: number[] = [];
  for (let i = 0; i <= Math.round(seconds * 30); i++) {
    const t = i / 30;
    const inWord = WORDS.some((w) => t >= w.start && t < w.end);
    const inGap = voicedGaps.some(([a, b]) => t >= a && t < b);
    values.push(inWord || inGap ? 0.8 : 0);
  }
  return { rate: 30, values };
}

const LINE: TrackInput = { words: WORDS, energy: energy(), audioSeconds: 4.64, language: "it", offset: 0.5, tail: 0.6 };

function holds(track: FaceTrack) {
  return track.visemes.map((e, i) => ({ v: e.v, t: e.t, held: (track.visemes[i + 1]?.t ?? track.duration) - e.t }));
}

test("no mouth is held under 60 ms; m b p and u w get two frames wherever their neighbours have room", () => {
  const track = faceTrack(LINE);
  const twoFrames = Math.max(0.06, 2 / 24);
  const h = holds(track);
  const least = (v: string) => (v === "A" || v === "F" ? twoFrames : 0.06);
  for (let i = 1; i < h.length; i++) {
    assert.ok(h[i]!.held >= 0.06 - 1e-6, `${h[i]!.v} at ${h[i]!.t} held ${h[i]!.held.toFixed(3)} s`);
    if ((h[i]!.v === "A" || h[i]!.v === "F") && h[i]!.held < twoFrames - 1e-6) {
      // Shorter than two frames only where the mouths either side are already as short as they may be.
      const squeezed = (k: number) => k > 0 && k < h.length && h[k]!.held <= least(h[k]!.v) + 0.0011;
      assert.ok(squeezed(i - 1) || squeezed(i + 1), `${h[i]!.v} at ${h[i]!.t} could have had two frames`);
    }
  }
});

test("a vowel between two closings stays: Mi porti keeps its i", () => {
  const track = faceTrack(LINE);
  const around = track.visemes.filter((e) => e.t > 2.0 && e.t < 2.3).map((e) => e.v).join("");
  assert.equal(around, "ABAE");
});

test("every m b p closes the mouth, and is listed", () => {
  const track = faceTrack(LINE);
  assert.equal(track.checks.bilabials.length, 8);
  for (const b of track.checks.bilabials) {
    const shut = track.visemes.some((e, i) => e.v === "A" && e.t <= b.t + 0.001 && (track.visemes[i + 1]?.t ?? track.duration) > b.t - 0.1);
    assert.ok(shut, `${b.phoneme} of ${b.word} at ${b.t}`);
  }
  assert.equal(track.rules, "it-g2p@1");
  assert.equal(track.visemeSet, "studio-9");
});

test("a silence of 0.3 s or more rests the mouth; a shorter one does not", () => {
  const track = faceTrack(LINE);
  // After "maestro" (ends 1.196 + offset 0.5) the voice stops for 0.49 s.
  assert.ok(track.visemes.some((e) => e.v === "X" && Math.abs(e.t - (0.5 + 1.196 - 0.04 + 0.02)) < 0.011), "X after maestro");
  // Between "a" and "vedere" there is no silence at all.
  const between = track.visemes.filter((e) => e.t > 0.5 + 2.0 && e.t < 0.5 + 2.2);
  assert.ok(!between.some((e) => e.v === "X"));
  // The line begins and ends at rest.
  assert.equal(track.visemes[0]!.v, "X");
  assert.equal(track.visemes.at(-1)!.v, "X");
});

test("a word too short for its sounds borrows time from the side of it where the voice is", () => {
  const track = faceTrack(LINE);
  const ponte = track.checks.shortWords.find((w) => w.word === "ponte,");
  assert.ok(ponte, JSON.stringify(track.checks.shortWords));
  assert.ok(ponte.now[0] < 3.604 - 0.1, `starts earlier: ${ponte.now[0]}`);
  assert.equal(ponte.now[1], 3.684);
});

test("a language without rules follows the voice's energy: closed where it drops, wider where it is loud", () => {
  const dip = energy(4.64, []);
  // Inside "lampade" the voice drops for a moment.
  for (let i = Math.round(2.85 * 30); i <= Math.round(2.95 * 30); i++) dip.values[i] = 0.01;
  const track = faceTrack({ ...LINE, language: "fr", energy: dip });
  assert.equal(track.rules, "energy@1");
  assert.ok(track.visemes.every((e) => ["A", "B", "C", "D", "X"].includes(e.v)), track.visemes.map((e) => e.v).join(""));
  assert.ok(track.visemes.some((e) => e.v === "A" && e.t > 0.5 + 2.7 && e.t < 0.5 + 3.0), "closed in the dip");
  assert.equal(track.checks.bilabials.length, 0);
});

test("the eyes blink when the gaze moves more than 20°, and never twice within a second", () => {
  const track = faceTrack({ ...LINE, looks: parseLooks("camera@0,up-left@1.2,camera@1.6") });
  assert.ok(track.blinks.some((b) => b.why === "gaze-shift" && Math.abs(b.t - 1.7) < 1e-6), JSON.stringify(track.blinks));
  for (let i = 1; i < track.blinks.length; i++) assert.ok(track.blinks[i]!.t - track.blinks[i - 1]!.t >= 1 - 1e-9);
  assert.deepEqual(track.gaze.map((g) => g.at), ["camera", "up-left", "camera"]);
  assert.deepEqual([track.gaze[0]!.from, track.gaze.at(-1)!.to], [0, track.duration]);
});

test("the same seed makes the same face; another seed blinks elsewhere", () => {
  assert.deepEqual(faceTrack(LINE), faceTrack(LINE));
  assert.notDeepEqual(faceTrack(LINE).blinks, faceTrack({ ...LINE, seed: 7 }).blinks);
});

test("open follows the energy at its rate, over the whole track", () => {
  const track = faceTrack(LINE);
  assert.equal(track.duration, 5.74);
  assert.equal(track.open.rate, 30);
  assert.equal(track.open.values.length, Math.round(5.74 * 30) + 1);
  assert.equal(track.open.values[0], 0);
  assert.ok(Math.max(...track.open.values) > 0.7);
});

test("feelings are named, timed from the start of the voice, and an unknown one is refused with the names there are", () => {
  const feels = parseFeels("happy@0:0.8,asking@1.6", 4.64);
  assert.deepEqual(feels, [{ at: 0, name: "happy", intensity: 0.8 }, { at: 1.6, name: "asking", intensity: 0.8 }]);
  assert.deepEqual(parseFeels("sad→happy", 4), [{ at: 0, name: "sad", intensity: 0.8 }, { at: 2, name: "happy", intensity: 0.8 }]);
  assert.throws(() => parseFeels("puzzled", 4), new RegExp(`puzzled.*${EXPRESSIONS.join(", ")}`));
  // A feeling over the whole line, with its intensity and no time: from the start.
  assert.deepEqual(parseFeels("happy:0.6", 4), [{ at: 0, name: "happy", intensity: 0.6 }]);
  assert.deepEqual(parseFeels("sad", 4), [{ at: 0, name: "sad", intensity: 0.8 }]);
  const track = faceTrack({ ...LINE, feels });
  assert.deepEqual(track.expressions.map((e) => [e.name, e.from, e.to]), [["happy", 0, 2.1], ["asking", 2.1, 5.74]]);
});

test("a line whose first sound is at its very start begins in that sound's mouth, once", () => {
  // "Piano, ragazzo." said from the first instant, with no face before the voice.
  const words = [{ text: "Piano,", start: 0, end: 0.42 }, { text: "ragazzo.", start: 0.9, end: 1.5 }];
  const track = faceTrack({ words, energy: { rate: 30, values: Array.from({ length: 61 }, (_, i) => (i / 30 < 1.5 ? 0.8 : 0)) }, audioSeconds: 2, language: "it" });
  assert.equal(track.visemes[0]!.t, 0);
  assert.equal(track.visemes[0]!.v, "A");
  for (let i = 1; i < track.visemes.length; i++) assert.ok(track.visemes[i]!.t > track.visemes[i - 1]!.t, JSON.stringify(track.visemes.slice(0, 4)));
});

test("whatever the words and the frame rate, the mouths follow one another in time, the first at 0", async () => {
  const { mulberry32 } = await import("../src/index.js");
  const rnd = mulberry32(2026);
  const VOCAB = {
    it: ["Buongiorno", "Papà", "mamma", "uva", "vuoi", "bimbo", "fuori", "piano", "fumo", "ombra", "mi", "pu"],
    en: ["Bob", "maybe", "food", "who", "move", "up", "puppy", "oh", "be", "map", "wow", "bump"],
    fr: ["bonjour", "papa", "vous", "pomme", "bébé", "oui"],
  } as const;
  let cases = 0;
  for (const language of ["it", "en", "fr"] as const) {
    for (let n = 0; n < 400; n++) {
      const fps = [24, 25, 30][n % 3]!;
      let t = rnd() * 0.15;
      const words = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => {
        const pool = VOCAB[language];
        const word = { text: pool[Math.floor(rnd() * pool.length)]!, start: t, end: t + 0.05 + rnd() * 0.5 };
        t = word.end + (rnd() < 0.3 ? 0.3 + rnd() * 0.4 : rnd() * 0.08);
        return word;
      });
      const seconds = t + 0.2;
      const values = Array.from({ length: Math.round(seconds * 30) + 1 }, (_, i) => (words.some((w) => i / 30 >= w.start && i / 30 < w.end) ? 0.2 + rnd() * 0.8 : 0));
      const track = faceTrack({ words, energy: { rate: 30, values }, audioSeconds: seconds, language, fps });
      assert.equal(track.visemes[0]!.t, 0);
      for (let i = 1; i < track.visemes.length; i++) {
        assert.ok(track.visemes[i]!.t > track.visemes[i - 1]!.t, `${language} at ${fps} fps, ${JSON.stringify(words)}: ${JSON.stringify(track.visemes.slice(Math.max(0, i - 2), i + 1))}`);
      }
      cases++;
    }
  }
  assert.equal(cases, 1200);
});

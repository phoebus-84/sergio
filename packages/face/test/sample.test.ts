import { test } from "node:test";
import assert from "node:assert/strict";
import { FACES, MOUTHS, frameAt, restFrame, sampleFace, type FaceTrack } from "../src/index.js";

// A face held by hand: rest, a closing at 1 s, wide open at 1.2 s, rest at 1.6 s; the voice always loud.
const TRACK: FaceTrack = {
  duration: 3,
  visemeSet: "studio-9",
  visemes: [{ t: 0, v: "X" }, { t: 1, v: "A" }, { t: 1.2, v: "D" }, { t: 1.6, v: "X" }],
  open: { rate: 30, values: Array.from({ length: 91 }, () => 1) },
  expressions: [
    { from: 0, to: 1.5, name: "happy", intensity: 0.8, ease: 0.25 },
    { from: 1.5, to: 3, name: "asking", intensity: 0.75, ease: 0.25 },
  ],
  gaze: [{ from: 0, to: 2.5, at: "camera" }, { from: 2.5, to: 3, at: "left" }],
  blinks: [{ t: 2.0 }],
  saccades: { seed: 1, amplitudeDeg: 0, every: [0.6, 2] },
  rules: "it-g2p@1",
  lead: 0.04,
  checks: { bilabials: [], rounds: [], shortWords: [], unknownWords: [], notes: [] },
};

const close = (a: number, b: number, what: string, within = 1e-6) => assert.ok(Math.abs(a - b) <= within, `${what}: ${a} not ${b}`);

test("a closing is shut by the instant of its sound, and stays shut", () => {
  for (const t of [1, 1.1, 1.19]) {
    const f = frameAt(TRACK, t);
    assert.equal(f.v, "A");
    assert.equal(f.mouth.open, 0);
    assert.equal(f.mouth.press, 1);
  }
  // 50 ms before it, the mouth is on its way.
  assert.ok(frameAt(TRACK, 0.975).mouth.press > 0 && frameAt(TRACK, 0.975).mouth.press < 1);
});

test("a wide mouth opens as far as its shape and the voice say", () => {
  const f = frameAt(TRACK, 1.4);
  assert.equal(f.v, "D");
  close(f.mouth.open, MOUTHS.D.open * (0.15 + 0.85 * 1), "D at full voice");
  close(frameAt(TRACK, 1.225).mouth.open, MOUTHS.D.open * 0.5, "halfway from A to D", 1e-3);
});

test("a blink closes in 60 ms, stays shut 40, opens in 90", () => {
  close(frameAt(TRACK, 2.03).lids.upper, 0.5, "closing");
  close(frameAt(TRACK, 2.08).lids.upper, 1, "shut");
  close(frameAt(TRACK, 2.145).lids.upper, 0.5, "opening", 1e-3);
  close(frameAt(TRACK, 2.2).lids.upper, 0, "open");
});

test("a feeling shows at its intensity, and one gives way to the next over 0.25 s", () => {
  close(frameAt(TRACK, 2.5).brows.raise, FACES.asking.raise * 0.75, "asking at 0.75");
  close(frameAt(TRACK, 0.5).corners, FACES.neutral.corners + (FACES.happy.corners - FACES.neutral.corners) * 0.8, "happy at 0.8");
  const midway = frameAt(TRACK, 1.5).brows.raise;
  close(midway, FACES.happy.raise * 0.8 * 0.5 + FACES.asking.raise * 0.75 * 0.5, "halfway between them");
});

test("the eyes go to a direction in 80 ms; a target that is someone leaves the direction to who draws the face", () => {
  assert.deepEqual(frameAt(TRACK, 1).gaze, { x: 0, y: 0 });
  assert.deepEqual(frameAt(TRACK, 2.7).gaze, { x: -25, y: 0 });
  const quick = frameAt(TRACK, 2.54).gaze.x;
  assert.ok(quick < 0 && quick > -25, `on the way: ${quick}`);
  const someone = { ...TRACK, gaze: [{ from: 0, to: 3, at: "the other" }] };
  assert.equal(frameAt(someone, 1).look, "the other");
  assert.equal(frameAt(TRACK, 1).look, "camera");
});

test("one frame per video frame, the first at 0", () => {
  const frames = sampleFace(TRACK, 24);
  assert.equal(frames.length, Math.ceil(3 * 24));
  assert.deepEqual(frames[24], frameAt(TRACK, 1));
});

test("a face at rest: mouth at rest, eyes open and ahead, the feeling it is given", () => {
  const rest = restFrame();
  assert.equal(rest.v, "X");
  assert.equal(rest.mouth.open, 0);
  assert.deepEqual([rest.lids.upper, rest.gaze.x, rest.gaze.y], [0, 0, 0]);
  close(restFrame({ name: "sad", intensity: 1 }).corners, FACES.sad.corners, "sad");
});

test("a kit takes a face as its frames at the video's rate, from a moment of its item", async () => {
  const { kitFace } = await import("../src/index.js");
  const face = kitFace(TRACK, 30, 1.5);
  assert.deepEqual([face.fps, face.from, face.frames.length], [30, 1.5, 90]);
  assert.deepEqual(face.frames[30], frameAt(TRACK, 1));
});

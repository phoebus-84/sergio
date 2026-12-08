// The face on a real head, in Blender: run with BLENDER_LIVE=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { blenderExecutable } from "../src/index.js";
import { faceFiles, makeFace } from "../src/face-make.js";
import { rigShot } from "../src/rig-shot.js";
import { stageShot } from "../src/stage-shot.js";
import { MOUTHS, restFrame, type FaceFrame } from "@av/face";

const live = { skip: process.env.BLENDER_LIVE !== "1", timeout: 600_000 };

/** The figure of fixtures/face-head.py, with its face painted or not (`low`: 8 cm lower on the head), as a .glb. */
export function faceHead(dir: string, painted: boolean, options: { low?: boolean } = {}): string {
  const path = join(dir, `${painted ? "painted" : "plain"}${options.low ? "-low" : ""}.glb`);
  const made = spawnSync(blenderExecutable(), [
    "--background", "--factory-startup", "--python", fileURLToPath(new URL("./fixtures/face-head.py", import.meta.url)), "--", path, painted ? "1" : "0", ...(options.low ? ["low"] : []),
  ], { encoding: "utf8" });
  if (made.status !== 0 || !made.stdout.includes("FACE-HEAD")) throw new Error(`face-head.py failed: ${made.stdout.slice(-2000)}${made.stderr}`);
  return path;
}

test("LIVE: a painted face is found where it was painted, its brows on their own, and the sheet shows every mouth and feeling", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-make-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { report, faceDir, sheetPath } = await makeFace({ path: faceHead(root, true), outputDir: join(root, "face"), tile: 160 });
  assert.equal(report.found, "painted");
  // The eyes were painted 0.17 m apart on a head 0.5 m wide, at one height.
  assert.ok(Math.abs(report.measured.eyeDistanceOverHeadWidth - 0.34) < 0.02, JSON.stringify(report.measured));
  assert.ok(report.measured.eyeHeightDifferenceOverHeadHeight < 0.01);
  assert.deepEqual(report.measured.brows, { found: 2, mirrored: 0 });
  assert.ok(report.measured.spill < 0.01);
  assert.deepEqual([...report.mouths].sort(), ["A", "B", "C", "D", "E", "F", "G", "H", "X"]);
  assert.deepEqual([...report.expressions].sort(), ["angry", "asking", "happy", "neutral", "sad", "surprised"]);
  // On a round head the mouth is seen at half its size from the front a little past 50°; at 90° it is not seen.
  assert.ok(report.holdsTo >= 50 && report.holdsTo <= 60, `holds to ${report.holdsTo}°: ${JSON.stringify(report.anisotropy)}`);
  // Each thing is said once; the importer's bone shapes are not the rig's.
  assert.equal(new Set(report.notes).size, report.notes.length, report.notes.join(" | "));
  assert.doesNotMatch(report.notes.join(" "), /Icosphere|no weights/);
  assert.ok(report.reliefResidual !== null && report.reliefResidual < 0.1, `a smooth head: ${report.reliefResidual}`);
  assert.ok((await stat(sheetPath)).size > 10_000);
  const face = JSON.parse(await readFile(join(faceDir, "face.json"), "utf8"));
  assert.equal(face.format, "face-layer/1");
  assert.equal(face.relief.flatten[0].name, "mouth");
});

test("LIVE: a mouth painted low on a tall head is found where it was painted", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-make-low-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { report, faceDir } = await makeFace({ path: faceHead(root, true, { low: true }), outputDir: join(root, "face"), tile: 128 });
  assert.equal(report.found, "painted");
  assert.doesNotMatch(report.notes.join(" "), /no painted mouth/);
  // Painted 0.11 m under the eyes, which are 0.17 m apart: 0.65 of their distance.
  const face = JSON.parse(await readFile(join(faceDir, "face.json"), "utf8"));
  const [l, r] = face.eyes as { u: number; v: number }[];
  const below = ((l!.v + r!.v) / 2 - face.mouth.v) / Math.abs(r!.u - l!.u);
  assert.ok(Math.abs(below - 0.65) < 0.06, `the mouth ${below.toFixed(3)} of the eyes' distance under them`);
});

test("LIVE: a head with nothing painted takes a toy's proportions, and says so", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-make-plain-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { report } = await makeFace({ path: faceHead(root, false), outputDir: join(root, "face"), tile: 160 });
  assert.equal(report.found, "proportions");
  assert.match(report.notes.join(" "), /no painted eyes were found/);
  assert.equal(report.mouths.length, 9);
});

test("LIVE: in a shot, the face says what its frames say: the mouth opens where they open it and shuts where they shut it", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-shot-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = faceHead(root, true);
  const { faceDir } = await makeFace({ path, outputDir: join(root, "face"), tile: 128 });
  const shape = (v: "A" | "D"): FaceFrame => { const { moves: _m, ...mouth } = MOUTHS[v]; return { ...restFrame(), v, mouth }; };
  const frames = [...Array.from({ length: 6 }, () => shape("D")), ...Array.from({ length: 6 }, () => shape("A"))];
  const small = { width: 160, height: 160, fps: 12, samples: 1, seconds: 1, framing: "close" as const };
  const { report } = await rigShot({ path, outputDir: join(root, "front"), camera: "front", ...small, face: { files: faceFiles(faceDir), rest: restFrame(), frames } });
  const areas = report.face!.areas;
  assert.ok(areas.slice(0, 6).every((a) => a > 20), `open: ${areas}`);
  assert.ok(areas.slice(6).every((a) => a === 0), `shut: ${areas}`);
  assert.equal(report.face!.seen, true);
  // From behind, the head hides its face: not a pixel of the mouth, even on the head's outline.
  const back = await rigShot({ path, outputDir: join(root, "back"), camera: "back", ...small, face: { files: faceFiles(faceDir), rest: restFrame(), frames } });
  assert.equal(back.report.face!.seen, false);
  assert.ok(back.report.face!.areas.every((a) => a === 0), `back: ${back.report.face!.areas}`);
  // Each frame says how far the face is turned from the camera: none from the front, a quarter turn from the side.
  assert.ok(report.face!.turned.length === areas.length && Math.max(...report.face!.turned) <= 10, `front: ${report.face!.turned}`);
  const side = await rigShot({ path, outputDir: join(root, "side"), camera: "side", ...small, face: { files: faceFiles(faceDir), rest: restFrame(), frames } });
  assert.ok(Math.min(...side.report.face!.turned) >= 80, `side: ${side.report.face!.turned}`);
});

test("LIVE: a close shot holds the whole head of a figure whose head is a third of its height, alone and on a stage", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-close-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The head is 0.5 m of the figure's 1.4, from its bone's root at the chin: a close-up made for a grown body cuts it under the mouth.
  const path = faceHead(root, false);
  const roomy = (head: { base: number; top: number } | undefined, what: string) =>
    assert.ok(head && head.base >= 0.05 && head.top <= 0.95, `${what}: the head from ${head?.base} to ${head?.top} of the picture's height`);
  const small = { width: 160, height: 90, fps: 12, samples: 1 };
  const alone = await rigShot({ path, outputDir: join(root, "alone"), ...small, seconds: 0.25, camera: "front", framing: "close" });
  roomy(alone.report.head, "alone");
  const staged = await stageShot({ outputDir: join(root, "stage"), ...small, camera: { view: "front", framing: "close", follow: false }, players: [{ name: "a", path, does: [{ seconds: 0.25 }] }] });
  roomy(staged.report.players[0]!.head, "on a stage");
});

test("LIVE: on a stage, two faces speak in turn, each mouth measured apart, and one looks at the other with its eyes and its head", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-stage-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = faceHead(root, true);
  const { faceDir } = await makeFace({ path, outputDir: join(root, "face"), tile: 128 });
  const face = { files: faceFiles(faceDir), rest: restFrame() };
  const shape = (v: "A" | "D"): FaceFrame => { const { moves: _m, ...mouth } = MOUTHS[v]; return { ...restFrame(), v, mouth }; };
  const line = (n: number) => Array.from({ length: n }, () => shape("D"));
  const small = { width: 192, height: 108, fps: 12, samples: 1, camera: { view: "front" as const, framing: "full" as const, follow: false } };
  const { report } = await stageShot({
    outputDir: join(root, "turns"), ...small,
    players: [
      { name: "a", path, at: [-0.5, 0], face, does: [{ says: { frames: line(12) } }, { seconds: 1 }] },
      { name: "b", path, at: [0.5, 0], face, does: [{ seconds: 1 }, { says: { frames: line(12) }, looks: "a" }] },
    ],
  });
  const [a, b] = report.players as [typeof report.players[0], typeof report.players[0]];
  const opened = (areas: number[]) => areas.map((x) => (x > 0 ? 1 : 0)).join("");
  assert.equal(opened(a.face!.areas), "1".repeat(12) + "0".repeat(12));
  assert.equal(opened(b.face!.areas), "0".repeat(12) + "1".repeat(12));
  assert.deepEqual(a.face!.says, [{ act: 1, from: 0, seen: true }]);
  assert.deepEqual(b.face!.says, [{ act: 2, from: 1, seen: true }]);
  assert.equal(a.does[0]!.says!.seconds, 1);
  // a is to b's right as b faces the audience: b's eyes go 25° and its head the rest, up to 50°.
  assert.ok(b.face!.head.yaw < -40, `b's head turned ${b.face!.head.yaw}°`);
  assert.equal(a.face!.head.yaw, 0);
  // b's face, turned to a beside it, is seen further from the camera than a's, which looks ahead.
  assert.equal(b.face!.turned.length, b.face!.areas.length);
  assert.ok(Math.max(...b.face!.turned) > Math.max(...a.face!.turned) + 20, `a ${a.face!.turned.join(",")}; b ${b.face!.turned.join(",")}`);
});

test("LIVE: a head turned to look is turned in the picture, also on a body whose clips key the head", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-stage-look-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = faceHead(root, true);
  const { faceDir } = await makeFace({ path, outputDir: join(root, "face"), tile: 128 });
  const { moves: _m, ...mouth } = MOUTHS.D;
  const line = Array.from({ length: 12 }, (): FaceFrame => ({ ...restFrame(), v: "D", mouth }));
  // b nods (its clip keys its head), then says its line: looking at a beside it, or ahead.
  const shot = async (looks: boolean) => (await stageShot({
    outputDir: join(root, looks ? "looks" : "ahead"), width: 192, height: 108, fps: 12, samples: 1, camera: { view: "front", framing: "full", follow: false },
    players: [
      { name: "a", path, at: [-0.5, 0], does: [{ seconds: 2 }] },
      { name: "b", path, at: [0.5, 0], face: { files: faceFiles(faceDir), rest: restFrame() }, does: [{ clip: path }, { says: { frames: line }, ...(looks ? { looks: "a" } : {}) }] },
    ],
  })).report.players[1]!.face!;
  const ahead = await shot(false);
  const looking = await shot(true);
  assert.ok(looking.head.yaw < -40, `b's head turned ${looking.head.yaw}°`);
  // The mouth is measured in a render: turned 40° and more away from the camera, it is seen smaller.
  // A turn made after the clips were played, and played again by the render, would leave it as big.
  const mean = (areas: number[]) => areas.slice(18).reduce((sum, x) => sum + x, 0) / areas.slice(18).length;
  assert.ok(mean(ahead.areas) > 0, `b's mouth unseen ahead: ${ahead.areas.join(",")}`);
  assert.ok(mean(looking.areas) < 0.85 * mean(ahead.areas), `b's open mouth looking ${looking.areas.slice(18).join(",")}; ahead ${ahead.areas.slice(18).join(",")}`);
});

test("LIVE: a face turned away is not seen saying its line, and a line longer than its clip makes the act as long", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "face-stage-away-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = faceHead(root, true);
  const { faceDir } = await makeFace({ path, outputDir: join(root, "face"), tile: 128 });
  const { moves: _m, ...mouth } = MOUTHS.D;
  const frames = Array.from({ length: 24 }, (): FaceFrame => ({ ...restFrame(), v: "D", mouth }));
  const { report } = await stageShot({
    outputDir: join(root, "away"), width: 160, height: 90, fps: 12, samples: 1, camera: { view: "front", framing: "full", follow: false },
    players: [{ name: "away", path, turn: 180, face: { files: faceFiles(faceDir), rest: restFrame() }, does: [{ clip: path, says: { frames } }] }],
  });
  const [away] = report.players;
  assert.equal(away!.face!.says[0]!.seen, false);
  // The clip nods for a second; the line is two.
  assert.equal(away!.does[0]!.seconds, 2);
});

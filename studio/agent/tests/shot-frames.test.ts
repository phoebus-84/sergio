// How many frames a shot renders, counted before Blender starts: what a
// rented machine's estimate, reservation and time limit are made from.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { glbClipSeconds, REST_SECONDS, rigShotFrames, SET_FPS_GUESS, stageShotFrames, TRAVEL_SECONDS, UNKNOWN_CLIP_SECONDS } from "../src/shot-frames.js";
import { BIPED, rigGlb } from "./fixtures/rig-glb.js";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "shot-frames-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const clips: Record<string, number> = { "walk.glb": 1.25, "wave.glb": 3 };
const lengthOf = (file: string) => clips[file] ?? null;

describe("a shot's frames", () => {
  it("reads a clip's length from its .glb: the longest animation", () => {
    const file = join(dir, "rig.glb");
    writeFileSync(file, rigGlb({ ...BIPED, clips: [{ name: "idle", seconds: 1.5, moves: [1] }, { name: "walk", seconds: 4, moves: [7, 9] }] }));
    expect(glbClipSeconds(file)).toBeCloseTo(4, 6);
    writeFileSync(join(dir, "still.glb"), rigGlb(BIPED));
    expect(glbClipSeconds(join(dir, "still.glb"))).toBeNull();
    expect(glbClipSeconds(join(dir, "missing.glb"))).toBeNull();
  });

  it("a rig shot: its seconds, else the clip times its loops, else a body at rest", () => {
    expect(rigShotFrames({ seconds: 10, fps: 24 }, lengthOf)).toBe(240);
    expect(rigShotFrames({ clip: "walk.glb", loops: 4, fps: 30 }, lengthOf)).toBe(150);
    expect(rigShotFrames({ clip: "unreadable.glb", fps: 24 }, lengthOf)).toBe(UNKNOWN_CLIP_SECONDS * 24);
    expect(rigShotFrames({ clip: null }, lengthOf)).toBe(REST_SECONDS * 24);
    expect(rigShotFrames({ seconds: 600, fps: 60 }, lengthOf)).toBe(3600); // never past the shot's limit of 60 s
  });

  it("a stage shot: its seconds, else until the last player has done all it does", () => {
    expect(stageShotFrames({ seconds: 10, fps: 24, players: [{}] }, lengthOf)).toBe(240);
    const players = [
      { does: [{ clip: "wave.glb", loops: 2 }, { seconds: 1.5 }, { turn: 90 }] }, // 6 + 1.5 + 1
      { does: [{ clip: "walk.glb", to: "door" }, { clip: "wave.glb", loops: 0 }] }, // at least a walk's 5 s, then for as long as the shot lasts
    ];
    expect(stageShotFrames({ fps: 24, players }, lengthOf)).toBe(Math.ceil(8.5 * 24));
    expect(stageShotFrames({ fps: 24, players: [{ does: [{ to: [2, 0] }] }] }, lengthOf)).toBe(TRAVEL_SECONDS * 24);
    expect(stageShotFrames({ players: [{}] }, lengthOf)).toBe(REST_SECONDS * 24);
    // a set gives its own frame rate: counted on the long side
    expect(stageShotFrames({ set: "/x/set.blend", seconds: 10, players: [{}] }, lengthOf)).toBe(10 * SET_FPS_GUESS);
  });
});

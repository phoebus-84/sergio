// ---------------------------------------------------------------------------
// How many frames a Blender shot will render, before it is rendered
// ---------------------------------------------------------------------------
// A shot on a rented machine is estimated, reserved in the budget and given a
// time limit from its frames (rented.ts). The shot's length is known before
// Blender starts: the asked seconds, else what its players do — a clip's
// length (read from the .glb) times its loops, an act's own seconds. Where
// only Blender knows (a walk to a place at the clip's pace, a set's own frame
// rate) this counts on the long side, within the shot's limits.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { RIG_SHOT_DEFAULTS, RIG_SHOT_LIMITS } from "@av/blender/rig-shot";
import { readGlb } from "./glb.js";

/** A clip whose length cannot be read is counted as this long. */
export const UNKNOWN_CLIP_SECONDS = 10;
/** A walk to a place without seconds lasts at least this long (its pace is read by Blender). */
export const TRAVEL_SECONDS = 5;
/** A turn alone takes about this long. */
export const TURN_SECONDS = 1;
/** A body at rest, or a stage where nobody does anything, is filmed this long. */
export const REST_SECONDS = 2;
/** A set gives its own frame rate when the call does not: counted as this, until it is read. */
export const SET_FPS_GUESS = 30;

/** The longest clip of a .glb, in seconds; null when the file cannot be read or holds none. */
export function glbClipSeconds(file: string): number | null {
  let glb;
  try {
    glb = readGlb(readFileSync(file));
  } catch {
    return null;
  }
  if (!glb) return null;
  let seconds = 0;
  for (const animation of glb.json.animations ?? []) {
    for (const sampler of animation.samplers ?? []) {
      const end = glb.json.accessors?.[sampler.input]?.max?.[0];
      if (typeof end === "number" && Number.isFinite(end) && end > seconds) seconds = end;
    }
  }
  return seconds > 0 ? seconds : null;
}

const frames = (seconds: number, fps: number) => Math.max(1, Math.ceil(Math.min(seconds, RIG_SHOT_LIMITS.seconds) * fps));

/** A rig shot's frames: its seconds, else the clip times its loops, else a body at rest. */
export function rigShotFrames(shot: { seconds?: number; fps?: number; loops?: number; clip?: string | null }, clipSeconds: (file: string) => number | null = glbClipSeconds): number {
  const fps = shot.fps ?? RIG_SHOT_DEFAULTS.fps;
  if (shot.seconds !== undefined) return frames(shot.seconds, fps);
  if (!shot.clip) return frames(REST_SECONDS, fps);
  return frames((clipSeconds(shot.clip) ?? UNKNOWN_CLIP_SECONDS) * (shot.loops ?? 1), fps);
}

interface Act { clip?: string; seconds?: number; loops?: number; to?: unknown; turn?: number; towards?: string }

/** A stage shot's frames: its seconds, else until the last player has done all it does. */
export function stageShotFrames(
  shot: { seconds?: number; fps?: number; set?: string; players: { does?: Act[] }[] },
  clipSeconds: (file: string) => number | null = glbClipSeconds,
): number {
  const fps = shot.fps ?? (shot.set ? SET_FPS_GUESS : RIG_SHOT_DEFAULTS.fps);
  if (shot.seconds !== undefined) return frames(shot.seconds, fps);
  let longest = 0;
  for (const player of shot.players) {
    let total = 0;
    for (const act of player.does ?? []) {
      if (act.seconds !== undefined) total += act.seconds;
      else if (act.clip !== undefined) {
        // loops 0 plays for as long as the shot lasts: it adds nothing of its own
        const played = (clipSeconds(act.clip) ?? UNKNOWN_CLIP_SECONDS) * (act.loops === 0 ? 0 : act.loops ?? 1);
        total += act.to !== undefined ? Math.max(played, TRAVEL_SECONDS) : played;
      } else if (act.to !== undefined) total += TRAVEL_SECONDS;
      else total += TURN_SECONDS;
    }
    longest = Math.max(longest, total);
  }
  return frames(longest > 0 ? longest : REST_SECONDS, fps);
}

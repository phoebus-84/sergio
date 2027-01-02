// ---------------------------------------------------------------------------
// How many frames a Blender shot will render, before it is rendered
// ---------------------------------------------------------------------------
// A shot on a rented machine is estimated, reserved in the budget and given a
// time limit from its frames (rented.ts). The shot's length is known before
// Blender starts: the asked seconds, else what its players do, act by act as
// packages/blender/python/stage-shot.py times them — a clip's length (read
// from the .glb) times its loops, an act's own seconds, a reach's, a line's
// frames (a line lasts as long as it is said). Where only Blender knows (a
// walk to a place at the clip's pace, a set's own frame rate) this counts on
// the long side, within the shot's limits.
// ---------------------------------------------------------------------------

import { RIG_SHOT_DEFAULTS, RIG_SHOT_LIMITS } from "@av/blender/rig-shot";
import { readGlb } from "./glb.js";
import { readHeldSync } from "@studio/contracts/src/held-files.mjs";

/** A clip whose length cannot be read is counted as this long. */
export const UNKNOWN_CLIP_SECONDS = 10;
/** A walk to a place without seconds lasts at least this long (its pace is read by Blender). */
export const TRAVEL_SECONDS = 5;
/** A turn alone takes about this long. */
export const TURN_SECONDS = 1;
/** A hand's way to what it reaches for, and back (stage-shot.py's REACH_SECONDS): a take or a put lasts twice this. */
export const REACH_SECONDS = 0.4;
/** A reach that says no seconds, in an act with nothing else (stage-shot.py's REACH_LASTS). */
export const REACH_LASTS = 1.5;
/** A body at rest, or a stage where nobody does anything, is filmed this long. */
export const REST_SECONDS = 2;
/** A set gives its own frame rate when the call does not: counted as this, until it is read. */
export const SET_FPS_GUESS = 30;

/** The longest clip of a .glb, in seconds; null when the file cannot be read or holds none. */
export function glbClipSeconds(file: string): number | null {
  let glb;
  try {
    glb = readGlb(readHeldSync("media", file));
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

/** What a stage shot's act holds, as far as its length goes (packages/blender's StageAct). */
interface Act {
  clip?: string;
  seconds?: number;
  loops?: number;
  to?: unknown;
  turn?: number;
  towards?: string;
  reach?: { after?: number; seconds?: number };
  take?: { after?: number };
  put?: { after?: number };
  /** A line: one face per video frame of the shot, so it lasts its frames. */
  says?: { frames: readonly unknown[] };
}

/** How long an act lasts, as stage-shot.py times it; a walk `to` a place at the clip's pace is counted on the long side. */
function actSeconds(act: Act, fps: number, clipSeconds: (file: string) => number | null): number {
  if (act.seconds !== undefined) return act.seconds;
  let seconds: number;
  const touch = act.reach ?? act.take ?? act.put;
  if (act.to !== undefined) {
    // loops 0 is played once in the plan (stage-shot.py's `loops or 1`)
    const played = act.clip !== undefined ? (clipSeconds(act.clip) ?? UNKNOWN_CLIP_SECONDS) * (act.loops || 1) : 0;
    seconds = Math.max(played, TRAVEL_SECONDS);
  } else if (act.clip !== undefined) seconds = (clipSeconds(act.clip) ?? UNKNOWN_CLIP_SECONDS) * (act.loops || 1);
  else if (touch) seconds = (touch.after ?? 0) + (act.reach ? act.reach.seconds ?? REACH_LASTS : 2 * REACH_SECONDS);
  else seconds = act.turn !== undefined || act.towards !== undefined ? TURN_SECONDS : 0;
  // a line lasts as long as it is said; a clip shorter than it is played again
  if (act.says) seconds = Math.max(seconds, act.says.frames.length / fps);
  return seconds;
}

/** A stage shot's frames: its seconds, else until the last player has done all it does. */
export function stageShotFrames(
  shot: { seconds?: number; fps?: number; set?: string; players: { does?: Act[] }[] },
  clipSeconds: (file: string) => number | null = glbClipSeconds,
): number {
  const fps = shot.fps ?? (shot.set ? SET_FPS_GUESS : RIG_SHOT_DEFAULTS.fps);
  if (shot.seconds !== undefined) return frames(shot.seconds, fps);
  let longest = 0;
  for (const player of shot.players) {
    const total = (player.does ?? []).reduce((n, act) => n + actSeconds(act, fps, clipSeconds), 0);
    longest = Math.max(longest, total);
  }
  return frames(longest > 0 ? longest : REST_SECONDS, fps);
}

// ---------------------------------------------------------------------------
// A face in a shot: what the shot tools share
// ---------------------------------------------------------------------------
// A character with a face (pva_make_face, released with its rig or kept in
// the episode) wears it in every shot: at rest, blinking, showing a feeling,
// looking somewhere; and, for a take it says, the take's face sampled at the
// shot's frame rate. After the shot the takes are laid on one sound track as
// long as the shot, at the moments they were said, and how each mouth
// followed its voice is measured on the render.
// ---------------------------------------------------------------------------

import { fileInput, regularFile } from "@av/media-input";
import { ffmpegOf } from "@av/media-input/programs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DIRECTIONS, measureSync, parseFeels, restFrame, sampleFace, type FaceFrame, type SyncReport } from "@av/face";
import { faceFiles, type FaceFiles } from "@av/blender/face-make";
import { guardEpisodePath } from "./trust-guards.js";
import { buildFaceTimeline, type BuiltFaceTimeline } from "./face-tools.js";
import type { RigSource } from "./rig-source.js";
import { askHeldTextSync, needHeldHash } from "@studio/contracts/src/held-files.mjs";

export interface FaceRef { channel: string; series: string; episode: string }

/** A character's face: the one released with its role's rig, or one kept in the episode for its rig. */
/** `holdsTo`: how far from the camera its head may turn, as its sheet measured. */
export async function faceOf(libraryRoot: string, ref: FaceRef, dir: string, rig: RigSource, face?: string): Promise<{ files: FaceFiles; shown: string; holdsTo?: number } | null> {
  if (face !== undefined) {
    const guard = await guardEpisodePath(libraryRoot, ref.channel, ref.series, ref.episode, face);
    if (!guard.allowed) throw new Error(guard.reason ?? `Face path rejected: ${face}`);
    const full = guard.resolved!;
    if (!existsSync(join(full, "face.json"))) throw new Error(`${face} holds no face: make one with pva_make_face`);
    // A face is placed on the head it was made on: another rig's lands where that head was.
    const sheet = readJson(join(full, "sheet.json"), `${face}/sheet.json`);
    const rigSha = await needHeldHash("media", rig.rigFull, rig.rigShown);
    if (typeof sheet?.rigSha256 === "string" && sheet.rigSha256 !== rigSha) throw new Error(`${face} was made on another rig: make the face on this one (pva_make_face)`);
    return { files: faceFiles(full), shown: face, ...(typeof sheet?.holdsTo === "number" ? { holdsTo: sheet.holdsTo } : {}) };
  }
  if (rig.face) {
    const sheet = readJson(join(rig.face, "..", "sheets", "face.json"), `${rig.rigShown.replace(/[^/]+$/, "")}sheets/face.json`);
    return { files: faceFiles(rig.face), shown: `${rig.rigShown.replace(/[^/]+$/, "")}face`, ...(typeof sheet?.holdsTo === "number" ? { holdsTo: sheet.holdsTo } : {}) };
  }
  return null;
}

/** What a record says; null where there is none, or it is no JSON. */
function readJson(path: string, shown: string): Record<string, unknown> | null {
  const text = askHeldTextSync("record", path, shown);
  try { return text === null ? null : JSON.parse(text); } catch { return null; }
}

/** The refusal for a face asked of a character that has none. */
export function noFace(who: string): Error {
  return new Error(`${who} has no face to say it with: make one (pva_make_face), then release it with the rig (pva_release_model, face) or give its folder as \`face\``);
}

/** A direction the eyes look in, by its name: one the faces know, or a refusal that names them. */
export function directionOf(looks: string): readonly [number, number] {
  const direction = Object.hasOwn(DIRECTIONS, looks) ? DIRECTIONS[looks] : undefined;
  if (!direction) throw new Error(`looks is one of: ${Object.keys(DIRECTIONS).join(", ")}: ${JSON.stringify(looks)} is none of them`);
  return direction;
}

/** A face at rest: a feeling ("happy" or "happy:0.8") and a look in a direction. */
export function restOf(feels?: string, looks?: string): FaceFrame {
  // "happy", "happy:0.8" or "happy@0:0.8": one feeling, at rest.
  const said = feels ? /^([a-z]+)(?:@[\d.]+)?(?::([\d.]+))?$/.exec(feels.trim()) : null;
  if (feels && !said) throw new Error(`a face at rest shows one feeling, as "happy" or "happy:0.8": ${JSON.stringify(feels)}`);
  const feeling = said ? parseFeels(`${said[1]}@0${said[2] ? `:${said[2]}` : ""}`, 1)[0] : undefined;
  const rest = restFrame(feeling ? { name: feeling.name, intensity: feeling.intensity } : undefined);
  const direction = looks !== undefined ? directionOf(looks) : undefined;
  if (direction) rest.gaze = { x: direction[0], y: direction[1] };
  return rest;
}

/** A warning when a line was said with the face turned from the camera further than its sheet says it holds. */
export function turnedWords(who: string, take: string, turned: number[] | undefined, fps: number, from: number, seconds: number, holdsTo?: number): string[] {
  if (holdsTo === undefined || !turned?.length) return [];
  const during = turned.slice(Math.max(0, Math.round(from * fps)), Math.round((from + seconds) * fps));
  const most = during.length ? Math.max(...during) : 0;
  return most > holdsTo
    ? [`   ⚠️ ${who} said "${take}" turned up to ${most}° from the camera: its face holds to ${holdsTo}°, past it the mouth is seen at less than half its size. Turn it towards the camera, or move the camera`]
    : [];
}

/** The feeling a line ends in, as a face at rest shows it: "sad:0.5". */
export function feelingAfter(feels: string, seconds: number): string {
  const last = parseFeels(feels, seconds).at(-1)!;
  return `${last.name}:${last.intensity}`;
}

/** A take said in a shot: its face, its frames at the shot's rate, and what is needed to hear and measure it. */
export interface Line {
  take: string;
  built: BuiltFaceTimeline;
  /** The timeline it was drawn from, episode-relative, and the hash of its bytes. */
  timeline: string;
  timelineSha256: string;
  frames: FaceFrame[];
  seconds: number;
}

/** `name`: the timeline's file, artifacts/face/<name>.face.json — a shot's own, so it does not replace one made for another use. */
export function lineOf(dir: string, take: string, options: { role?: string; feels?: string; looks?: string; fps: number; name: string }): Line {
  const built = buildFaceTimeline(dir, take, {
    ...(options.role ? { role: options.role } : {}), ...(options.feels ? { feels: options.feels } : {}), ...(options.looks ? { looks: options.looks } : {}),
    fps: options.fps, name: options.name,
  });
  return {
    take, built, frames: sampleFace(built.track, options.fps), seconds: built.track.duration,
    timeline: `artifacts/face/${options.name}.face.json`, timelineSha256: createHash("sha256").update(built.text).digest("hex"),
  };
}

/** How a mouth followed one line, from the measuring render's areas; `from`: when the line starts in the shot. */
export function syncOf(line: Line, areas: number[], fps: number, from: number): SyncReport {
  const { rate, values } = line.built.energy;
  return measureSync({
    areas, fps, from, to: from + line.built.audioSeconds,
    energyAt: (t) => values[Math.round((t - from) * rate)] ?? 0,
    bilabials: line.built.track.checks.bilabials.map((b) => ({ t: b.t + from, end: b.end + from })),
  });
}

/** One line of words for one measured line. */
export function syncWords(take: string, sync: SyncReport): string {
  if (!sync.seen) return `   the line "${take}": the face was not seen saying it — turned away, hidden or out of the picture`;
  const lead = sync.bestLead!.frames;
  const b = sync.bilabialsShut!;
  return `   the line "${take}": the mouth followed the voice (${sync.pearson}, best ${lead === 0 ? "with it" : lead > 0 ? `${lead} frame${lead > 1 ? "s" : ""} ahead` : `${-lead} frame${lead < -1 ? "s" : ""} behind`}); m b p shut ${b.shut}/${b.of} (two frames: ${b.twoFrames})` +
    (sync.silencesShut !== null ? `; silences shut ${Math.round(sync.silencesShut * 100)}%` : "");
}

/** Under this share of full scale, lines said over each other are held, so their sum is not cut flat. */
export const SPEECH_CEILING = 0.98;

/**
 * The takes laid on one track as long as the shot, each at its moment: a WAV. Each keeps its own
 * level; where two are said over each other and their sum would pass full scale, a limiter holds it
 * under SPEECH_CEILING. Lines that do not meet, and peak under it, come out as they went in.
 */
export async function speechTrack(lines: { audio: string; at: number }[], seconds: number, out: string, signal?: AbortSignal): Promise<void> {
  const inputs = lines.flatMap((line) => fileInput(regularFile(line.audio)));
  const delayed = lines.map((line, i) => `[${i}:a]adelay=${Math.round(line.at * 1000)}:all=1[a${i}]`);
  const mix = lines.length > 1
    ? `${lines.map((_, i) => `[a${i}]`).join("")}amix=inputs=${lines.length}:normalize=0,alimiter=limit=${SPEECH_CEILING}:level=0:latency=1,apad[out]`
    : "[a0]apad[out]";
  const args = ["-y", "-loglevel", "error", ...inputs, "-filter_complex", [...delayed, mix].join(";"), "-map", "[out]", "-t", seconds.toFixed(3), "-c:a", "pcm_s16le", out];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegOf(), args, { stdio: ["ignore", "ignore", "pipe"], ...(signal ? { signal } : {}) });
    let said = "";
    child.stderr.on("data", (chunk) => { said += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg could not lay the shot's speech (${code}): ${said.slice(-400)}`))));
  });
}

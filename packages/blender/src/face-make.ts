// ---------------------------------------------------------------------------
// A face for a rigged head, and its sheet
// ---------------------------------------------------------------------------
// Finds the face painted on a rigged binary glTF's head (or places one by a
// toy's proportions, or where it is told), and writes it as a layer a shot can
// draw a speaking face on: face/face.json and its images. Then puts every
// mouth, feeling and look on that head, renders them on one sheet, and
// measures what a person would look for: where the face was found, whether
// the skin's mask spills, how far the head can turn before the layer smears,
// which mouths and feelings show, how much of the painted relief is left. The
// work is done by python/face-make.py inside Blender; a .glb is data.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DIRECTIONS, EXPRESSIONS, MOUTHS, VISEMES, restFrame, type ExpressionName, type FaceFrame, type Viseme } from "@av/face";
import { blenderExecutable, probe } from "./index.js";
import { runProcess } from "./process.js";
import { RIG_FACINGS, type RigFacing } from "./rig-sheet.js";

export interface MakeFaceRequest {
  /** The rigged figure, a binary glTF. */
  path: string;
  /** A new directory: face/ (the layer), sheet.png, sheet.json, tiles/. */
  outputDir: string;
  /** Which way the body faces in its file. Default +z, as a released form stands. */
  faces?: RigFacing;
  /** Where the eyes and the mouth are, as shares of the front picture (landmark.png) from its top left. */
  landmarks?: { eyes?: [[number, number], [number, number]]; mouth?: [number, number] };
  /** The layer's size in pixels. Default 1024. */
  layer?: number;
  /** A sheet's tile in pixels. Default 256. */
  tile?: number;
}

export interface FaceSheetCell {
  row: "mouths" | "feelings" | "looks" | "views";
  name: string;
  /** Degrees the camera stands round the head from the front, towards its left. */
  yaw: number;
  frame: FaceFrame;
}

export interface MakeFaceReport {
  /** Where the face came from: what was painted, a toy's proportions, or the landmarks given. */
  found: "painted" | "proportions" | "given";
  rigSha256: string;
  faces: RigFacing;
  layer: number;
  face: string;
  sheet: string;
  cells: number;
  /** The mouths and feelings the sheet showed different from the face at rest. */
  mouths: Viseme[];
  expressions: ExpressionName[];
  /** How much each cell differs from the face at rest, in the face's part of its tile. */
  coverage: Record<string, number>;
  /** How far the layer stretches as the head turns from the camera: the median and the 90th percentile. */
  /** At each turn of the head from the camera: the layer's stretch where it is seen, and how large the mouth is seen against the front. */
  anisotropy: { yaw: number; median: number; p90: number; mouthSeen: number | null }[];
  /** The widest turn from the camera at which the mouth is still seen at least half as large as from the front, and the layer's stretch stays under 1.5. */
  holdsTo: number;
  /** Shading left under a shut eye against the skin beside it: above 2, the painted bump shows. */
  reliefResidual: number | null;
  measured: {
    eyeDistanceOverHeadWidth: number;
    eyeHeightDifferenceOverHeadHeight: number;
    /** Share of the drawable mask that is neither skin nor a painted feature: hair or clothes taken for face. */
    spill: number;
    brows: { found: number; mirrored: number };
  };
  notes: string[];
}

export interface MakeFaceResult {
  outputDir: string;
  faceDir: string;
  sheetPath: string;
  reportPath: string;
  report: MakeFaceReport;
}

export const FACE_LIMITS = { layer: [512, 2048] as const, tile: [128, 512] as const };

/** Refuse a request before Blender is started. */
export function checkMakeFaceRequest(request: MakeFaceRequest): void {
  if (!/\.glb$/i.test(request.path)) throw new Error("the rig must be a binary glTF (.glb)");
  if (request.faces !== undefined && !RIG_FACINGS.includes(request.faces)) throw new Error(`faces is one of ${RIG_FACINGS.join(", ")}`);
  const layer = request.layer ?? 1024, tile = request.tile ?? 256;
  if (!Number.isInteger(layer) || layer < FACE_LIMITS.layer[0] || layer > FACE_LIMITS.layer[1]) throw new Error(`layer is a number of pixels from ${FACE_LIMITS.layer[0]} to ${FACE_LIMITS.layer[1]}`);
  if (!Number.isInteger(tile) || tile < FACE_LIMITS.tile[0] || tile > FACE_LIMITS.tile[1] || tile % 2) throw new Error(`tile is an even number of pixels from ${FACE_LIMITS.tile[0]} to ${FACE_LIMITS.tile[1]}`);
  const points = [...(request.landmarks?.eyes ?? []), ...(request.landmarks?.mouth ? [request.landmarks.mouth] : [])];
  if (request.landmarks?.eyes && request.landmarks.eyes.length !== 2) throw new Error("landmarks.eyes are two points");
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2 || p.some((x) => typeof x !== "number" || !(x >= 0 && x <= 1))) {
      throw new Error("landmarks are shares of the front picture, from 0 to 1, from its top left: [x, y]");
    }
  }
}

/** The faces on the sheet: every mouth from the front and from three quarters, every feeling, a blink, nine looks, four views. */
export function faceSheetCells(): FaceSheetCell[] {
  const mouth = (v: Viseme): FaceFrame => {
    const { moves: _moves, ...shape } = MOUTHS[v];
    return { ...restFrame(), v, mouth: shape };
  };
  const cells: FaceSheetCell[] = [];
  for (const yaw of [0, 40]) for (const v of VISEMES) cells.push({ row: "mouths", name: v, yaw, frame: mouth(v) });
  for (const name of EXPRESSIONS) cells.push({ row: "feelings", name, yaw: 0, frame: restFrame({ name, intensity: 1 }) });
  const rest = restFrame();
  cells.push({ row: "feelings", name: "blink half", yaw: 0, frame: { ...rest, lids: { upper: 0.5, lower: 0 } } });
  cells.push({ row: "feelings", name: "blink shut", yaw: 0, frame: { ...rest, lids: { upper: 1, lower: 0 } } });
  for (const [name, [x, y]] of Object.entries(DIRECTIONS)) cells.push({ row: "looks", name, yaw: 0, frame: { ...rest, gaze: { x, y } } });
  for (const yaw of [0, 40, 60, 90]) cells.push({ row: "views", name: `${yaw}°`, yaw, frame: rest });
  return cells;
}

async function nonempty(file: string): Promise<void> {
  const found = await stat(file).catch(() => null);
  if (!found?.isFile() || found.size === 0) throw new Error(`Missing or empty output: ${file}`);
}

/** Find the face on a rig, write its layer, and render and measure its sheet. */
export async function makeFace(
  request: MakeFaceRequest,
  options: { blenderPath?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<MakeFaceResult> {
  checkMakeFaceRequest(request);
  options.signal?.throwIfAborted();
  const path = resolve(request.path);
  await nonempty(path);
  const executable = options.blenderPath ?? blenderExecutable();
  const health = probe(executable);
  if (!health.available) throw new Error(health.detail);

  const outputDir = resolve(request.outputDir);
  await mkdir(dirname(outputDir), { recursive: true });
  await mkdir(outputDir); // exclusive: an attempt is never written over
  const configPath = join(outputDir, "request.json");
  const rigSha256 = createHash("sha256").update(await readFile(path)).digest("hex");
  const cells = faceSheetCells();
  await writeFile(configPath, JSON.stringify({
    path, outputDir, rigSha256, faces: request.faces ?? "+z", landmarks: request.landmarks ?? null,
    layer: request.layer ?? 1024, tile: request.tile ?? 256, cells,
  }, null, 2));
  const worker = fileURLToPath(new URL("../python/face-make.py", import.meta.url));
  const logPath = join(outputDir, "blender.log");
  try {
    await runProcess(executable, [
      "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", worker, "--", configPath,
    ], { cwd: outputDir, logPath, timeoutMs: options.timeoutMs ?? 600_000, signal: options.signal });
  } catch (error) {
    // The script says what was wrong in its last RuntimeError; the log has the rest.
    const log = await readFile(logPath, "utf8").catch(() => "");
    const said = [...log.matchAll(/^RuntimeError: (.+)$/gm)].at(-1)?.[1];
    if (said) throw new Error(said, { cause: error });
    throw error;
  }
  const reportPath = join(outputDir, "sheet.json");
  const report = JSON.parse(await readFile(reportPath, "utf8")) as MakeFaceReport;
  const faceDir = join(outputDir, report.face);
  const sheetPath = join(outputDir, report.sheet);
  await nonempty(sheetPath);
  await nonempty(join(faceDir, "face.json"));
  return { outputDir, faceDir, sheetPath, reportPath, report };
}

// ---------------------------------------------------------------------------
// A face in a shot
// ---------------------------------------------------------------------------

/** A face's three files, each named, so that a shot run on another machine takes each with it. */
export interface FaceFiles { face: string; base: string; masks: string }

/** The files makeFace wrote in a face's directory. */
export function faceFiles(dir: string): FaceFiles {
  return { face: join(dir, "face.json"), base: join(dir, "base.png"), masks: join(dir, "masks.png") };
}

/** A face to draw on a body in a shot: at rest, and saying what its frames say from `at` seconds. */
export interface ShotFace {
  files: FaceFiles;
  /** The face at rest, with the feeling it shows: every frame `frames` does not cover. It blinks by itself. */
  rest: FaceFrame;
  /** One face per video frame of the shot, from `at`: what it says. */
  frames?: FaceFrame[];
  /** Seconds into the shot (or into the act, on a stage) the frames start. Default 0. */
  at?: number;
  /** The seed of the blinks at rest. */
  seed?: number;
}

export interface ShotFaceReport {
  /** The pixels of the inside of the mouth in each frame of the shot, from the measuring pass. */
  areas: number[];
  /** How far the face is turned from the camera in each frame, in degrees about the vertical: 0 facing it, 90 in profile. */
  turned: number[];
  /** Whether the mouth was seen opening where its frames open it; null when they never do. */
  seen: boolean | null;
  flattened: Record<string, unknown>;
  notes: string[];
}

export const SHOT_FACE_LIMITS = { frames: 1800 };

/** Refuse a face before Blender is started. */
export function checkShotFace(face: ShotFace): void {
  if (!face?.files?.face || !face.files.base || !face.files.masks) throw new Error("a face names its three files: face, base, masks (faceFiles of its directory)");
  if (!face.rest) throw new Error("a face has its frame at rest");
  if ((face.frames?.length ?? 0) > SHOT_FACE_LIMITS.frames) throw new Error(`a face has at most ${SHOT_FACE_LIMITS.frames} frames`);
  if (face.at !== undefined && !(face.at >= 0)) throw new Error("a face's `at` is seconds from 0");
}

/** The face with its files resolved, each checked to be there. */
export async function resolveShotFace(face: ShotFace): Promise<ShotFace> {
  const files = { face: resolve(face.files.face), base: resolve(face.files.base), masks: resolve(face.files.masks) };
  for (const [name, file] of Object.entries(files)) {
    const found = await stat(file).catch(() => null);
    if (!found?.isFile() || found.size === 0) throw new Error(`the face's ${name} is missing: ${file}`);
  }
  return { ...face, files };
}

/** Whether a mouth was seen opening, from its areas, where the face's frames open it. */
export function faceSeen(face: ShotFace, areas: number[], fps: number, start = 0): boolean | null {
  const from = Math.round(((face.at ?? 0) + start) * fps);
  const open = (face.frames ?? []).map((f, k) => (f.mouth.open > 0.1 ? from + k : -1)).filter((i) => i >= 0 && i < areas.length);
  if (!open.length) return null;
  return open.some((i) => areas[i]! > 0);
}

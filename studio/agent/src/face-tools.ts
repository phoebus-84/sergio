// ---------------------------------------------------------------------------
// A face that speaks
// ---------------------------------------------------------------------------
// `pva_face_timeline` turns a take its words were aligned for into how a face
// says it: the mouths, how open, the feelings, where it looks, when it blinks
// (a FaceTimeline, ADR-0059), in artifacts/face/<take>.face.json. It is read
// by every form that draws a face: a 3D head (pva_rig_shot, pva_stage_shot),
// a vector puppet. Local and free: the words come from pva_align_take, the
// sounds from rules (Italian) or a dictionary (English), the openness from
// the voice's loudness already measured with the words.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { faceSheetCells, makeFace, type MakeFaceReport } from "@av/blender/face-make";
import { RIG_FACINGS, type RigFacing } from "@av/blender/rig-sheet";
import { blenderApprovalAnswer, blenderKey, MACHINE_PARAM, placeBlender, placeLines, runBlenderAt } from "./blender-place.js";
import { APPROVED_USD_PARAM } from "./rented.js";
import { playedBy, resolveRig } from "./rig-source.js";
import { faceTrack, parseFeels, parseLooks, type FaceTrack } from "@av/face";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { validateWordTiming } from "@studio/contracts/src/word-timing.mjs";
import { validateFaceTimeline } from "@studio/contracts/src/face-timeline.mjs";
import { writePlaceSync } from "./trust-guards.js";
import { jsonText, putInUnit, withStaging } from "./unit-writes.js";
import { askHeldSync, askHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export const FACE_TIMELINE_TOOL = "pva_face_timeline";
export const MAKE_FACE_TOOL = "pva_make_face";
/** What a face is kept as in an episode, and what a release copies. */
export const FACE_FILES = ["face.json", "base.png", "masks.png", "landmark.png"] as const;
const TAKES_PATH = "artifacts/narration/takes.json";
const TAKE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface FaceTimelineOptions {
  /** The library the episode is in: the episode is checked to be inside it before the face is written. Default: the episode alone. */
  libraryRoot?: string;
  role?: string;
  /** Feelings, timed from the start of the voice: "happy@0:0.8,asking@1.6" or "sad→happy". */
  feels?: string;
  /** Where it looks, timed from the start of the voice: "camera@0,up-left@1.2", or a player's name. */
  looks?: string;
  seed?: number;
  /** The frame rate it will be seen at. Default 24. */
  fps?: number;
  /** Seconds of face before the voice starts, and after it ends. Default 0. */
  offset?: number;
  tail?: number;
  /** The file it is written to: artifacts/face/<name>.face.json. Default the take's id. */
  name?: string;
}

export interface BuiltFaceTimeline {
  /** Where it goes, inside the episode, and what the file holds: whoever asked puts it there. */
  path: string;
  text: string;
  /** The timeline as written: a FaceTimeline. */
  timeline: Record<string, unknown> & { duration: number; made: { rules: string } };
  track: FaceTrack;
  /** The take's audio file, and how long it is. */
  audio: string;
  audioSeconds: number;
  /** The voice's loudness as the aligner measured it, from the audio's start. */
  energy: { rate: number; values: number[] };
}

const sha = (bytes: Uint8Array | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** A take's face, from its timing: checked against the take's audio, validated. Nothing is written. */
export function buildFaceTimeline(episodeDir: string, takeId: string, options: FaceTimelineOptions = {}): BuiltFaceTimeline {
  if (!TAKE_ID.test(takeId)) throw new Error(`a take's id is letters, digits, dots, dashes and underscores: ${JSON.stringify(takeId)}`);
  const takesPath = join(episodeDir, TAKES_PATH);
  const kept = askHeldTextSync("record", takesPath, TAKES_PATH);
  if (kept === null) throw new Error(`${TAKES_PATH} does not exist: register the take first (pva_register_take)`);
  const takes = JSON.parse(kept);
  const take = (takes.takes ?? []).find((t: { id?: string }) => t?.id === takeId);
  if (!take) throw new Error(`${TAKES_PATH} has no take "${takeId}"`);
  // Files the takes document names: inside the episode, links followed (ADR-0104).
  for (const path of [take.timing?.path, take.audio?.path]) if (typeof path === "string") writePlaceSync(episodeDir, episodeDir, join(episodeDir, path));
  const timingText = take.timing?.path ? askHeldSync("record", join(episodeDir, take.timing.path), take.timing.path) : null;
  if (timingText === null) throw new Error(`take "${takeId}" has no timing: align it first (pva_align_take)`);
  if (take.timing.hash && sha(timingText) !== take.timing.hash) throw new Error(`the timing of take "${takeId}" is not the one ${TAKES_PATH} records: align it again (pva_align_take)`);
  const timing = JSON.parse(timingText.toString("utf8"));
  const problems = validateWordTiming(timing, { audioHash: take.audio.hash });
  if (problems.some((p) => p.code === "audio-mismatch")) throw new Error(`the timing of take "${takeId}" was made for another recording: align it again (pva_align_take)`);
  if (problems.length) throw new Error(`the timing of take "${takeId}" is not valid: ${problems.slice(0, 3).map((p) => `${p.path} ${p.message}`).join("; ")}`);
  if (!timing.energy?.values?.length) throw new Error(`the timing of take "${takeId}" has no measure of the voice's loudness: align it again (pva_align_take)`);

  const seconds = take.audio.durationSeconds as number;
  const offset = options.offset ?? 0, fps = options.fps ?? 24;
  const track = faceTrack({
    words: (timing.words as { text: string; spoken?: string; start: number; end: number }[]).map((w) => ({ text: w.spoken ?? w.text, start: w.start, end: w.end })),
    energy: timing.energy, audioSeconds: seconds, language: timing.language ?? take.language ?? "und",
    offset, tail: options.tail ?? 0, fps, seed: options.seed ?? 41,
    ...(options.feels ? { feels: parseFeels(options.feels, seconds) } : {}),
    ...(options.looks ? { looks: parseLooks(options.looks) } : {}),
  });
  const { checks, lead, rules, ...face } = track;
  const timeline = {
    apiVersion: "studio.video/v1alpha1", kind: "FaceTimeline",
    role: options.role ?? take.role ?? takeId,
    ...face,
    sources: [{ take: takeId, timing: take.timing.path, audioSha256: take.audio.hash, offset }],
    made: { by: FACE_TIMELINE_TOOL, rules, lead, fps },
    checks,
  };
  const invalid = validateFaceTimeline(timeline, { audioHash: take.audio.hash });
  if (invalid.length) throw new Error(`the face made for take "${takeId}" is not valid: ${invalid.slice(0, 3).map((p) => `${p.path} ${p.message}`).join("; ")}`);
  const name = options.name ?? takeId;
  if (!TAKE_ID.test(name)) throw new Error(`a face timeline's name is letters, digits, dots, dashes and underscores: ${JSON.stringify(name)}`);
  // Its name could be a link, dangling or not, out of the episode: the place is checked first.
  const path = writePlaceSync(options.libraryRoot ?? episodeDir, episodeDir, join(episodeDir, "artifacts", "face", `${name}.face.json`));
  return { path, text: jsonText(timeline), timeline: timeline as BuiltFaceTimeline["timeline"], track, audio: join(episodeDir, take.audio.path), audioSeconds: seconds, energy: timing.energy };
}

/** What a face's maker noticed, in a few lines. */
export function describeFace(path: string, track: FaceTrack, relative: string): string {
  const used = [...new Set(track.visemes.map((e) => e.v))].sort().join(" ");
  const lines = [
    `✅ face for ${relative}: ${track.duration} s, ${track.visemes.length} mouths (${used}), ${track.blinks.length} blinks, rules ${track.rules}`,
    `m b p: ${track.checks.bilabials.length} (each shut by its sound), u w: ${track.checks.rounds.length}`,
  ];
  if (track.checks.shortWords.length) lines.push(`words the aligner gave too little time, widened: ${track.checks.shortWords.map((w) => `${w.word} ${w.was[0]}–${w.was[1]} → ${w.now[0]}–${w.now[1]}`).join("; ")}`);
  if (track.checks.unknownWords.length) lines.push(`words not in the dictionary, said by rule: ${track.checks.unknownWords.join(", ")}`);
  for (const note of track.checks.notes) lines.push(note);
  lines.push(path);
  return lines.join("\n");
}

/** What a person looks for on a face's sheet, in a few lines. */
export function describeFaceSheet(report: MakeFaceReport, shown: string): string {
  const m = report.measured;
  const lines = [
    report.found === "painted" ? "✅ the face was found where it was painted"
      : report.found === "given" ? "✅ the face was placed where it was told (landmarks)"
      : "⚠️ nothing painted was found: the face is placed by a toy's proportions — look at the sheet, and give `landmarks` if it is wrong",
    `eyes ${Math.round(m.eyeDistanceOverHeadWidth * 100)}% of the head's width apart, ${m.eyeHeightDifferenceOverHeadHeight > 0.03 ? "at different heights: look at the landmarks" : "level"}`,
    m.brows.found === 0 ? "no brows found: they are drawn above the eyes" : m.brows.mirrored ? "one brow found, the other mirrored from it" : "both brows found where they were painted",
    ...(m.spill > 0.01 ? [`the skin's mask reaches ${Math.round(m.spill * 100)}% beyond the skin (hair, clothes): look at the front picture`] : []),
    `mouths shown: ${report.mouths.join(" ")}; feelings shown: ${report.expressions.join(", ")}`,
    `the face holds to ${report.holdsTo}° of a head's turn from the camera: past it the mouth is seen at less than half its size`,
    ...(report.reliefResidual !== null ? [`the painted eyes stand out of the head by ${report.reliefResidual} of their radius${report.reliefResidual > 0.15 ? ": their outline may show when they shut" : ""}`] : []),
    ...report.notes,
    `Look at ${shown}/sheet.png before the face is released (pva_release_model, face).`,
  ];
  return lines.join("\n");
}

/** A free name for a face in an episode: the rig's, then -2, -3… */
function freeName(root: string, name: string): string {
  if (!existsSync(join(root, name))) return name;
  for (let n = 2; ; n++) if (!existsSync(join(root, `${name}-${n}`))) return `${name}-${n}`;
}

export function registerFaceTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  pi.registerTool({
    name: FACE_TIMELINE_TOOL,
    label: "Make a Take's Face",
    description:
      "Make how a face says a take: its mouths (the studio-9 visemes), how open, its feelings, where it looks, when it blinks — a FaceTimeline in artifacts/face/<take>.face.json, which a 3D head (pva_rig_shot, pva_stage_shot) or a vector puppet draws. Local, free. " +
      "The take must be registered and aligned (pva_register_take, pva_align_take): its words give the mouths (Italian by rule, English from a dictionary; any other language follows the voice's loudness), its measured loudness how open. " +
      "`feels`: feelings from the start of the voice, \"happy@0:0.8,asking@1.6\" (name, seconds, intensity) or \"sad→happy\"; the faces know neutral, happy, sad, angry, surprised, asking. " +
      "`looks`: \"camera@0,up-left@1.2\", or a player's name to look at on a stage. `offset`/`tail`: face before and after the voice. `fps`: the frame rate it is seen at (m b p are held two of its frames where there is room). " +
      "A take recorded again needs its face made again: a face is bound to its audio by hash.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug; or a film's slug" }),
      series: Type.String({ description: "Series slug; in a film, the scene, or _ for the film itself" }),
      episode: Type.String({ description: "Episode slug; in a film, the shot, or _ for the scene itself" }),
      take: Type.String({ description: "The take's id in artifacts/narration/takes.json" }),
      role: Type.Optional(Type.String({ description: "Who says it; default the take's own role" })),
      feels: Type.Optional(Type.String({ description: "Feelings: \"happy@0:0.8,asking@1.6\" (seconds from the start of the voice) or \"sad→happy\"" })),
      looks: Type.Optional(Type.String({ description: "Where it looks: \"camera@0,up-left@1.2\", or someone's name" })),
      seed: Type.Optional(Type.Integer({ minimum: 0, description: "The same seed blinks and glances at the same moments" })),
      fps: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "The frame rate it is seen at. Default 24" })),
      offset: Type.Optional(Type.Number({ minimum: 0, description: "Seconds of face before the voice. Default 0" })),
      tail: Type.Optional(Type.Number({ minimum: 0, description: "Seconds of face after the voice. Default 0" })),
    }),
    async execute(_id, params) {
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);
      const built = buildFaceTimeline(dir, params.take, {
        libraryRoot: LIBRARY_ROOT,
        ...(params.role !== undefined ? { role: params.role } : {}), ...(params.feels !== undefined ? { feels: params.feels } : {}),
        ...(params.looks !== undefined ? { looks: params.looks } : {}), ...(params.seed !== undefined ? { seed: params.seed } : {}),
        ...(params.fps !== undefined ? { fps: params.fps } : {}), ...(params.offset !== undefined ? { offset: params.offset } : {}),
        ...(params.tail !== undefined ? { tail: params.tail } : {}),
      });
      await putInUnit(LIBRARY_ROOT, dir, [{ path: built.path, content: built.text }]);
      return {
        content: [{ type: "text" as const, text: describeFace(`artifacts/face/${params.take}.face.json`, built.track, `take ${params.take}`) }],
        details: { path: built.path, timeline: built.timeline },
      };
    },
  });

  pi.registerTool({
    name: MAKE_FACE_TOOL,
    label: "Make a Character's Face",
    description:
      "Give a rigged 3D character a face that speaks: find the eyes, brows and mouth painted on its head (or place them by a toy's proportions, or where `landmarks` says), and write them as a layer its shots draw on — eyes as beads, brows, a mouth that makes every sound. Blender here (free), or where `machine` says. " +
      "Keeps artifacts/face/<rig or role>/ (face.json, its images, sheet.png, sheet.json) and renders the sheet: every mouth from the front and three quarters, every feeling, nine looks, four views, and the front picture with what was found marked. " +
      "Read the sheet before the face is released with the rig (pva_release_model, face): the numbers say where to look — whether the face was found or placed, the brows, the skin's mask, how far the head can turn, how far the painted eyes stand out. " +
      "A face placed wrong is made again with `landmarks`: the eyes (and the mouth) as shares of the front picture from its top left, read off the sheet's last tile. " +
      "The character is a rig of the episode (`rigPath`) or a role of the series' cast (`role`). For a new character that will speak, its picture can be drawn without a face and its face made here.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug; or a film's slug" }),
      series: Type.String({ description: "Series slug; in a film, the scene, or _ for the film itself" }),
      episode: Type.String({ description: "Episode slug; in a film, the shot, or _ for the scene itself" }),
      rigPath: Type.Optional(Type.String({ description: "The rig, episode-relative: assets/models/<rigId>.glb. Or give `role`" })),
      role: Type.Optional(Type.String({ description: "A role of the series' cast, or in a film of the scene's and then the film's, in place of rigPath: its released rig" })),
      faces: Type.Optional(StringEnum(RIG_FACINGS as unknown as [RigFacing, ...RigFacing[]], { default: "+z", description: "Which way the body faces in its file" })),
      landmarks: Type.Optional(Type.Object({
        eyes: Type.Optional(Type.Array(Type.Array(Type.Number({ minimum: 0, maximum: 1 }), { minItems: 2, maxItems: 2 }), { minItems: 2, maxItems: 2 })),
        mouth: Type.Optional(Type.Array(Type.Number({ minimum: 0, maximum: 1 }), { minItems: 2, maxItems: 2 })),
      }, { description: "Where the eyes and the mouth are, as [x, y] shares of the front picture from its top left" })),
      machine: MACHINE_PARAM,
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_id, params, signal, onUpdate) {
      const ref = { channel: params.channel, series: params.series, episode: params.episode };
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);
      const rig = await resolveRig(LIBRARY_ROOT, ref, { ...(params.role !== undefined ? { role: params.role } : {}), ...(params.rigPath !== undefined ? { rigPath: params.rigPath } : {}) });
      const where = await placeBlender(LIBRARY_ROOT, params.machine, signal, { channel: params.channel, series: params.series });
      // on a rented machine: the sheet's renders and the front picture, and nothing starts without the operator's cap
      const frames = faceSheetCells().length + 1;
      const waiting = blenderApprovalAnswer(where, LIBRARY_ROOT, [{ frames, engine: "eevee" }], params.approvedUsd);
      if (waiting) return waiting;
      const say = (text: string) => onUpdate?.({ content: [{ type: "text" as const, text }], details: {} });
      say(`Finding the face on ${rig.rigShown} in Blender${where.kind !== "local" ? ` on ${where.kind === "rented" ? "the rented " : ""}${where.machine.name}` : ""}…`);
      // In the unit's own staging, which the run has before a machine is started: what is drawn there is owed until it is put in place.
      return withStaging(dir, async (work) => {
        const request = {
          path: rig.rigFull, outputDir: join(work, "face"),
          ...(params.faces ? { faces: params.faces } : {}),
          ...(params.landmarks ? { landmarks: params.landmarks as { eyes?: [[number, number], [number, number]]; mouth?: [number, number] } } : {}),
        };
        const made = await runBlenderAt(where, "face-make", request, () => makeFace(request, signal ? { signal } : {}), {
          key: blenderKey(params.channel, params.series, params.episode), allowedRoots: [join(LIBRARY_ROOT, params.channel)], ...(signal ? { signal } : {}), onLog: say,
          libraryRoot: LIBRARY_ROOT, unit: ref, frames, approvedUsd: params.approvedUsd,
        });
        const root = join(dir, "artifacts", "face");
        const name = freeName(root, params.role ?? basename(rig.rigFull).replace(/\.glb$/i, ""));
        const kept = join(root, name);
        const sheet = { ...made.report, rig: rig.rigShown, ...(rig.cast ? { cast: rig.cast } : {}), face: ".", sheet: "sheet.png" };
        await putInUnit(LIBRARY_ROOT, dir, [
          ...FACE_FILES.map((file) => ({ path: join(kept, file), temporary: join(made.outputDir, made.report.face, file) })),
          { path: join(kept, "sheet.png"), temporary: join(made.outputDir, made.report.sheet) },
          { path: join(kept, "sheet.json"), content: jsonText(sheet) },
        ]);
        const shown = `artifacts/face/${name}`;
        return {
          content: [{ type: "text" as const, text: [describeFaceSheet(made.report, shown), ...(rig.cast?.castIn ? [playedBy(rig.cast)] : []), ...placeLines(where, made.machine)].join("\n") }],
          details: { faceDir: kept, sheetPath: join(kept, "sheet.png"), report: sheet },
        };
      });
    },
  });
}

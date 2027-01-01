// ---------------------------------------------------------------------------
// A unit's cut, resolved to files and rendered
// ---------------------------------------------------------------------------
// A cut names its sources as the film knows them: a file of the unit, a file
// of the film (footage/, music/), or a unit below it. Rendering resolves each
// to a file. A unit below resolves to its render — so a scene is rendered from
// its shots' renders and the film from its scenes', each level once, and a
// change re-renders what it touches and what is above it.
//
// A render is immutable: output/<render-id>.mp4 with the cut it rendered and a
// report beside it. output/current.json points at the unit's final render and
// output/preview.json at its latest preview; neither moves until the file is
// whole. A render is FRESH while the cut and every file it read are as they
// were: the report keeps a fingerprint of both.
//
// An episode's cut renders to output/cut/, with pointers of its own there: the
// episode's deliverable, output/current.json, is its pipeline's (ADR-0116).
// ---------------------------------------------------------------------------

import { lstat, rm } from "node:fs/promises";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import {
  checkCut, extractStill, fileIdentitySync, renderCut, renderCutFrame, CutError,
  type Cut, type CutClip as RenderClip, type EffectSpec, type CutProblem as RenderProblem, type RenderCutResult, type RenderProgress, type RenderQuality,
} from "@av/video-composer";
import { JOURNAL_ACTORS, appendJournalEvent, type JournalActor } from "@studio/contracts/src/journal.mjs";
import { CUT_TIMELINE_PATH, cutDuration, hasCutErrors, sourceKind, type CutProblem, type CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import type { FilmManifest } from "@studio/contracts/src/film.mjs";
import { CUT_JOURNAL_DIR, CUT_PIECES_DIR, CUT_SCRATCH_DIR, EARLIER_PIECES_DIR, SECTIONS_DIR, SECTION_RECORDS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { placeAsked, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { hashFile } from "@studio/contracts/src/source-pins.mjs";
import { channelPath } from "@studio/contracts/src/layout.mjs";
import { realPathOfSync, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { writeAtomically } from "./authoring.js";
import { changedSources, type LaidFile } from "./cut-sources.js";
import { hashHeld, MOST_MEDIA_BYTES } from "./held-hash.js";
import { episodeLoudness, projectFile, projectWord, pinnedHash, type ProjectFile } from "./episode-cut.js";
import { leadsOut } from "./footage.js";
import { acceptOutsideCut, readCut, revisionOf, serialize, sha256 } from "./cut-store.js";
import { describeDrift, type CutDrift } from "./cut-record.js";
import { whenCutIsFree } from "./cut-lock.js";
import { auditCutRender } from "./render-audit.js";
import { withRenderLease } from "./render-lease.js";
import {
  FilmError, childUnit, cutLevelOf, cutUnitDir, existingCutUnitDir, filmUnit, libraryRelative, readManifest, unitLabel, type CutLevel, type UnitRef,
} from "./units.js";
import { makeEngineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { cacheOutput, newStepId, OutputRefused, placeOutputs, whereUnitIs, withStaging, type ChangeBy, type Output } from "@studio/contracts/src/unit-outputs.mjs";
import { readHeldSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export type { RenderQuality };

/** Where the frames an editor shows are, in a unit: a cache of its own. The library's mount serves them, by their names alone. */
export const PREVIEWS: readonly string[] = [".cache", "previews"];

/** Where a render of a unit is laid out, beside its cut's history. Never content: the name is reserved. */
export const WORK_DIR = ".cut";

const POINTER: Record<RenderQuality, string> = { final: "current.json", preview: "preview.json" };

/** The folder of output/ that a unit's cut renders to: output/ itself, but for an episode, whose own deliverable is there. */
const rendersIn = (level: CutLevel): string => (level === "episode" ? "cut/" : "");

export interface RenderPointer {
  renderId: string;
  /** The video, relative to output/. */
  path: string;
  quality: RenderQuality;
  fingerprint: string;
  frames: number;
  durationSeconds: number;
  /** Frames a second, and the picture's size in pixels (#245). Absent from a pointer written before they were kept. */
  fps?: number;
  width?: number;
  height?: number;
  createdAt: string;
  /** The lossless mix beside the video, relative to output/, when one was kept. */
  mix?: string;
}

/** The frame rate and size a pointer keeps, when it keeps them as positive numbers. */
function pictureOf(source: { fps?: unknown; width?: unknown; height?: unknown }): Pick<RenderPointer, "fps" | "width" | "height"> {
  const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
  return {
    ...(positive(source.fps) ? { fps: source.fps } : {}),
    ...(positive(source.width) && Number.isInteger(source.width) ? { width: source.width } : {}),
    ...(positive(source.height) && Number.isInteger(source.height) ? { height: source.height } : {}),
  };
}

/** A unit's pointer to its final or its preview render, when it points at a file that is there. */
export function readPointer(root: string, ref: UnitRef, quality: RenderQuality): RenderPointer | null {
  const output = join(cutUnitDir(root, ref), "output");
  let pointer: Partial<RenderPointer>;
  try {
    pointer = JSON.parse(readHeldTextSync("record", join(output, rendersIn(cutLevelOf(root, ref)), POINTER[quality]))) as Partial<RenderPointer>;
  } catch {
    return null;
  }
  if (typeof pointer.renderId !== "string" || typeof pointer.path !== "string" || pointer.path.includes("..") || pointer.path.startsWith("/")) return null;
  if (typeof pointer.fingerprint !== "string") return null;
  if (!existsSync(join(output, pointer.path))) return null;
  return {
    renderId: pointer.renderId,
    path: pointer.path,
    quality,
    fingerprint: pointer.fingerprint,
    frames: Number(pointer.frames) || 0,
    durationSeconds: Number(pointer.durationSeconds) || 0,
    ...pictureOf(pointer),
    createdAt: typeof pointer.createdAt === "string" ? pointer.createdAt : "",
    ...(typeof pointer.mix === "string" && existsSync(join(output, pointer.mix)) ? { mix: pointer.mix } : {}),
  };
}

/** How a file was named in fingerprints before its identity was: its size and date. */
const sizeAndDate = (file: string): [number, number] | null => {
  try {
    const info = statSync(file);
    return info.isFile() ? [info.size, Math.round(info.mtimeMs)] : null;
  } catch {
    return null;
  }
};

export interface ResolvedCut {
  /** The cut as the renderer takes it: every source a file. */
  cut: Cut;
  /** What stops the cut from being resolved or rendered, and what to know about it. */
  problems: CutProblem[];
  /**
   * What the render depends on: the cut and which file every source is
   * (`fileIdentitySync`: a file replaced by other bytes is another file,
   * whatever its size and date).
   */
  fingerprint: string;
  /**
   * The fingerprint as renders made before carried it, from each file's size
   * and date. Only read, never written: it lets those renders stay current
   * until their unit is rendered again.
   */
  earlierFingerprint: string;
  /** The units below that the cut reads, with the render each resolved to (null: it has none usable). */
  children: { unit: UnitRef; slug: string; renderId: string | null; quality: RenderQuality | null; fresh: boolean }[];
  /** An effect's file (a LUT) as a path, looked for in the unit and then in its project. */
  resolveFile: (file: string) => string;
}

export interface ResolveOptions {
  /** The quality the render will have: a final render reads final renders; a preview reads whatever is fresh. */
  quality: RenderQuality;
  /** What says a source is kept as a reference only (ADR-0095): one for the whole of a piece of work, which reads the film's records once. */
  references?: ReferenceLook;
}

/**
 * A unit's render to nest, for a quality. A final cut reads only a final
 * render. A preview reads the unit's fresh render, final first, and failing
 * that whichever exists — a preview of a slightly old shot is still a preview.
 */
function nestedRender(root: string, unit: UnitRef, quality: RenderQuality, references: ReferenceLook): { pointer: RenderPointer; fresh: boolean } | null {
  const candidates: RenderQuality[] = quality === "final" ? ["final"] : ["final", "preview"];
  const found: { pointer: RenderPointer; fresh: boolean }[] = [];
  for (const candidate of candidates) {
    const pointer = readPointer(root, unit, candidate);
    if (!pointer) continue;
    found.push({ pointer, fresh: isFresh(root, unit, pointer, references) });
  }
  return found.find((entry) => entry.fresh) ?? found[0] ?? null;
}

/**
 * Why a render that is not fresh is not nested, not even in a preview: its
 * unit's cut, or the one it was made of, shows a picture kept as a reference
 * only (ADR-0095). It may be older than the record. Null when neither does.
 */
function keptIn(root: string, unit: UnitRef, pointer: RenderPointer, quality: RenderQuality, references: ReferenceLook): string | null {
  const { cut } = readCut(root, unit);
  let rendered: CutTimeline | null = null;
  try {
    rendered = JSON.parse(readHeldTextSync("cut", join(cutUnitDir(root, unit), "output", `${pointer.renderId}.cut.json`))) as CutTimeline;
  } catch { /* a render kept without the cut it was made of */ }
  for (const one of [cut, rendered]) {
    if (!Array.isArray(one?.tracks)) continue;
    const problem = resolveCut(root, unit, one, { quality, references }).problems.find((p) => p.code === "reference-only");
    if (problem) return problem.message;
  }
  return null;
}

/** Whether a file of the unit really is in a folder the engine keeps for itself, by its name or through a link. */
function isEngines(dir: string, file: string): boolean {
  const names = relative(realPathOfSync(dir), realPathOfSync(join(dir, file))).split(sep);
  return names[0] !== ".." && names.some((name) => name.startsWith("."));
}

/** What is said of a unit's files, each by its own path: in the unit, else in its project, else in the library, and none of the machine's. */
const byOwnPaths = (root: string, ref: UnitRef, text: string): string =>
  [cutUnitDir(root, ref), channelPath(root, ref.channel), root].reduce((said, folder) => said.replaceAll(resolve(folder) + sep, "").replaceAll(folder + sep, ""), text);

/** The hashes of pinned files, by which file each was: one is read again when it is another. */
const hashes = new Map<string, string>();
async function hashNow(file: string): Promise<string | null> {
  const identity = fileIdentitySync(file);
  if (!identity) return null;
  const key = JSON.stringify([file, identity]);
  if (!hashes.has(key)) {
    if (hashes.size > 1000) hashes.clear();
    hashes.set(key, await hashFile(file));
  }
  return hashes.get(key)!;
}

/** Whether the engine recorded a file of `bytes` as the section at `name`, a file of the unit at `dir`. */
function madeAsLong(dir: string, name: string, bytes: number): boolean {
  const [records, id] = [join(dir, ...SECTION_RECORDS_DIR.split("/")), basename(name, ".mp4")];
  if (name !== `${SECTIONS_DIR}/${id}.mp4` || realPathOfSync(records) !== join(realPathOfSync(dir), ...SECTION_RECORDS_DIR.split("/"))) return false;
  try {
    return readdirSync(records).filter((one) => one.startsWith(`${id}~`)).some((one) => {
      // One that cannot be read says nothing, and the others are asked.
      try {
        const said = JSON.parse(readRegularFileSync(join(records, one), { maxBytes: 16 * 1024 * 1024 }).toString("utf-8")) as { kind?: unknown; section?: unknown; file?: { bytes?: unknown } } | null;
        return said?.kind === "SectionRender" && said.section === id && said.file?.bytes === bytes;
      } catch {
        return false;
      }
    });
  } catch {
    return false; // no folder of records
  }
}

/**
 * Whether the file there is the one that was laid. One of another length is not
 * read; nor is one over what is read of a media file, whatever the cut says of
 * it, unless it is a section that the engine made as long.
 */
async function isStillFile(file: string, laid: LaidFile, made: () => boolean): Promise<boolean> {
  const identity = fileIdentitySync(file);
  if (!identity || statSync(file, { throwIfNoEntry: false })?.size !== laid.bytes || (laid.bytes > MOST_MEDIA_BYTES && !made())) return false;
  const key = JSON.stringify([file, identity]);
  const known = hashes.get(key) ?? await hashHeld(file, { maxBytes: laid.bytes }).then(({ hash }) => hash, () => null);
  if (known === null) return false;
  if (hashes.size > 1000) hashes.clear();
  hashes.set(key, known);
  return known === laid.hash;
}

/** The files an episode's cut has from its pins that are not as they were pinned: used as they are now, and said. */
async function changedPins(root: string, ref: UnitRef, cut: CutTimeline): Promise<CutProblem[]> {
  const found: CutProblem[] = [];
  for (const [t, track] of cut.tracks.entries()) for (const [c, { source, enabled }] of track.clips.entries()) {
    const pinned = enabled !== false && typeof source.project === "string" ? pinnedHash(root, ref, source.project) : null;
    if (pinned === null || (await hashNow(projectFile(root, ref, source.project!).file)) === pinned) continue;
    found.push({ code: "pin-changed", path: `$.tracks[${t}].clips[${c}].source`, severity: "warning", message: `the ${projectWord(root, ref)}'s ${source.project} is not the file that was pinned: it changed since, or the pin was not made from it. Pin it again, or put the file back` });
  }
  return found;
}

/** A file of the unit, by its path there, and why a cut of the unit may not use it, null when it may. */
export function unitFile(root: string, ref: UnitRef, file: string): ProjectFile {
  const dir = cutUnitDir(root, ref);
  const level = cutLevelOf(root, ref);
  // Whose log says which of its own files are links a person made: the film's, or the episode's.
  const log = level === "episode" ? ref : ref.channel;
  return {
    file: join(dir, file),
    refused: leadsOut(root, log, dir, file) ? `outside the ${level}: a link, or its path, leads out of it`
      : level === "episode" && isEngines(dir, file) ? "in one of the engine's own folders: a clip names the file itself" : null,
  };
}

/** What stands for the source of a clip turned off: nothing is read of it, and nothing drawn or heard. */
const NOTHING: RenderClip["media"] = { color: "#000000" };

/**
 * Resolve a unit's cut to the files it reads. Never throws for what is wrong
 * with the cut or its sources: every problem is in the result.
 */
export function resolveCut(root: string, ref: UnitRef, timeline: CutTimeline, options: ResolveOptions): ResolvedCut {
  const dir = cutUnitDir(root, ref);
  const project = projectWord(root, ref);
  const level = cutLevelOf(root, ref);
  const references = options.references ?? referenceLook(root, ref.channel);
  const problems: CutProblem[] = [];
  const children: ResolvedCut["children"] = [];
  const states: unknown[] = [];
  const earlierStates: unknown[] = [];
  const add = (code: string, path: string, message: string, severity: CutProblem["severity"] = "error") => problems.push({ code, path, message, severity });

  /**
   * An effect's file: the unit's when it is there, else the project's. A path
   * that is not the unit's to name is told by its words, and by the links on its
   * way, before whether anything is there is asked.
   */
  const effectFile = (file: string): ProjectFile => {
    if (relative(dir, join(dir, file)).split(sep)[0] === "..") return projectFile(root, ref, file);
    const own = unitFile(root, ref, file);
    return own.refused || existsSync(own.file) ? own : projectFile(root, ref, file);
  };

  const nested = new Map<string, { file: string; audioFile?: string } | null>();
  const nest = (slug: string, path: string): { file: string; audioFile?: string } | null => {
    if (nested.has(slug)) return nested.get(slug)!;
    let resolved: { file: string; audioFile?: string } | null = null;
    if (level === "shot" || level === "episode") {
      add("clip-source", path, `${level === "shot" ? "a shot" : "an episode"} is cut from files: "${slug}" names a unit`);
    } else {
      const unit = childUnit(ref, slug);
      const what = level === "film" ? "scene" : "shot";
      if (!existsSync(cutUnitDir(root, unit))) {
        add("unit-missing", path, `there is no ${what} "${slug}" in ${unitLabel(ref)}`);
        children.push({ unit, slug, renderId: null, quality: null, fresh: false });
      } else {
        const render = nestedRender(root, unit, options.quality, references);
        if (!render) {
          add("unit-not-rendered", path, `${what} "${slug}" has no ${options.quality === "final" ? "final " : ""}render yet: render it first`);
          children.push({ unit, slug, renderId: null, quality: null, fresh: false });
        } else {
          if (!render.fresh) add("unit-stale", path, `${what} "${slug}" changed since its render ${render.pointer.renderId}: render it again`, options.quality === "final" ? "error" : "warning");
          const kept = render.fresh ? null : keptIn(root, unit, render.pointer, options.quality, references);
          if (kept) add("reference-only", path, `${what} "${slug}": ${kept}`);
          const output = join(cutUnitDir(root, unit), "output");
          resolved = { file: join(output, render.pointer.path), ...(render.pointer.mix ? { audioFile: join(output, render.pointer.mix) } : {}) };
          children.push({ unit, slug, renderId: render.pointer.renderId, quality: render.pointer.quality, fresh: render.fresh });
        }
      }
    }
    nested.set(slug, resolved);
    return resolved;
  };

  const tracks = timeline.tracks.map((track, t) => ({
    id: track.id,
    kind: track.kind,
    ...(track.muted ? { muted: true } : {}),
    ...(track.gain !== undefined ? { gain: track.gain } : {}),
    ...(track.duck ? { duck: track.duck } : {}),
    ...(track.effects ? { effects: track.effects } : {}),
    clips: track.clips.flatMap((clip, c): RenderClip[] => {
      // `enabled` goes on to the renderer, which leaves a clip turned off out; a link is the editor's.
      const { source: _source, label: _label, locked: _locked, note: _note, link: _link, ...rest } = clip;
      // Turned off, it holds its place and its source is not looked for: one that is not there, or not rendered yet, stops nothing (ADR-0113).
      if (clip.enabled === false) return [{ ...rest, media: NOTHING }];
      const path = `$.tracks[${t}].clips[${c}].source`;
      const kind = sourceKind(clip.source);
      let media: RenderClip["media"] | null = null;
      if (kind === "color") {
        media = { color: clip.source.color! };
      } else if (kind === "unit") {
        media = nest(clip.source.unit!, path);
      } else if (kind === "path" || kind === "project") {
        const { file, refused: out } = kind === "path" ? unitFile(root, ref, clip.source.path!) : projectFile(root, ref, clip.source.project!);
        const named = kind === "path" ? clip.source.path! : `the ${project}'s ${clip.source.project}`;
        const kept = out ? null : references.refusal(file, named);
        if (out) add("outside", path, `${named} is ${out}`);
        else if (!fileIdentitySync(file)) add("missing-file", path, `${named} is not there`);
        else if (kept) add("reference-only", path, kept);
        else media = { file };
      }
      if (!media) return [];
      return [{ ...rest, media }];
    }),
  }));

  const loudness = timeline.master?.loudness
    // Only what is delivered is brought to a delivery loudness, a film or an episode: a shot and a scene keep the levels they were mixed at.
    ?? (level === "episode" ? episodeLoudness(root, ref) : level === "film" ? readManifest<FilmManifest>(root, filmUnit(ref.channel)).manifest?.format?.loudness : undefined);
  const cut: Cut = {
    width: timeline.format.width,
    height: timeline.format.height,
    fps: timeline.format.fps,
    tracks,
    ...(timeline.master || loudness ? {
      master: {
        ...(timeline.master?.video ? { video: timeline.master.video } : {}),
        ...(timeline.master?.audio ? { audio: timeline.master.audio } : {}),
        ...(loudness ? { loudness: { integrated: loudness.integrated, truePeak: loudness.truePeak } } : {}),
      },
    } : {}),
  };

  const resolveFile = (file: string): string => {
    // Said as a problem of the cut below, which stops a render; never opened, whoever asks.
    const found = effectFile(file);
    if (found.refused) throw new FilmError(`${file} is ${found.refused.split(":", 1)[0]}`, "bad-input");
    return found.file;
  };

  // The fingerprint: the resolved cut with every file replaced by its place in the library and its state.
  const seen = new Set<string>();
  const stateOf = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    states.push([libraryRelative(root, file), fileIdentitySync(file)]);
    earlierStates.push([libraryRelative(root, file), sizeAndDate(file)]);
  };
  const portable = JSON.stringify(cut, (_key, value: unknown) => {
    if (typeof value === "string" && (value.startsWith(root) || value.startsWith(dir))) {
      stateOf(value);
      return libraryRelative(root, value);
    }
    return value;
  });
  const effectsAt: [string, readonly EffectSpec[]][] = [
    ["$.master.video", timeline.master?.video ?? []],
    ...timeline.tracks.flatMap((track, t) => track.clips.map((clip, c): [string, readonly EffectSpec[]] => [`$.tracks[${t}].clips[${c}].effects`, clip.enabled === false ? [] : clip.effects ?? []])),
  ];
  for (const [at, effects] of effectsAt) {
    for (const [e, effect] of effects.entries()) {
      const file = effect.params?.file;
      if (typeof file !== "string") continue;
      const { file: place, refused } = effectFile(file);
      if (refused) add("outside", `${at}[${e}].params.file`, `${file} is ${refused}`);
      else stateOf(place);
    }
  }
  const byPath = (a: unknown, b: unknown): number => String((a as unknown[])[0]).localeCompare(String((b as unknown[])[0]));
  const fingerprint = sha256(JSON.stringify([portable, states.sort(byPath)]));
  const earlierFingerprint = sha256(JSON.stringify([portable, earlierStates.sort(byPath)]));
  return { cut, problems, fingerprint, earlierFingerprint, children, resolveFile };
}

/** Whether a render's fingerprint is the one its unit would be rendered with now. */
function rendersTheSame(resolved: ResolvedCut, pointer: RenderPointer): boolean {
  return pointer.fingerprint === resolved.fingerprint || pointer.fingerprint === resolved.earlierFingerprint;
}

/** Whether a render is still what its unit would render: the cut and every file it read are as they were. */
export function isFresh(root: string, ref: UnitRef, pointer: RenderPointer, references?: ReferenceLook): boolean {
  const stored = readCut(root, ref);
  if (!stored.cut || hasCutErrors(stored.problems)) return false;
  const resolved = resolveCut(root, ref, stored.cut, { quality: pointer.quality, ...(references ? { references } : {}) });
  if (hasCutErrors(resolved.problems)) return false;
  return rendersTheSame(resolved, pointer);
}

export type RenderState = "no-cut" | "invalid-cut" | "blocked" | "not-rendered" | "stale" | "preview" | "current";

export interface CutStatus {
  state: RenderState;
  /** One sentence a person or the agent can act on. */
  reason: string;
  cut: { exists: boolean; revision: number | null; frames: number; seconds: number; clips: number; tracks: number };
  problems: CutProblem[];
  final: (RenderPointer & { fresh: boolean }) | null;
  preview: (RenderPointer & { fresh: boolean }) | null;
  children: ResolvedCut["children"];
  /** How the cut differs from what the studio last stored, when it was changed outside its tools. */
  outside?: CutDrift;
}

/**
 * Where a unit stands: whether it has a cut, whether the cut can be rendered,
 * and whether its renders are still what it would render.
 */
export function cutStatus(root: string, ref: UnitRef, references: ReferenceLook = referenceLook(root, ref.channel)): CutStatus {
  const stored = readCut(root, ref);
  const pointers = { final: readPointer(root, ref, "final"), preview: readPointer(root, ref, "preview") };
  // A cut broken from outside is still read when its tracks are a list, its
  // revision as it is: a word or a fraction was echoed, and one such shot
  // made the whole film's tree break its schema (#249). Only a revision a
  // cut can have (a whole number from 1) is said; otherwise null, and a
  // writer guards its write with 0 (#250).
  const empty = { exists: stored.exists, revision: revisionOf(stored.cut) || null, frames: 0, seconds: 0, clips: 0, tracks: 0 };
  if (!stored.exists) {
    const { outside } = stored;
    const now = outside ? { state: outside.held ? "blocked" as const : "no-cut" as const, reason: describeDrift(unitLabel(ref), outside), outside } : { state: "no-cut" as const, reason: `${unitLabel(ref)} has no cut yet (${CUT_TIMELINE_PATH})` };
    return { ...now, cut: empty, problems: [], final: null, preview: null, children: [] };
  }
  if (!stored.cut || hasCutErrors(stored.problems)) {
    const first = stored.problems.find((p) => p.severity === "error");
    return { state: "invalid-cut", reason: `the cut cannot be used: ${first ? `${first.path} ${first.message}` : "it is not a cut"}`, cut: empty, problems: stored.problems, final: null, preview: null, children: [] };
  }
  const timeline = stored.cut;
  const frames = cutDuration(timeline);
  const cut = {
    exists: true, revision: revisionOf(timeline) || null, frames, seconds: frames / timeline.format.fps,
    clips: timeline.tracks.reduce((count, track) => count + track.clips.length, 0), tracks: timeline.tracks.length,
  };
  const forFinal = resolveCut(root, ref, timeline, { quality: "final", references });
  const forPreview = resolveCut(root, ref, timeline, { quality: "preview", references });
  const final = pointers.final ? { ...pointers.final, fresh: !hasCutErrors(forFinal.problems) && rendersTheSame(forFinal, pointers.final) } : null;
  const preview = pointers.preview ? { ...pointers.preview, fresh: !hasCutErrors(forPreview.problems) && rendersTheSame(forPreview, pointers.preview) } : null;
  const problems = [...stored.problems, ...forFinal.problems];
  const base = { cut, problems, final, preview, children: forFinal.children, ...(stored.outside ? { outside: stored.outside } : {}) };

  // Before anything else is said of it: a cut changed against a person's lock
  // is not built on, whatever its renders are.
  if (stored.outside?.held) return { ...base, state: "blocked", reason: describeDrift(unitLabel(ref), stored.outside) };
  if (frames === 0) return { ...base, state: "no-cut", reason: "the cut has no clip yet" };
  if (final?.fresh) return { ...base, state: "current", reason: `rendered: ${final.renderId}` };
  const blocking = forFinal.problems.find((p) => p.severity === "error");
  if (blocking) {
    if (preview?.fresh) return { ...base, state: "preview", reason: `only a preview is current (${preview.renderId}); for a final render: ${blocking.message}` };
    return { ...base, state: "blocked", reason: blocking.message };
  }
  if (final) return { ...base, state: "stale", reason: `the cut or its sources changed since ${final.renderId}: render it again` };
  if (preview?.fresh) return { ...base, state: "preview", reason: `only a preview is current (${preview.renderId}): render it at final quality` };
  return { ...base, state: "not-rendered", reason: "the cut is ready to render" };
}

/** Every problem of a unit's cut, its files and its effects included: what a render would refuse or warn about. */
export async function checkUnitCut(root: string, ref: UnitRef, quality: RenderQuality = "final"): Promise<CutProblem[]> {
  const stored = readCut(root, ref);
  if (!stored.exists) return [{ code: "no-cut", path: "$", message: stored.outside ? describeDrift(unitLabel(ref), stored.outside) : `${unitLabel(ref)} has no cut yet`, severity: "error" }];
  if (!stored.cut || hasCutErrors(stored.problems)) return stored.problems;
  // A change made outside the tools: an error while it is held, a warning
  // until the next write or render takes note of it.
  const outside: CutProblem[] = stored.outside
    ? [{ code: "outside-change", path: "$", message: describeDrift(unitLabel(ref), stored.outside), severity: stored.outside.held ? "error" : "warning" }]
    : [];
  const resolved = resolveCut(root, ref, stored.cut, { quality });
  if (hasCutErrors(resolved.problems)) return [...outside, ...stored.problems, ...resolved.problems];
  const deep = await checkCut(resolved.cut);
  // An episode's alone: a film's assembly lays units, whose renders say it. What is refused was said above: each of these may be read.
  const laid = cutLevelOf(root, ref) !== "episode" ? [] : await changedSources(stored.cut,
    (kind, name, file) => isStillFile((kind === "path" ? unitFile : projectFile)(root, ref, name).file, file, () => kind === "path" && madeAsLong(cutUnitDir(root, ref), name, file.bytes)), projectWord(root, ref));
  return [...outside, ...stored.problems, ...resolved.problems, ...(await changedPins(root, ref, stored.cut)), ...laid, ...deep.map((p: RenderProblem) => ({ ...p, message: byOwnPaths(root, ref, p.message) }))];
}

export interface RenderUnitOptions {
  quality?: RenderQuality;
  /** Frames of the timeline to render: [from, to). A range never becomes the unit's render: it is a look at part of it. */
  range?: { from: number; to: number };
  /** Render first the units below that have no fresh render of this quality. Default true. */
  cascade?: boolean;
  /** Render even when the unit's render is fresh. */
  force?: boolean;
  /** Who asked, for the journal. */
  actor?: "pi" | "human" | "gateway" | "runtime" | "system";
  /** The run it is part of, and whose request it was; by `actor`, and a run of its own, by default. */
  by?: ChangeBy;
  signal?: AbortSignal;
  onProgress?: (progress: RenderProgress & { unit: string }) => void;
}

/**
 * Who the files of a render are written for, and the one step they are, with
 * those of the units below. The origin is left out where nobody says it: a
 * stage's performer does not know who asked for it, and `placeOutputs` does.
 */
function byOf(options: Pick<RenderUnitOptions, "actor" | "by">): ChangeBy & { correlationId: string } {
  return {
    ...options.by, origin: options.by?.origin ?? (options.actor === "human" ? "human" : undefined), writer: options.by?.writer ?? options.actor ?? "pi",
    correlationId: options.by?.correlationId ?? newStepId(),
  };
}

export interface UnitRender {
  unit: UnitRef;
  renderId: string;
  quality: RenderQuality;
  /** The video, relative to the library root. */
  path: string;
  reportPath: string;
  /** True when the unit already had a fresh render and nothing was rendered. */
  reused: boolean;
  /** Whether output/current.json or output/preview.json now points at it. */
  current: boolean;
  frames: number;
  durationSeconds: number;
  /** Frames a second and the picture's size; absent for a render kept from before they were recorded (#245). */
  fps?: number;
  width?: number;
  height?: number;
  result: RenderCutResult | null;
  warnings: CutProblem[];
  /** The units below that were rendered on the way, deepest first. */
  cascaded: UnitRender[];
}

function asUnitRender(root: string, ref: UnitRef, pointer: RenderPointer, cascaded: UnitRender[]): UnitRender {
  const output = join(cutUnitDir(root, ref), "output");
  return {
    unit: ref, renderId: pointer.renderId, quality: pointer.quality,
    path: libraryRelative(root, join(output, pointer.path)),
    reportPath: libraryRelative(root, join(output, rendersIn(cutLevelOf(root, ref)), `${pointer.renderId}.report.json`)),
    reused: true, current: true, frames: pointer.frames, durationSeconds: pointer.durationSeconds, ...pictureOf(pointer), result: null, warnings: [], cascaded,
  };
}

/**
 * Render a unit's cut to output/<render-id>.mp4 and point the unit at it.
 *
 * With `cascade`, the units below that have no fresh render are rendered
 * first — a film render brings every scene and shot up to date, and renders
 * nothing that already is. A unit with a fresh render is not rendered again.
 */
export async function renderUnit(root: string, ref: UnitRef, options: RenderUnitOptions = {}): Promise<UnitRender> {
  existingCutUnitDir(root, ref);
  // One render of a film, or of an episode, at a time, whoever asks: see render-lease.ts.
  return withRenderLease(root, ref, options.quality ?? "final", () => renderHeld(root, ref, { ...options, by: byOf(options) }, referenceLook(root, ref.channel)));
}

/** The folder a render is laid out in, empty: whatever was left there is nothing of this one's. Refused where it, or the folder it is in, is a link. */
async function emptyScratch(dir: string): Promise<void> {
  const names = CUT_SCRATCH_DIR.split("/");
  const at = join(await makeEngineFolder(dir, ...names.slice(0, -1)), names.at(-1)!);
  if (!(await lstat(at).catch(() => null))?.isSymbolicLink()) await rm(at, { recursive: true, force: true });
  await makeEngineFolder(dir, ...names);
}

/**
 * Take away the pieces kept where they were before (EARLIER_PIECES_DIR), with
 * all that is there: nothing reads them. A link is taken away as it is, never
 * what it leads to. One that cannot be is said, and stops nothing.
 */
async function dropEarlierPieces(dir: string): Promise<CutProblem | null> {
  try {
    await rm(join(dir, ...EARLIER_PIECES_DIR.split("/")), { recursive: true, force: true });
    return null;
  } catch (error) {
    // What the removal stopped at, and the system's word for it: but ENOTDIR, which it says of any file it may not remove.
    const { code, path } = error as NodeJS.ErrnoException;
    const at = path ? relative(dir, path).split(sep).join("/") : EARLIER_PIECES_DIR;
    const why = `${at} could not be removed${code && code !== "ENOTDIR" ? `, ${code}` : ""}`;
    return { code: "earlier-pieces-left", path: "$", severity: "warning", message: `the folder of an earlier version's pieces, ${EARLIER_PIECES_DIR}, could not be taken away (${why}): nothing is read from it, and it can be removed on the disk` };
  }
}

/** Render a unit and what is under it. The caller holds the film's, or the episode's, render lease; `references` is one for all of it. */
async function renderHeld(root: string, ref: UnitRef, options: RenderUnitOptions, references: ReferenceLook): Promise<UnitRender> {
  const dir = existingCutUnitDir(root, ref);
  const quality = options.quality ?? "final";
  await settleRenderJournal(dir);
  // A cut changed outside the tools is taken note of before it is rendered,
  // and refused when it goes against a person's lock (cut-record.ts).
  await whenCutIsFree(root, () => acceptOutsideCut(root, ref, "render"), { looked: true });
  const stored = readCut(root, ref);
  if (!stored.exists || !stored.cut) throw new FilmError(`${unitLabel(ref)} has no cut to render: assemble or write ${CUT_TIMELINE_PATH} first`, "no-cut", stored.problems);
  if (hasCutErrors(stored.problems)) {
    const errors = stored.problems.filter((p) => p.severity === "error");
    throw new FilmError(`the cut of ${unitLabel(ref)} cannot be rendered: ${errors.map((p) => `${p.path} ${p.message}`).slice(0, 5).join("; ")}`, "invalid-cut", stored.problems);
  }
  const timeline = stored.cut;

  const cascaded: UnitRender[] = [];
  let resolved = resolveCut(root, ref, timeline, { quality, references });
  if (options.cascade !== false) {
    const due = resolved.children.filter((child) => !child.fresh && existsSync(cutUnitDir(root, child.unit)));
    for (const child of due) {
      if (options.signal?.aborted) throw new FilmError("the render was cancelled", "cancelled");
      cascaded.push(await renderHeld(root, child.unit, { ...options, range: undefined, force: false }, references));
    }
    if (due.length > 0) resolved = resolveCut(root, ref, timeline, { quality, references });
  }
  const errors = resolved.problems.filter((p) => p.severity === "error");
  if (errors.length > 0) {
    throw new FilmError(`${unitLabel(ref)} cannot be rendered: ${errors.map((p) => p.message).slice(0, 5).join("; ")}${errors.length > 5 ? ` (and ${errors.length - 5} more)` : ""}`, "blocked", resolved.problems);
  }

  if (!options.range && !options.force) {
    const pointer = readPointer(root, ref, quality);
    if (pointer && rendersTheSame(resolved, pointer)) return asUnitRender(root, ref, pointer, cascaded);
  }

  const level = cutLevelOf(root, ref);
  const inOutput = rendersIn(level);
  const outputDir = join(dir, "output", inOutput);
  const renderId = `${options.range ? "range" : quality}-${Date.now()}-${resolved.fingerprint.slice(0, 8)}`;
  const by = byOf(options);
  // Made in a hidden folder of the unit and read back there; put in output/ whole, what it replaces kept (ADR-0088).
  return withStaging(dir, async (staging) => {
    const output = join(outputDir, `${renderId}.mp4`);
    const made = join(staging, `${renderId}.mp4`);
    let result: RenderCutResult;
    // The renderer makes, writes and clears its pieces there: never through a link.
    await emptyScratch(dir);
    const piecesDir = await makeEngineFolder(dir, ...CUT_PIECES_DIR.split("/"));
    const left = await dropEarlierPieces(dir);
    try {
      result = await renderCut(resolved.cut, {
        output: made,
        workDir: join(dir, WORK_DIR),
        piecesDir,
        quality,
        // The mix is kept for a final render: the unit above reads it instead of the AAC.
        keepMix: quality === "final" && !options.range,
        resolveFile: resolved.resolveFile,
        ...(options.range ? { range: options.range } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onProgress ? { onProgress: (progress) => options.onProgress!({ ...progress, unit: unitLabel(ref) }) } : {}),
      });
    } catch (error) {
      if (error instanceof CutError) throw new FilmError(`${unitLabel(ref)}: ${byOwnPaths(root, ref, error.message)}`, error.code, (error.problems as CutProblem[]).map((p) => ({ ...p, message: byOwnPaths(root, ref, p.message) })));
      throw error;
    }

    if (left) result = { ...result, warnings: [...result.warnings, left] };

    // A still of the render's middle, to stand for it wherever the unit is listed. Missing one is no failure.
    const still = join(staging, `${renderId}.jpg`);
    await extractStill(made, result.durationSeconds / 2, still, { width: 640 }).catch(() => undefined);

    // The file is read back before it can become the unit's render: is it what the renderer says it made?
    const audited = await auditCutRender(made, result, level, { range: options.range !== undefined, ...(options.signal ? { signal: options.signal } : {}) });
    // Cancelled while it was read back: like a render cancelled while it was made, it leaves nothing behind.
    if (options.signal?.aborted) throw new FilmError("the render was cancelled", "cancelled");
    const files: Output[] = [{ path: output, temporary: made }];
    if (existsSync(still)) files.push({ path: join(outputDir, `${renderId}.jpg`), temporary: still });
    const mix = result.mix ? join(outputDir, `${renderId}.mix.wav`) : null;
    if (result.mix) files.push({ path: mix!, temporary: result.mix });
    result = { ...result, output, mix };

    const createdAt = new Date().toISOString();
    const reportPath = join(outputDir, `${renderId}.report.json`);
    files.push({ path: join(outputDir, `${renderId}.cut.json`), content: serialize(timeline) }, { path: reportPath, content: serialize({
      apiVersion: "studio.video/v1alpha1",
      kind: "CutRender",
      unit: ref,
      renderId,
      quality,
      ...(options.range ? { range: options.range } : {}),
      createdAt,
      cut: { path: CUT_TIMELINE_PATH, revision: timeline.revision, hash: `sha256:${stored.hash}` },
      fingerprint: resolved.fingerprint,
      children: resolved.children.map((child) => ({ unit: child.unit, renderId: child.renderId, quality: child.quality })),
      result: {
        ...result,
        output: `${renderId}.mp4`,
        mix: result.mix ? `${renderId}.mix.wav` : null,
        inputs: result.inputs.map((input) => ({ ...input, file: libraryRelative(root, input.file) })),
      },
      audit: audited.audit,
      defects: audited.defects,
    }) });
    await placeOutputs(dir, files, by, { rescue: true });
    // A render that failed its audit is kept, with its report, to be looked at. It moves no pointer and nothing is rendered from it.
    if (audited.blocking.length > 0) {
      const count = `${audited.blocking.length} finding${audited.blocking.length === 1 ? "" : "s"}`;
      throw new FilmError(
        `the render ${renderId} of ${unitLabel(ref)} failed its audit (${count}) and is not the unit's render: ${audited.blocking.map((f) => f.message).slice(0, 3).join("; ")}`,
        "render-audit",
        audited.blocking.map((f) => ({ code: f.code, path: `output/${inOutput}${renderId}.mp4`, message: f.message })),
      );
    }

    // A range is a look at part of the cut: the unit's render stays what it was.
    const warnings: CutProblem[] = [...resolved.problems, ...(result.warnings as CutProblem[]), ...audited.warnings];
    let current = !options.range;
    if (current) {
      const pointer: RenderPointer = {
        renderId, path: `${inOutput}${renderId}.mp4`, quality, fingerprint: resolved.fingerprint,
        frames: result.frames, durationSeconds: result.durationSeconds, ...pictureOf(result), createdAt,
        ...(result.mix ? { mix: `${inOutput}${renderId}.mix.wav` } : {}),
      };
      // The cut may have been edited while this rendered, and rendered again since.
      // A render of the cut as it was does not take the place of one that is still current.
      const pointerPath = join(outputDir, POINTER[quality]);
      // Written over the pointer that was read, or looked at again.
      for (let tries = 0; ; tries++) {
        const there = existsSync(pointerPath) ? readHeldSync("record", pointerPath) : null;
        const now = readCut(root, ref);
        if (now.hash !== stored.hash) {
          const present = readPointer(root, ref, quality);
          if (present && present.renderId !== renderId && isFresh(root, ref, present, references)) {
            warnings.push({
              code: "render-superseded", path: "$", severity: "warning",
              message: `the cut of ${unitLabel(ref)} changed while this was rendering (revision ${timeline.revision} → ${now.cut?.revision ?? "?"}) and ${present.renderId} already renders it as it is now: ${renderId} is kept, but is not the unit's render`,
            });
            current = false;
            break;
          }
        }
        try {
          await placeOutputs(dir, [{ path: pointerPath, content: serialize(pointer), expected: there ? sha256(there).slice(0, 16) : null }], by);
          break;
        } catch (error) {
          if (!(error instanceof OutputRefused) || error.refusal.outcome !== "stale" || tries === 9) throw error;
        }
      }
      if (current && quality === "final" && level !== "episode") {
        const waiting: WaitingLine = { renderId, frames: result.frames, cutRevision: timeline.revision, actor: options.actor ?? "pi", correlationId: by.correlationId };
        // `appendJournalEvent` answers null when the line could not be written, and throws when the event
        // itself is wrong. Neither undoes a render that is made and pointed at; neither goes unsaid.
        let recorded: unknown = null;
        let refused: string | null = null;
        try {
          recorded = await appendJournalEvent(dir, lineOf(ref, waiting));
        } catch (error) {
          refused = error instanceof Error ? error.message : String(error);
        }
        if (refused !== null) {
          warnings.push({
            code: "journal-refused", path: "$", severity: "warning",
            message: `${renderId} is the render of ${unitLabel(ref)}, but the journal refused its record: ${refused}`,
          });
        } else if (recorded === null) {
          // What is missing is the journal's line: what it says is kept, and it is written the next time the unit is rendered.
          const kept = await makeEngineFolder(dir, ...WAITING_LINES)
            .then((folder) => inOneGo(root, () => writeAtomically(join(folder, `${renderId}.json`), serialize(waiting), "cut-work")))
            .then(() => true, () => false);
          warnings.push({
            code: "journal-not-written", path: "$", severity: "warning",
            message: `${renderId} is the render of ${unitLabel(ref)}, but the journal could not be written: ${kept ? "its line is kept, and is written at the next render" : `nor could its line be kept; output/${renderId}.report.json says what was rendered`}`,
          });
        }
      }
    }
    return {
      unit: ref, renderId, quality, path: libraryRelative(root, output), reportPath: libraryRelative(root, reportPath),
      reused: false, current, frames: result.frames, durationSeconds: result.durationSeconds, ...pictureOf(result), result, warnings, cascaded,
    };
  });
}

// ── The journal's line of a render, when the journal could not be written ───
// What it says is kept in a folder of the engine's own (contracts
// engine-records.mjs, `cut-work`), and it says one thing: which render became
// the film's, the scene's or the shot's. The line is made from it here, of this
// unit and of this type. Whatever else is there is dropped, and said to the log.
//
// output/ holds the unit's files, and none of them is read as a line. One that
// an earlier engine left there stays where it is, and the log names it: the
// render's own report has what it says, and a person can remove it.

const WAITING_LINES = CUT_JOURNAL_DIR.split("/");
/** How the name of a line that an earlier engine left in output/ ends. */
const EARLIER_LINE = ".journal-pending.json";

/** What the journal's line of a render is made from. */
interface WaitingLine {
  renderId: string;
  frames: number;
  cutRevision: number;
  /** Who had asked for the render. */
  actor: JournalActor;
  correlationId: string;
}

const lineOf = (unit: UnitRef, { renderId, frames, cutRevision, actor, correlationId }: WaitingLine) => ({
  type: "deliverable-current-changed" as const, actor, episode: unit, correlationId,
  data: { renderId, path: `output/${renderId}.mp4`, quality: "final", frames, cutRevision },
});

/** What waits in the file `name`, or why it is not a render's. Only a regular file is opened. */
function waitingIn(folder: string, name: string): WaitingLine | string {
  let said: Partial<Record<keyof WaitingLine, unknown>> | null;
  try {
    said = JSON.parse(readHeldTextSync("record", join(folder, name))) as typeof said;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const { renderId, frames, cutRevision, correlationId } = said ?? {};
  const actor = JOURNAL_ACTORS.find((one) => one === said?.actor);
  const counts = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (typeof renderId !== "string" || !/^final-\d+-[0-9a-f]{8}$/.test(renderId) || name !== `${renderId}.json`) return "it names no final render of its own";
  if (!counts(frames) || !counts(cutRevision) || !actor || typeof correlationId !== "string" || correlationId === "") return "it does not say what a render's line does";
  return { renderId, frames, cutRevision, actor, correlationId };
}

/** The names in a folder of the unit, never through a link that leads out of it; none when it is not there. */
function namesIn(unitDirectory: string, folder: string): string[] {
  try {
    writePlaceSync(unitDirectory, unitDirectory, folder);
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

/**
 * Write the journal lines of renders that could not be recorded when they
 * were made. Returns the renders now recorded; one that still cannot be is
 * left for the next time.
 */
export async function settleRenderJournal(unitDirectory: string): Promise<string[]> {
  const { root, unit } = whereUnitIs(unitDirectory);
  const say = (what: string): void => console.warn(`[render] ${unit ? unitLabel(unit) : basename(unitDirectory)}: ${what}`);
  const earlier = namesIn(unitDirectory, join(unitDirectory, "output")).filter((name) => name.endsWith(EARLIER_LINE));
  if (earlier.length > 0) say(`${earlier.map((name) => `output/${name}`).join(", ")} ${earlier.length > 1 ? "are" : "is"} from an earlier engine, and ${earlier.length > 1 ? "are" : "is"} not read: the render's report beside it has what it says. It can be removed`);

  const settled: string[] = [];
  const folder = join(unitDirectory, ...WAITING_LINES);
  for (const name of namesIn(unitDirectory, folder)) {
    const file = join(folder, name);
    try {
      const waiting = unit === null || cutLevelOf(root, unit) === "episode" ? "nothing of this unit's waits so" : waitingIn(folder, name);
      if (typeof waiting === "string") {
        await inOneGo(root, () => takeAway(file, { own: "cut-work" }));
        say(`${[...WAITING_LINES, name].join("/")} is no line of a render, and was dropped: ${waiting}`);
        continue;
      }
      // Asked for before the line is written: one that could not be taken away would be written again.
      await inOneGo(root, () => placeAsked(file, { own: "cut-work" }));
      if ((await appendJournalEvent(unitDirectory, lineOf(unit!, waiting))) === null) continue; // still not possible: kept
      await inOneGo(root, () => takeAway(file, { own: "cut-work" }));
      settled.push(waiting.renderId);
    } catch (error) {
      say(`${[...WAITING_LINES, name].join("/")} waits still: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return settled;
}

/**
 * One frame of a unit's cut as an image under artifacts/frames/: what the
 * timeline shows at an instant. Made for someone to keep and judge, it is in
 * the history as what any tool makes. As a `preview`, what an editor shows
 * while a cut is looked at, it is a cache: drawn again from the cut whenever
 * it is asked, at no cost, read by nothing else, and so written over with
 * nothing kept and no line, in the unit's cache (PREVIEWS), which no listing
 * shows and no watcher says (ADR-0088). WORK_DIR is outside the history for the same reason.
 */
export async function renderUnitFrame(
  root: string, ref: UnitRef, frame: number, options: { width?: number; quality?: RenderQuality; by?: ChangeBy; preview?: boolean } = {},
): Promise<{ path: string; frame: number }> {
  const dir = existingCutUnitDir(root, ref);
  const stored = readCut(root, ref);
  if (!stored.cut || hasCutErrors(stored.problems)) throw new FilmError(`${unitLabel(ref)} has no cut that can be shown`, "invalid-cut", stored.problems);
  const resolved = resolveCut(root, ref, stored.cut, { quality: options.quality ?? "preview" });
  const errors = resolved.problems.filter((p) => p.severity === "error");
  if (errors.length > 0) throw new FilmError(`${unitLabel(ref)} cannot be shown: ${errors[0]!.message}`, "blocked", resolved.problems);
  const at = Math.max(0, Math.min(cutDuration(stored.cut) - 1, Math.round(frame)));
  const output = join(dir, ...(options.preview ? PREVIEWS : ["artifacts", "frames"]), `frame-${String(at).padStart(6, "0")}-r${stored.cut.revision}.jpg`);
  try {
    await withStaging(dir, async (staging) => {
      const made = join(staging, basename(output));
      await renderCutFrame(resolved.cut, at, made, { resolveFile: resolved.resolveFile, ...(options.width ? { width: options.width } : {}) });
      if (options.preview) await cacheOutput(dir, made, ...PREVIEWS);
      else await placeOutputs(dir, [{ path: output, temporary: made }], options.by);
    });
  } catch (error) {
    if (error instanceof CutError) throw new FilmError(`${unitLabel(ref)}: ${byOwnPaths(root, ref, error.message)}`, error.code, (error.problems as CutProblem[]).map((p) => ({ ...p, message: byOwnPaths(root, ref, p.message) })));
    throw error;
  }
  return { path: libraryRelative(root, output), frame: at };
}

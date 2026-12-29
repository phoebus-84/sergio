// ---------------------------------------------------------------------------
// An episode's cut, laid from its sections and its sounds
// ---------------------------------------------------------------------------
// The picture is the episode's parts (ADR-0117), each by the file it was
// rendered to, end to end. The sound is the compiled timeline's: each of its
// sound tracks is one of the cut, with its items where they play. The timeline
// is the one a render of the episode would use. The cut itself is @studio/film's
// to keep: its revision, its record, its history and what a person locked in it
// (ADR-0116).
//
// It is laid whole or not at all: a part whose file is not what would be drawn,
// or a sound that is not the file the timeline names, is refused by its name,
// and nothing is rendered here. What the timeline says and a cut cannot is
// said, `notLaid` (cut-sounds.ts).
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, posix, sep } from "node:path";
import type { EditTimeline } from "@av/remotion-composer";
import { cutDuration, emptyCut, type CutClip, type CutProblem, type CutTimeline, type CutTrack } from "@studio/contracts/src/cut-timeline.mjs";
import { EPISODES_CONTAINER, EPISODE_SPEC_PATH, SERIES_CONTAINER } from "@studio/contracts/src/layout.mjs";
import { readCheckedFileSync } from "@studio/contracts/src/read-checked.mjs";
import { SECTIONS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { PINS_DIR } from "@studio/contracts/src/source-pins.mjs";
import {
  FilmError, cutOrEmpty, episodeLoudness, existingCutUnitDir, formatOfTimeline, keepSources, pictureTrack, projectFile, readCut, revisionOf, unitFile, unitLabel, whenCutIsFree, writeCut,
  type AssembleOptions, type AssembleResult, type CutSources, type UnitRef,
} from "@studio/film";
import { freeId, restNotLaid, soundsOf, type NotLaid, type SoundTrack } from "./cut-sounds.js";
import { EDIT_TIMELINE_PATH } from "./edit-timeline-builder.js";
import { hashAsItReads } from "./file-hash.js";
import { standing, type SectionStatus } from "./sections.js";

export type { NotLaid, NotLaidCode } from "./cut-sounds.js";

/** What an assembly takes of an episode: a film's `transition`, `media`, `in` and `seconds` mean nothing here, and are refused. */
export type EpisodeAssembleOptions = AssembleOptions;

export interface EpisodeAssembled extends AssembleResult {
  /** What the episode's timeline says and its cut does not, or not the same; none when there is nothing. */
  notLaid: NotLaid[];
}

const MANIFEST = "artifacts/narration/narration-manifest.json";
/** A timeline is a document: what is longer is none. */
const MOST_TIMELINE = 64 * 1024 * 1024;

/** A message with no place of this machine's in it: the episode's own paths, and none that is whole. */
function plain(message: string, places: readonly string[]): string {
  return places.reduce((text, place) => text.replaceAll(`${place}${sep}`, "").replaceAll(place, "the episode"), message)
    .replace(/ \((?:\/|[A-Za-z]:[\\/])[^)]*\)/g, "").replace(/(['"])(?:\/|[A-Za-z]:[\\/])[^'"]*\1/g, "a file outside the episode");
}

/** Refuse what would hold whoever opened it, or is not the episode's, where its timeline is read from: a pipe is waited on by the readers that decide it. */
function refuseUnreadable(ref: UnitRef, dir: string): void {
  const refuse = (path: string, why: string): never => { throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${path} ${why}, so the episode's timeline cannot be told. Nothing was written`, "no-sections"); };
  const stored = join(dir, EDIT_TIMELINE_PATH);
  try {
    readCheckedFileSync(dir, stored, { maxBytes: MOST_TIMELINE });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT") {
      refuse(EDIT_TIMELINE_PATH, code === "PATH_LINK_ESCAPE" ? "is a link that leads out of the episode"
        : code === "LINK_TO_NOTHING" ? "is a link that leads to nothing"
        : code === "FILE_TOO_LARGE" ? `is over ${MOST_TIMELINE / 1024 / 1024} MiB`
        : code === "NOT_A_REGULAR_FILE" || code === "EISDIR" ? "is a folder, a pipe or a device, and no file" : `cannot be read (${code ?? "it was refused"})`);
    }
  }
  const holds = (path: string): boolean => {
    try {
      const there = statSync(join(dir, path), { throwIfNoEntry: false });
      return there !== undefined && !there.isFile() && !there.isDirectory();
    } catch {
      return false; // not to be reached: whoever reads it is told at once
    }
  };
  const named = [EPISODE_SPEC_PATH, "artifacts/timing.json"];
  for (const folder of [PINS_DIR, "artifacts/narration", "assets/images", "assets/sounds", "assets/video"]) {
    try {
      named.push(...readdirSync(join(dir, folder)).map((name) => `${folder}/${name}`));
    } catch { /* not there, or no folder */ }
  }
  // Of an episode with no spec, its narration's manifest names the sounds, wherever they are.
  if (!holds(MANIFEST)) {
    try {
      const { entries, finalWav, final_wav: earlier } = JSON.parse(readCheckedFileSync(dir, join(dir, MANIFEST), { maxBytes: MOST_TIMELINE }).toString("utf-8"));
      for (const wav of [finalWav, earlier, ...(Array.isArray(entries) ? entries.map((entry) => entry?.wav) : [])]) if (typeof wav?.path === "string" && !isAbsolute(wav.path)) named.push(wav.path);
    } catch { /* none, or none that can be read: whoever builds the timeline says so */ }
  }
  for (const path of named) if (holds(path)) refuse(path, "is a pipe or a device, and no file");
}

/** Why the parts cannot be laid, each by its name; none when every one is current. */
function refuseSections(ref: UnitRef, sections: readonly SectionStatus[]): void {
  const not = sections.filter(({ state }) => state !== "current");
  if (not.length === 0) return;
  const problems: CutProblem[] = not.map(({ id, state, rendering, reasons }) => ({
    code: state, path: `${SECTIONS_DIR}/${id}.mp4`, severity: "error",
    message: `${id} is ${state}${rendering ? ", and is being rendered now" : ""}${reasons.length > 0 ? `: ${reasons.map(({ message }) => message).join("; ")}` : ""}`,
  }));
  throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${not.length} of its ${sections.length} section(s) have no file that is what would be drawn now (${not.map(({ id, state }) => `${id}: ${state}`).join(", ")}). Nothing was written, and nothing is rendered by this: render them (pva_render_sections), and ask again`, "sections-not-current", problems);
}

/** How the cut names a file of the timeline, which names it from the episode's folder: the episode's own by `path`, another of its channel by `project`; null for one of neither. */
function sourceOf(ref: UnitRef, path: string): { kind: keyof CutSources; name: string } | null {
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path)) return null;
  const own = `${SERIES_CONTAINER}/${ref.series}/${EPISODES_CONTAINER}/${ref.episode}/`;
  const name = posix.normalize(`${own}${path}`);
  if (name.startsWith(own)) return { kind: "path", name: name.slice(own.length) };
  return name === ".." || name.startsWith("../") ? null : { kind: "project", name };
}

interface Sounds { sources: Map<string, { kind: keyof CutSources; name: string }>; hashes: CutSources }

/** Each file the sound tracks play, as the cut names it, held to the hash the timeline has of it. */
async function soundFiles(root: string, ref: UnitRef, timeline: EditTimeline, tracks: readonly SoundTrack[]): Promise<Sounds> {
  const sources: Sounds["sources"] = new Map();
  const hashes: CutSources = { path: {}, project: {} };
  const problems: CutProblem[] = [];
  const playedBy = new Map<string, string[]>();
  for (const { clips } of tracks) for (const { asset, id } of clips) playedBy.set(asset, [...(playedBy.get(asset) ?? []), id]);
  for (const [asset, items] of playedBy) {
    const played = `played by ${items.slice(0, 3).join(", ")}${items.length > 3 ? ` and ${items.length - 3} more` : ""}`;
    const named = Object.hasOwn(timeline.assets, asset) ? timeline.assets[asset]! : null;
    const source = named && sourceOf(ref, named.path);
    if (!named || !source) {
      problems.push({ code: "outside", path: `$.assets.${asset}`, severity: "error", message: `the sound ${asset}, ${played}, is ${named ? "a file outside the channel" : "no file of the timeline"}` });
      continue;
    }
    const { kind, name } = source;
    const say = (code: string, why: string) => problems.push({ code, path: name, severity: "error", message: `${kind === "path" ? name : `the channel's ${name}`}, ${played}, ${why}` });
    const { file, refused } = (kind === "path" ? unitFile : projectFile)(root, ref, name);
    if (refused) { say("outside", `is ${refused}`); continue; }
    try {
      if (!statSync(file).isFile()) { say("missing", "is a folder, a pipe or a device, and no file"); continue; }
      const hash = await hashAsItReads(file);
      if (hash !== named.hash) { say("changed", "is not the file the timeline names: it changed since"); continue; }
      sources.set(asset, source);
      Object.defineProperty(hashes[kind], name, { value: hash, enumerable: true, configurable: true, writable: true });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      say(code === "ENOENT" ? "missing" : "unreadable", code === "ENOENT" ? "is not there" : `cannot be read (${code ?? "it was refused"})`);
    }
  }
  if (problems.length > 0) {
    throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${problems.length} of the sound(s) its timeline plays cannot be: ${problems.map(({ message }) => message).slice(0, 5).join("; ")}${problems.length > 5 ? `; and ${problems.length - 5} more` : ""}. Nothing was written. Put the files back, or build the timeline again`, "sounds-not-current", problems);
  }
  return { sources, hashes };
}

/** The cut to lay on: the one that is there, or an empty one in the timeline's format. */
function cutToLay(root: string, ref: UnitRef, timeline: EditTimeline, expectedRevision: number | undefined): { cut: CutTimeline; exists: boolean } {
  const { exists } = readCut(root, ref);
  if (!exists) {
    const cut = { ...emptyCut(ref, formatOfTimeline(ref, timeline)), revision: 0 };
    // A track of the timeline is laid for each: none is left empty beside them.
    return { exists, cut: { ...cut, tracks: cut.tracks.filter(({ kind }) => kind === "video") } };
  }
  const cut = cutOrEmpty(root, ref);
  if (expectedRevision !== undefined && expectedRevision !== revisionOf(cut)) {
    throw new FilmError(`the cut of ${unitLabel(ref)} is at revision ${revisionOf(cut)}, not ${expectedRevision}: someone changed it since it was read. Read it again before it is laid`, "revision-conflict");
  }
  if (cut.format.fps !== timeline.fps) {
    throw new FilmError(`the cut of ${unitLabel(ref)} has ${cut.format.fps} frames a second and its episode's timeline ${timeline.fps}: every clip would be at another place. Nothing was written. Take the cut away, and it is laid anew in the timeline's format`, "format-differs");
  }
  return { cut, exists };
}

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/**
 * Lay the cut of a series' episode from its sections, rendered, and from the
 * sounds of its compiled timeline.
 *
 * Refused with nothing written: `no-sections` when the episode has no timeline
 * or it cannot be compiled, `sections-not-current` and `sounds-not-current`
 * with each by its name in `problems`, `cut-exists` for a cut with clips on a
 * track that is laid, unless `replace`, `locked` when a person locked such a
 * track or a clip of it, `format-differs`, and `bad-input` for what only a
 * film's assemble takes. With `replace` the picture track and the timeline's
 * sound tracks are laid again; every other track, the markers and the master
 * stay. One step of the cut's history, by `askedBy`.
 */
export async function assembleEpisodeCut(root: string, ref: UnitRef, options: EpisodeAssembleOptions = {}): Promise<EpisodeAssembled> {
  const dir = existingCutUnitDir(root, ref);
  const films = (["transition", "media", "in", "seconds"] as const).filter((field) => options[field] !== undefined);
  if (films.length > 0) {
    throw new FilmError(`${films.join(", ")}: an episode's cut is laid from its sections and its sounds, at the places its timeline has them, and takes none of a film's. Nothing was written`, "bad-input",
      films.map((field) => ({ code: "not-an-episodes", path: `$.${field}`, message: `${field} is of a film's unit`, severity: "error" as const })));
  }
  refuseUnreadable(ref, dir);
  const { answer, timeline, rebuilt, warnings } = await standing(dir, { episodeRef: ref });
  const places = [dir, realpathSync(dir), root, realpathSync(root)];
  if (!timeline) {
    const none = !existsSync(join(dir, EDIT_TIMELINE_PATH)) && !existsSync(join(dir, EPISODE_SPEC_PATH));
    const why = answer.problems.map(({ message }) => plain(message, places)).slice(0, 5).join("; ");
    throw new FilmError(none
      ? `the cut of ${unitLabel(ref)} was not laid: the episode has no timeline (${EDIT_TIMELINE_PATH}) and none can be built yet: ${why}. Nothing was written`
      : `the cut of ${unitLabel(ref)} was not laid: the episode's timeline cannot be compiled as it is: ${why}. Nothing was written`, "no-sections",
    answer.problems.map(({ code, message, path }) => ({ code, message: plain(message, places), path: path ? plain(path, places) : "$", severity: "error" as const })));
  }
  refuseSections(ref, answer.sections);
  const sounds = soundsOf(timeline);
  const { sources, hashes } = await soundFiles(root, ref, timeline, sounds.tracks);

  // From here to the write nothing is waited for but the cut's lock, and a cut written meanwhile is another revision.
  const { cut, exists } = cutToLay(root, ref, timeline, options.expectedRevision);
  const picture = pictureTrack(cut);
  // The timeline's own id, unless a picture track has it.
  const pictures = new Set(cut.tracks.filter(({ kind }) => kind === "video").map(({ id }) => id));
  const ids = new Map<string, string>();
  for (const { id } of sounds.tracks) ids.set(id, freeId(id, pictures));
  const there = new Map(cut.tracks.filter(({ kind }) => kind === "audio").map((track) => [track.id, track]));
  const laying = [picture, ...sounds.tracks.flatMap(({ id }) => there.get(ids.get(id)!) ?? [])];
  const locked = laying.filter((track) => track.locked || track.clips.some((clip) => clip.locked));
  if (locked.length > 0) throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${locked.map(({ id, locked: whole }) => `the track ${id} ${whole ? "is" : "has a clip that is"}`).join(", and ")} locked by a person, and would be replaced`, "locked");
  const clips = laying.reduce((sum, track) => sum + track.clips.length, 0);
  if (clips > 0 && !options.replace) throw new FilmError(`${unitLabel(ref)} already has a cut with ${count(clips, "clip")} on the tracks that would be laid: edit it, or assemble again with replace`, "cut-exists");

  const others = cut.tracks.filter((track) => !laying.includes(track));
  const taken = new Set(others.flatMap((track) => track.clips.map(({ id }) => id)));
  const chapters = new Map((timeline.sections ?? []).map(({ id, chapter }) => [id, chapter]));
  picture.clips = answer.sections.map(({ id, from, duration, file }): CutClip => {
    const chapter = chapters.get(id);
    hashes.path[file!.path] = file!.hash;
    return {
      id: freeId(id, taken), ...(chapter ? { label: `${chapter.number === undefined ? "" : `${chapter.number}. `}${chapter.title}`.slice(0, 160) } : {}),
      source: { path: file!.path }, at: from!, duration: duration!,
    };
  });
  const own: string[] = [];
  for (const { id, name, muted, duck, clips: items } of sounds.tracks) {
    const as = ids.get(id)!;
    let track = there.get(as);
    if (!track) {
      track = { id: as, kind: "audio", ...(name ? { name: name.slice(0, 80) } : {}), clips: [] } satisfies CutTrack;
      cut.tracks.push(track);
    } else if (track.gain !== undefined || (track.effects?.length ?? 0) > 0) own.push(as);
    if (muted) track.muted = true; else delete track.muted;
    if (duck) track.duck = { ...duck, under: duck.under.map((under) => ids.get(under)!) }; else delete track.duck;
    track.clips = items.map(({ asset, id: item, ...rest }): CutClip => {
      const { kind, name: file } = sources.get(asset)!;
      return { id: freeId(item, taken), source: { [kind]: file }, ...rest };
    });
  }

  const notes = [
    `picture: ${count(answer.sections.length, "section")}, ${(timeline.durationInFrames / timeline.fps).toFixed(2)} s, on ${picture.id}`,
    ...sounds.tracks.map(({ id, clips: items, muted }) => `sound: ${ids.get(id)}, ${count(items.length, "clip")}${muted ? ", muted" : ""}`),
  ];
  if (rebuilt !== null) notes.push(`laid from the timeline a render would build now, not from a stored one: ${plain(rebuilt, places)}`);
  notes.push(...warnings.map((warning) => plain(warning, places)));
  if (sounds.tracks.length === 0) notes.push("the episode's timeline has no sound track: the cut is silent but for what is on its other tracks");
  if (own.length > 0) notes.push(`${own.join(", ")}: the level and the effects the track had in the cut stay, and are not the timeline's`);
  const stay = others.filter((track) => track.clips.length > 0);
  if (stay.length > 0) notes.push(`${stay.map(({ id }) => id).join(", ")}: not of the timeline, left as ${stay.length === 1 ? "it was" : "they were"}. A voice or a music laid there by hand is now heard twice: remove it, or mute it`);
  if ((cut.markers?.length ?? 0) > 0) notes.push(`${count(cut.markers!.length, "marker")}: left where they were`);
  const { width, height } = timeline.resolution;
  if (cut.format.width !== width || cut.format.height !== height) notes.push(`the cut is ${cut.format.width}×${cut.format.height}, as it was, and the sections ${width}×${height}: they are fitted to it`);
  const { integrated, truePeak } = timeline.profile.loudness;
  const now = cut.master?.loudness ?? episodeLoudness(root, ref);
  if (cut.master && Object.keys(cut.master).length > 0) notes.push(`the master is as it was${now.integrated !== integrated || now.truePeak !== truePeak ? `, at ${now.integrated} LUFS and ${now.truePeak} dBTP, not the timeline's ${integrated} and ${truePeak}` : ""}`);
  if (!cut.master?.loudness && (now.integrated !== integrated || now.truePeak !== truePeak)) {
    cut.master = { ...cut.master, loudness: { integrated, truePeak } };
    notes.push(`the master's loudness is set to the timeline's, ${integrated} LUFS and ${truePeak} dBTP: the episode's stored timeline says another, or there is none`);
  }
  keepSources(ref, cut, hashes);

  const { askedBy, historyNotKept } = options;
  const written = await whenCutIsFree(root, () => writeCut(root, ref, cut, {
    // One that is not there is at 0, or at the revision recorded of it: the asker's word, which the store holds it to.
    expectedRevision: exists ? revisionOf(cut) : options.expectedRevision ?? 0, by: "assemble", ...(askedBy ? { askedBy } : {}), ...(historyNotKept ? { historyNotKept } : {}),
  }));
  const frames = cutDuration(written);
  return {
    cut: written, notes, frames, seconds: frames / written.format.fps,
    notLaid: [...restNotLaid(timeline, answer.sections.flatMap(({ ownSound }) => ownSound.map(({ item }) => item))), ...sounds.notLaid],
  };
}

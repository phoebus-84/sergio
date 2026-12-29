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
import { isDeepStrictEqual } from "node:util";
import type { EditTimeline } from "@av/remotion-composer";
import { cutDuration, emptyCut, type CutClip, type CutProblem, type CutTimeline, type CutTrack } from "@studio/contracts/src/cut-timeline.mjs";
import { EPISODES_CONTAINER, EPISODE_SPEC_PATH, SERIES_CONTAINER } from "@studio/contracts/src/layout.mjs";
import { readCheckedFileSync } from "@studio/contracts/src/read-checked.mjs";
import { SECTIONS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { PINS_DIR } from "@studio/contracts/src/source-pins.mjs";
import {
  FilmError, MOST_MEDIA_BYTES, NotHashed, cutOrEmpty, describeDrift, episodeLoudness, existingCutUnitDir, formatOfTimeline, keepSources, projectFile, readCut, revisionOf, unitFile, unitLabel, whenCutIsFree, writeCut,
  type AssembleOptions, type AssembleResult, type CutSources, type UnitRef,
} from "@studio/film";
import { freeId, restNotLaid, soundsOf, type NotLaid, type SoundTrack } from "./cut-sounds.js";
import { EDIT_TIMELINE_PATH } from "./edit-timeline-builder.js";
import { hashedAsItReads } from "./file-hash.js";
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
function plain(message: string, places: readonly string[], code = ""): string {
  // A schema says first where in the document it is, by an address that looks like a path.
  const [, address, rest] = (/(?:^|:)schema$/.test(code) && /^(\/\S*) (must .*)$/s.exec(message)) || [];
  if (address !== undefined) return `${address} ${plain(rest!, places)}`;
  const outside = "a file outside the episode";
  return places.reduce((text, place) => text.replaceAll(`${place}${sep}`, "").replaceAll(place, "the episode"), message)
    // In brackets it only says where; in quotes it has its spaces; bare, it ends at the first. The last three: a URL of a file, a drive or a share, a path from the root.
    .replace(/ \((?:\/|[A-Za-z]:[\\/]|\\\\)[^)]*\)/g, "")
    .replace(/(['"`])(?:file:\/\/|\/|[A-Za-z]:[\\/]|\\\\)[^'"`]*\1/g, outside)
    .replace(/file:\/\/[^\s'"`(),;]+/g, outside)
    .replace(/(?<!\w)(?:[A-Za-z]:[\\/]|\\\\)[^\s'"`(),;:]+/g, outside)
    .replace(/(?<![\w.~\-/\\<])\/(?!\d+(?![\w./]))[^\s'"`(),;:/][^\s'"`(),;:]*/g, outside);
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
function refuseSections(ref: UnitRef, sections: readonly SectionStatus[], places: readonly string[]): void {
  const not = sections.filter(({ state }) => state !== "current");
  if (not.length === 0) return;
  const problems: CutProblem[] = not.map(({ id, state, rendering, reasons }) => ({
    code: state, path: `${SECTIONS_DIR}/${id}.mp4`, severity: "error",
    message: `${id} is ${state}${rendering ? ", and is being rendered now" : ""}${reasons.length > 0 ? `: ${reasons.map(({ message }) => plain(message, places)).join("; ")}` : ""}`,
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

interface Sounds { sources: Map<string, { kind: keyof CutSources; name: string }>; files: CutSources }

/** Each file the sound tracks play, as the cut names it, held to the hash the timeline has of it. */
async function soundFiles(root: string, ref: UnitRef, timeline: EditTimeline, tracks: readonly SoundTrack[]): Promise<Sounds> {
  const sources: Sounds["sources"] = new Map();
  const files: CutSources = { path: {}, project: {} };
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
      const { hash, bytes } = await hashedAsItReads(file, { maxBytes: MOST_MEDIA_BYTES });
      if (hash !== named.hash) { say("changed", "is not the file the timeline names: it changed since"); continue; }
      sources.set(asset, source);
      Object.defineProperty(files[kind], name, { value: { hash, bytes }, enumerable: true, configurable: true, writable: true });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (error instanceof NotHashed && error.code === "NOT_A_REGULAR_FILE") say("missing", "is a folder, a pipe or a device, and no file");
      else if (error instanceof NotHashed && error.code === "FILE_TOO_LARGE") say("too-large", `is ${(error.bytes! / 1024 ** 3).toFixed(1)} GiB, over the ${MOST_MEDIA_BYTES / 1024 ** 3} GiB that are read of a sound`);
      else if (error instanceof NotHashed) say("changed", "was written while it was read: ask again once it is whole");
      else say(code === "ENOENT" ? "missing" : "unreadable", code === "ENOENT" ? "is not there" : `cannot be read (${code ?? "it was refused"})`);
    }
  }
  if (problems.length > 0) {
    throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${problems.length} of the sound(s) its timeline plays cannot be: ${problems.map(({ message }) => message).slice(0, 5).join("; ")}${problems.length > 5 ? `; and ${problems.length - 5} more` : ""}. Nothing was written. Put the files back, or build the timeline again`, "sounds-not-current", problems);
  }
  return { sources, files };
}

/** The cut to lay on: the one that is there, or an empty one in the timeline's format. */
function cutToLay(root: string, ref: UnitRef, timeline: EditTimeline, expectedRevision: number | undefined): { cut: CutTimeline; exists: boolean } {
  const { exists, outside } = readCut(root, ref);
  // The store refuses it too, once everything is made.
  if (outside?.held) throw new FilmError(describeDrift(unitLabel(ref), outside), "outside-change");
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

/** A track for the picture itself, and no overlay. */
const isPicture = (track: CutTrack): boolean => track.kind === "video" && (track.role ?? "picture") === "picture";
const sectionClips = (track: CutTrack): number => track.clips.filter(({ source }) => source.path?.startsWith(`${SECTIONS_DIR}/`)).length;

/** The track that the sections are laid on: of the picture tracks the one that has the most of them, the first of those with as many, so the first where none has any. One is made in a cut of overlays alone. */
function sectionsTrack(cut: CutTimeline): CutTrack {
  const pictures = cut.tracks.filter(isPicture);
  if (pictures.length > 0) return pictures.reduce((most, track) => (sectionClips(track) > sectionClips(most) ? track : most));
  const made: CutTrack = { id: freeId("v1", new Set(cut.tracks.map(({ id }) => id))), kind: "video", name: "Picture", role: "picture", clips: [] };
  cut.tracks.unshift(made);
  return made;
}

/** The cut to lay on, and which of its tracks are laid: refused when it may not be. Asked before any file is read, and again before the write. */
function tracksToLay(root: string, ref: UnitRef, timeline: EditTimeline, sounds: readonly SoundTrack[], { expectedRevision, replace }: EpisodeAssembleOptions) {
  const { cut, exists } = cutToLay(root, ref, timeline, expectedRevision);
  const picture = sectionsTrack(cut);
  // The timeline's own id, unless a picture track has it.
  const pictures = new Set(cut.tracks.filter(({ kind }) => kind === "video").map(({ id }) => id));
  const ids = new Map<string, string>();
  for (const { id } of sounds) ids.set(id, freeId(id, pictures));
  const there = new Map(cut.tracks.filter(({ kind }) => kind === "audio").map((track) => [track.id, track]));
  // A picture track that has sections and is locked is refused, though another has more: which of them is the cut's is then the person's to say.
  const cited = cut.tracks.filter((track) => track !== picture && track.locked && isPicture(track) && sectionClips(track) > 0);
  const laying = [picture, ...sounds.flatMap(({ id }) => there.get(ids.get(id)!) ?? [])];
  const locked = [
    ...laying.filter((track) => track.locked || track.clips.some((clip) => clip.locked))
      .map(({ id, locked: whole }) => `the track ${id} ${whole ? "is" : "has a clip that is"} locked by a person, and would be replaced`),
    ...cited.map(({ id }) => `the track ${id} has sections too, and is locked by a person: which of them is the cut's is theirs to say. Unlock it, or make it an overlay`),
  ];
  if (locked.length > 0) throw new FilmError(`the cut of ${unitLabel(ref)} was not laid: ${locked.join("; ")}`, "locked");
  const clips = laying.reduce((sum, track) => sum + track.clips.length, 0);
  if (clips > 0 && !replace) throw new FilmError(`${unitLabel(ref)} already has a cut with ${count(clips, "clip")} on the tracks that would be laid: edit it, or assemble again with replace`, "cut-exists");
  return { cut, exists, picture, ids, there, others: cut.tracks.filter((track) => !laying.includes(track)) };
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
  const { answer, timeline, rebuilt, warnings } = await standing(dir, { episodeRef: ref, onlyCurrent: true, told: (now) => { tracksToLay(root, ref, now, soundsOf(now).tracks, options); } });
  const places = [dir, realpathSync(dir), root, realpathSync(root)];
  if (!timeline) {
    const none = !existsSync(join(dir, EDIT_TIMELINE_PATH)) && !existsSync(join(dir, EPISODE_SPEC_PATH));
    const why = answer.problems.map(({ message, code }) => plain(message, places, code)).slice(0, 5).join("; ");
    throw new FilmError(none
      ? `the cut of ${unitLabel(ref)} was not laid: the episode has no timeline (${EDIT_TIMELINE_PATH}) and none can be built yet: ${why}. Nothing was written`
      : `the cut of ${unitLabel(ref)} was not laid: the episode's timeline cannot be compiled as it is: ${why}. Nothing was written`, "no-sections",
    answer.problems.map(({ code, message, path }) => ({ code, message: plain(message, places, code), path: path ? plain(path, places) : "$", severity: "error" as const })));
  }
  refuseSections(ref, answer.sections, places);
  const sounds = soundsOf(timeline);
  const { sources, files } = await soundFiles(root, ref, timeline, sounds.tracks);

  // From here to the write nothing is waited for but the cut's lock, and a cut written meanwhile is another revision.
  const { cut, exists, picture, ids, there, others } = tracksToLay(root, ref, timeline, sounds.tracks, options);
  const taken = new Set(others.flatMap((track) => track.clips.map(({ id }) => id)));
  const chapters = new Map((timeline.sections ?? []).map(({ id, chapter }) => [id, chapter]));
  picture.clips = answer.sections.map(({ id, from, duration, file }): CutClip => {
    const chapter = chapters.get(id);
    files.path[file!.path] = { hash: file!.hash, bytes: file!.bytes };
    return {
      id: freeId(id, taken), ...(chapter ? { label: `${chapter.number === undefined ? "" : `${chapter.number}. `}${chapter.title}`.slice(0, 160) } : {}),
      source: { path: file!.path }, at: from!, duration: duration!,
    };
  });
  const own: string[] = [];
  const putBack: string[] = [];
  for (const { id, name, muted, duck, clips: items } of sounds.tracks) {
    const as = ids.get(id)!;
    let track = there.get(as);
    if (!track) {
      track = { id: as, kind: "audio", ...(name ? { name: name.slice(0, 80) } : {}), clips: [] } satisfies CutTrack;
      cut.tracks.push(track);
    } else if (track.gain !== undefined || (track.effects?.length ?? 0) > 0) own.push(as);
    const under = duck && { ...duck, under: duck.under.map((one) => ids.get(one)!) };
    if (there.has(as)) {
      const said = [
        ...((track.muted ?? false) === muted ? [] : [muted ? "muted" : "not muted"]),
        ...(isDeepStrictEqual(track.duck ?? null, under) ? [] : [under ? `it goes down under ${under.under.join(", ")}` : "it goes down under no track"]),
      ];
      if (said.length > 0) putBack.push(`${as}: put back as the timeline has it: ${said.join(", and ")}`);
    }
    if (muted) track.muted = true; else delete track.muted;
    if (under) track.duck = under; else delete track.duck;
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
  notes.push(...putBack);
  const seen = others.filter((track) => track.kind === "video" && track.clips.length > 0);
  if (seen.length > 0) notes.push(...seen.map((track) => `${track.id}: ${isPicture(track) ? "a picture track" : "an overlay"} ${sectionClips(track) > 0 ? "that shows sections too" : "that shows no section"}, left as it was: what it shows is over or under the sections, by its place among the tracks`));
  const stay = others.filter((track) => track.kind === "audio" && track.clips.length > 0);
  if (stay.length > 0) notes.push(`${stay.map(({ id }) => id).join(", ")}: not of the timeline, left as ${stay.length === 1 ? "it was" : "they were"}. A voice or a music laid there by hand is now heard twice: remove it, or mute it`);
  if ((cut.markers?.length ?? 0) > 0) notes.push(`${count(cut.markers!.length, "marker")}: left where they were`);
  const { width, height } = timeline.resolution;
  if (cut.format.width !== width || cut.format.height !== height) notes.push(`the cut is ${cut.format.width}×${cut.format.height}, as it was, and the sections ${width}×${height}: they are fitted to it`);
  const { integrated, truePeak } = timeline.profile.loudness;
  const now = cut.master?.loudness ?? episodeLoudness(root, ref);
  const another = now.integrated !== integrated || now.truePeak !== truePeak;
  const mastered = cut.master !== undefined && Object.keys(cut.master).length > 0;
  if (!cut.master?.loudness && another) {
    cut.master = { ...cut.master, loudness: { integrated, truePeak } };
    notes.push(`the master's loudness is set to the timeline's, ${integrated} LUFS and ${truePeak} dBTP: the episode's stored timeline says another, or there is none${mastered ? "; the rest of the master is as it was" : ""}`);
  } else if (mastered) notes.push(`the master is as it was${another ? `, at ${now.integrated} LUFS and ${now.truePeak} dBTP, not the timeline's ${integrated} and ${truePeak}` : ""}`);
  keepSources(ref, cut, files);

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

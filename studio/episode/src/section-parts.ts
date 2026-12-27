// ---------------------------------------------------------------------------
// The parts of an episode, and what each is made from (ADR-0117)
// ---------------------------------------------------------------------------
// Which stretch of a timeline is which part, and what decides that part's
// picture: compared with what its file's record says, it tells whether the file
// still is what would be drawn, and why not. Reads no file.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { kitLockHash, resolveKit, type EditTimeline, type KitVersion } from "@av/remotion-composer";
import { soundLayers, visualLayers } from "@av/remotion-composer/layers";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import { guardedName } from "@studio/contracts/src/engine-records.mjs";

/** A stretch of the episode with a name: every frame is in exactly one. */
export interface Part {
  id: string;
  title: string | null;
  from: number;
  duration: number;
  /** Why no file can have its name, in words: it is neither looked for nor rendered, and the others are. */
  refused?: string;
}

/** The longest name of a part: with what the engine adds to it for a record, a kept version or a file being written, a disk still takes it (255). */
export const MOST_NAME = 128;
const shown = (id: string) => (id.length > 60 ? `${id.slice(0, 40)}…` : id);

/** The timeline's sections in order, and the frames that are in none, named after the section beside them; one part, `whole`, of a timeline with no sections. */
export function partsOf(timeline: Pick<EditTimeline, "sections" | "durationInFrames">): Part[] {
  const sections = [...(timeline.sections ?? [])].sort((a, b) => a.from - b.from);
  const total = timeline.durationInFrames;
  if (sections.length === 0) return [{ id: "whole", title: null, from: 0, duration: total }];
  const parts: Part[] = [];
  /** What each part is, as a person would name it. */
  const called: string[] = [];
  let at = 0;
  for (const { id, from, duration, chapter } of sections) {
    if (from > at) {
      parts.push({ id: `before-${id}`, title: null, from: at, duration: from - at });
      called.push(`the frames before the section "${shown(id)}"`);
    }
    parts.push({ id, title: chapter?.title ?? null, from, duration });
    called.push(`the section "${shown(id)}"`);
    at = from + duration;
  }
  if (at < total) {
    parts.push({ id: `after-${sections.at(-1)!.id}`, title: null, from: at, duration: total - at });
    called.push(`the frames after the section "${shown(sections.at(-1)!.id)}"`);
  }
  const names = parts.map(({ id }) => guardedName(id));
  return parts.map((part, i) => {
    if (part.id.length > MOST_NAME) return { ...part, refused: `its name has ${part.id.length} characters, and a file's here has ${MOST_NAME} at most: give the section a shorter id` };
    const other = names.findIndex((name, j) => j !== i && name === names[i]);
    return other < 0 ? part : { ...part, refused: `${called[i]} and ${called[other]} would have one file, "${shown(part.id)}.mp4", on a disk that does not tell capitals apart: give one of the sections another id` };
  });
}

export interface UsedFile { path: string; hash: string }

/** What a part's picture is made from, part by part. */
export interface MadeFrom {
  /** Of the picture: its size, its frames a second, its safe zone. */
  format: { profile: string; width: number; height: number; fps: number; safeZone: unknown };
  frames: number;
  /** What is drawn, in drawing order: each item's place from the part's start, its kit and what it is given, as one hash. */
  items: { kit: string; from: number; duration: number; hash: string }[];
  /** The files the items name, in the order they name them. */
  media: UsedFile[];
  /** The narration heard under the part: it is in no frame, and the picture was timed to it. */
  narration: (UsedFile & { from: number; duration: number; trimStart: number })[];
  /** Each kit by its version, with the hash of its code; null for one no lock knows. */
  kits: Record<string, string | null>;
  /** The code that draws. */
  engine: string;
}

/** Where a timeline comes from: only to say in words why a part changed. */
export interface MadeUnder {
  spec: string | null;
  template: string | null;
}

export interface PartInputs {
  /** The library kits, loaded, and the hash of each one's sealed code. */
  kits: readonly KitVersion[];
  kitHashes: ReadonlyMap<string, string>;
  engine: string;
}

const hashOf = (value: unknown) => `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;

/** The sounds a compiler is offered that are no narration (series-compile.ts): effects and music. Any other sound is taken for narration. */
const NO_NARRATION = /^(?:sound|theme)-|^source-.+-sound-/;

/** `value` with each asset it names by its number among `files`, where it is put when it is not there yet. */
function numbered(value: unknown, timeline: EditTimeline, files: Map<string, number>): unknown {
  if (Array.isArray(value)) return value.map((each) => numbered(each, timeline, files));
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const id = (value as { $asset?: unknown }).$asset;
  if (entries.length === 1 && typeof id === "string" && Object.hasOwn(timeline.assets, id)) {
    if (!files.has(id)) files.set(id, files.size);
    return { $asset: files.get(id), kind: timeline.assets[id]!.kind };
  }
  return Object.fromEntries(entries.map(([key, each]) => [key, numbered(each, timeline, files)]));
}

/** What the picture of `part` is made from. Its place in the episode, and the names of its items, are not of it. */
export function madeFrom(timeline: EditTimeline, part: Part, { kits, kitHashes, engine }: PartInputs): MadeFrom {
  const end = part.from + part.duration;
  const under = (item: { from: number; duration: number }) => item.from < end && item.from + item.duration > part.from;
  const files = new Map<string, number>();
  const used: MadeFrom["kits"] = {};
  const items = visualLayers(timeline).map(({ item }) => item).filter(under).map((item) => {
    const { name, version } = item.kit;
    const kit = `${name}@${version}`;
    used[kit] = kitLockHash(name, version) ?? kitHashes.get(kit) ?? null;
    // A kit whose item spans the episode says what a stretch of it reads: the rest is other parts'.
    const read = resolveKit(name, version, kits)?.segmentProps?.(item.props, {
      from: Math.max(part.from, item.from) - item.from, to: Math.min(end, item.from + item.duration) - 1 - item.from, fps: timeline.fps,
    });
    const drawn = numbered(read === undefined ? { props: item.props } : { read }, timeline, files);
    const { transitionIn, transitionOut } = item;
    return { kit, from: item.from - part.from, duration: item.duration, hash: hashOf({ drawn, transitionIn: transitionIn ?? null, transitionOut: transitionOut ?? null }) };
  });
  const fileOf = (id: string): UsedFile => ({ path: timeline.assets[id]!.path, hash: timeline.assets[id]!.hash });
  const narration = timeline.tracks.filter((track) => track.type === "audio").flatMap((track) => track.items)
    .flatMap((item) => ("asset" in item && under(item) && !NO_NARRATION.test(item.asset) && Object.hasOwn(timeline.assets, item.asset)
      ? [{ ...fileOf(item.asset), from: item.from - part.from, duration: item.duration, trimStart: item.trimStart ?? 0 }] : []))
    .sort((a, b) => a.from - b.from || a.path.localeCompare(b.path));
  const { profile, resolution, fps } = timeline;
  return {
    format: { profile: profile.id, width: resolution.width, height: resolution.height, fps, safeZone: profile.safeZone },
    frames: part.duration, items, media: [...files.keys()].map(fileOf), narration, kits: used, engine,
  };
}

/** The items under a part whose kit plays a sound of its own, which is in no file and on no track. */
export function ownSound(timeline: EditTimeline, part: Part, kits: readonly KitVersion[]): { item: string; kit: string }[] {
  return soundLayers(timeline, (name, version) => resolveKit(name, version, kits))
    .map(({ item }) => item).filter((item) => item.from < part.from + part.duration && item.from + item.duration > part.from)
    .map((item) => ({ item: item.id, kit: `${item.kit.name}@${item.kit.version}` }));
}

export type SectionReasonCode =
  | "not-rendered" | "spec" | "style" | "picture" | "narration" | "kit" | "format" | "engine"
  | "name" | "file" | "record" | "timeline" | "interrupted" | "error";
export interface SectionReason { code: SectionReasonCode; message: string }

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const some = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");

/** Why a part's file is no longer what would be drawn: none when it is. */
export function whyStale(then: MadeFrom, now: MadeFrom, thenUnder: MadeUnder, nowUnder: MadeUnder): SectionReason[] {
  const reasons: SectionReason[] = [];
  const heard = (from: MadeFrom) => from.narration.map(({ path: _path, ...rest }) => rest);
  const narration = !same(heard(then), heard(now));
  const items = !same(then.items, now.items) || then.frames !== now.frames;
  const restyled = thenUnder.template !== nowUnder.template;
  const respecified = thenUnder.spec !== nowUnder.spec;
  if (items && restyled) {
    reasons.push({ code: "style", message: `the series' style is ${nowUnder.template ?? "none"} now, not ${thenUnder.template ?? "none"}, and draws this section otherwise` });
  }
  if (items && (respecified || (!restyled && !narration))) {
    reasons.push({ code: "spec", message: then.frames === now.frames ? "what is shown in this section changed" : `what is shown in this section changed: it lasts ${now.frames} frames now, not ${then.frames}` });
  }
  if (narration) {
    const before = new Set(then.narration.map((take) => take.hash));
    const changed = now.narration.filter((take) => !before.has(take.hash)).map((take) => take.path);
    reasons.push({ code: "narration", message: changed.length > 0 ? `the narration under it was made again: ${some(changed)}` : "the narration under it was moved, cut or taken away" });
  }
  if (!same(then.media.map((file) => file.hash), now.media.map((file) => file.hash))) {
    const before = new Set(then.media.map((file) => file.hash));
    const changed = now.media.filter((file) => !before.has(file.hash)).map((file) => file.path);
    if (changed.length > 0 || !items) reasons.push({ code: "picture", message: changed.length > 0 ? `another picture or clip is under it: ${some(changed)}` : "its pictures are used in another way" });
  }
  const kits = Object.keys(now.kits).filter((kit) => Object.hasOwn(then.kits, kit) && then.kits[kit] !== now.kits[kit]);
  if (kits.length > 0) reasons.push({ code: "kit", message: `the code of ${some(kits)} changed` });
  if (!same(then.format, now.format)) reasons.push({ code: "format", message: `the picture is ${now.format.width}×${now.format.height} at ${now.format.fps} frames a second (${now.format.profile}) now` });
  if (then.engine !== now.engine) reasons.push({ code: "engine", message: "the code of Sergio that draws changed since: an update" });
  // Compared whole at the end: nothing that differs goes unsaid.
  const compared = (from: MadeFrom) => ({ ...from, media: from.media.map((file) => file.hash), narration: heard(from) });
  if (reasons.length === 0 && !same(compared(then), compared(now))) reasons.push({ code: "spec", message: "what is shown in this section changed" });
  return reasons;
}

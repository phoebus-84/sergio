// ---------------------------------------------------------------------------
// The sound of an edit timeline, in the words of a cut
// ---------------------------------------------------------------------------
// Each sound track of the timeline is a sound track of the cut. A level is a
// factor in one and decibels in the other; a start in its file is frames in one
// and seconds in the other. What the cut has no words for is said (`notLaid`),
// each time and with the items it is of. Reads no file.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import type { EditTimeline } from "@av/remotion-composer";
import type { CutClip, CutDuck } from "@studio/contracts/src/cut-timeline.mjs";

export type NotLaidCode = "own-sound" | "fade-curve" | "duck-curve" | "loudness-range" | "level-limited" | "in-picture" | "loop";

/** Something the timeline says and the cut laid from it does not, or not the same. */
export interface NotLaid {
  code: NotLaidCode;
  /** In a sentence a person reads. */
  message: string;
  /** The items, or the tracks, of the timeline it is of, by their ids. */
  items?: string[];
}

/** A sound track of the timeline, as the cut has it but for its files. */
export interface SoundTrack {
  /** Its id in the timeline. */
  id: string;
  name?: string;
  muted: boolean;
  /** `under`: ids of the timeline. */
  duck: CutDuck | null;
  clips: (Omit<CutClip, "source"> & { asset: string })[];
}

/** What a cut takes (cut-timeline.schema.json). */
const LEAST_GAIN = -96;
const MOST_GAIN = 24;
const LEAST_DUCK = -60;
const MOST_RAMP = 10;
/** The longest id of a cut: a section's may have 128, and a track's or an item's of a timeline has no end. */
export const MOST_ID = 80;

/**
 * An id of the timeline as one of the cut: itself when a cut can have it, else
 * its first 63 characters and 16 of the hash of the whole, so that two long
 * ones that begin alike stay two, and the same one is the same each time.
 */
export const cutId = (id: string): string => (id.length <= MOST_ID ? id : `${id.slice(0, 63)}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`);

/** `cutId`, or with a number after it when `taken` has that one: `taken` has the answer from then on. */
export function freeId(id: string, taken: Set<string>): string {
  let free = cutId(id);
  for (let k = 2; taken.has(free); k += 1) free = cutId(`${id}-${k}`);
  taken.add(free);
  return free;
}

const rounded = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const decibels = (factor: number) => rounded(20 * Math.log10(factor), 4);

/** The sound tracks of the timeline, in order, and what of them the cut cannot say. */
export function soundsOf(timeline: EditTimeline): { tracks: SoundTrack[]; notLaid: NotLaid[] } {
  const [faded, ducked, limited, silent, crossing] = [[], [], [], [], []] as string[][] as [string[], string[], string[], string[], string[]];
  const within = (value: number, least: number, most: number, of: string): number => {
    if (value >= least && value <= most) return value;
    if (!limited.includes(of)) limited.push(of);
    return Math.min(most, Math.max(least, value));
  };
  const tracks = timeline.tracks.filter((track) => track.type === "audio").map((track): SoundTrack => {
    const { duck } = track;
    if (duck && duck.gain < 1 && !track.muted && (duck.attack || duck.release)) ducked.push(track.id);
    return {
      id: track.id, ...(track.name ? { name: track.name } : {}), muted: track.muted === true,
      duck: duck ? {
        under: [...duck.under], gain: within(decibels(duck.gain), LEAST_DUCK, 0, track.id),
        // Said when there is none too: a cut that says nothing has ramps of its own.
        attack: within(rounded((duck.attack ?? 0) / timeline.fps, 6), 0, MOST_RAMP, track.id),
        release: within(rounded((duck.release ?? 0) / timeline.fps, 6), 0, MOST_RAMP, track.id),
      } : null,
      clips: track.items.flatMap((item) => {
        if (!("asset" in item)) return [];
        if (item.gain === 0) silent.push(item.id);
        const gain = item.gain === 0 ? LEAST_GAIN : within(decibels(item.gain ?? 1), LEAST_GAIN, MOST_GAIN, item.id);
        // As a render plays it: the longer of a fade and a transition.
        let fadeIn = Math.max(item.fadeIn ?? 0, item.transitionIn?.duration ?? 0);
        let fadeOut = Math.max(item.fadeOut ?? 0, item.transitionOut?.duration ?? 0);
        if (fadeIn + fadeOut > 0 && !track.muted) faded.push(item.id);
        if (fadeIn + fadeOut > item.duration) {
          crossing.push(item.id);
          fadeIn = Math.floor((fadeIn / (fadeIn + fadeOut)) * item.duration);
          fadeOut = item.duration - fadeIn;
        }
        const start = rounded((item.trimStart ?? 0) / timeline.fps, 6);
        return [{
          id: item.id, asset: item.asset, at: item.from, duration: item.duration, ...(start > 0 ? { in: start } : {}),
          ...(gain !== 0 ? { gain } : {}), ...(fadeIn > 0 ? { fadeIn } : {}), ...(fadeOut > 0 ? { fadeOut } : {}),
        }];
      }).sort((a, b) => a.at - b.at),
    };
  });
  const notLaid: NotLaid[] = [];
  if (faded.length > 0) notLaid.push({ code: "fade-curve", items: faded, message: "these sounds fade over the same frames by another curve: the pipeline's level falls in a straight line, and the cut's is louder in the middle of a fade" });
  if (ducked.length > 0) notLaid.push({ code: "duck-curve", items: ducked, message: "these tracks go down under the others by as much and in the same time, by another curve; and between two sounds closer than its two ramps a cut stays down, where the pipeline comes part of the way up" });
  if (limited.length > 0) notLaid.push({ code: "level-limited", items: limited, message: `the level of these, or the ramp under others, is more than a cut holds, and is laid as near as it can be: ${LEAST_GAIN} to ${MOST_GAIN} dB for a sound, ${LEAST_DUCK} dB and ${MOST_RAMP} seconds for a track that goes down` });
  if (silent.length > 0) notLaid.push({ code: "level-limited", items: silent, message: `these play at no level at all, which has no decibels: they are laid at ${LEAST_GAIN} dB, which is silence` });
  if (crossing.length > 0) notLaid.push({ code: "level-limited", items: crossing, message: "the two fades of these sounds are longer together than the sound: they are laid shorter, so that one ends where the other begins" });
  return { tracks, notLaid };
}

/** Everything else the timeline says and the cut does not. `ownSound`: the items whose kit plays a sound of its own. */
export function restNotLaid(timeline: EditTimeline, ownSound: readonly string[]): NotLaid[] {
  const notLaid: NotLaid[] = [];
  if (ownSound.length > 0) notLaid.push({ code: "own-sound", items: [...new Set(ownSound)], message: "these play a sound of their own in the pipeline's render, which is no file and on no track: it is missing from the cut" });
  if (timeline.tracks.some((track) => track.type === "audio" && !track.muted && track.items.length > 0)) {
    notLaid.push({ code: "loudness-range", message: `the pipeline brings the whole to a loudness range of ${timeline.profile.loudness.range} LU as well as to its level and its peak: a cut is brought to the level and the peak alone` });
  }
  const shown = timeline.tracks.filter((track) => track.type === "visual" && !track.hidden).flatMap((track) => track.items);
  const captions = shown.filter((item) => "kit" in item && item.kit.name === "captions").length;
  const joins = shown.filter((item) => item.transitionIn || item.transitionOut).length;
  if (captions + joins > 0) {
    const what = [...(captions > 0 ? [`${captions} caption${captions > 1 ? "s" : ""}`] : []), ...(joins > 0 ? [`${joins} item${joins > 1 ? "s" : ""} with a transition`] : [])];
    notLaid.push({ code: "in-picture", message: `${what.join(" and ")} are drawn in the sections' files, and are no clips of the cut: they move with the picture. One drawn over a join of two sections is half in each` });
  }
  if (timeline.loop) notLaid.push({ code: "loop", message: "the episode is to end on the frame it begins with, and the pipeline checks that it does: nothing checks it of a cut" });
  return notLaid;
}


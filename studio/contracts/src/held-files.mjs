// ---------------------------------------------------------------------------
// What a level holds that the engine reads, and how long each may be
// ---------------------------------------------------------------------------
// A channel, a series, an episode, a film, a scene and a shot keep these files.
// Anybody may put another thing in the place of one, and a library can come from
// others: so each is read by regular-file.mjs, and up to the length its kind has
// here. What is no regular file, or is longer, cannot be read, and is said so; it
// is never taken for a file that is not there.
//
// This is the one list. A kind that is read and is not here is added here, with
// its length; to raise one, its number is changed here and nowhere else
// (ADR-0139). test/level-files-readers.test.mjs holds the modules to it.
// ---------------------------------------------------------------------------

import { lstatSync } from "node:fs";
import { hashRegularFile, readRegularFile, readRegularFileSync, whyNotRead } from "./regular-file.mjs";

const KiB = 1024;
const MiB = 1024 * KiB;

/** Each kind of file: what it is, where it is kept in its level, and the most bytes it is read for. */
export const HELD_FILES = Object.freeze({
  settings: { what: "a level's settings", at: ["settings.yaml"], most: MiB },
  // The longest list of a well known kind of project is some 20 KiB. Each file listed is held against each line (ADR-0139).
  ignore: { what: "what a listing leaves out", at: [".uiignore"], most: 32 * KiB },
  // One length for who runs it and for who judges by it: what one reads, the other does.
  pipeline: { what: "which pipeline a level declares, and a library's own pipelines", at: ["pipeline.yaml", "pipelines/*.yaml"], most: MiB },
  manifest: { what: "what a level of a film says of itself", at: ["film.yaml", "scene.yaml", "shot.yaml"], most: 4 * MiB },
  style: { what: "a look, its parameters and its brief", at: ["style/", "styles/*/"], most: 4 * MiB },
  template: { what: "a series' template, its texts and its code", at: ["templates/*/*/"], most: 16 * MiB },
  who: { what: "a character, a cast or a place", at: ["characters/*/character.yaml", "cast.yaml", "locations/*/location.yaml"], most: 256 * KiB },
  record: {
    what: "a small record: a reference, a source, a review, a pin, a title, a report, a pointer, a lock",
    at: ["references/*.reference.json", "research/sources/*.json", "reviews/*.json", "source/pins/*.json", "channel.json", "series.json", "episode.json", ".workspace/*.json", "artifacts/*.json", "output/*.json", "footage/catalog.json"],
    most: 8 * MiB,
  },
  spec: { what: "an episode's spec", at: ["episode-spec.json"], most: 8 * MiB },
  assets: { what: "the assets of a level, with their attempts", at: ["assets/manifest.json"], most: 64 * MiB },
  cut: { what: "a cut, its earlier states, and the timeline of a render", at: ["artifacts/cut.json", ".cut/history/*.json", "artifacts/edit-timeline.json"], most: 64 * MiB },
  // A film of a thousand shots, twenty paid steps in each, has some 18 MiB of lines in the one journal it pays from.
  journal: { what: "a level's journal", at: ["journal/events.jsonl"], most: 64 * MiB },
  // A picture, a sound or a film: as long as it is, a piece at a time wherever its bytes are not wanted together.
  media: { what: "a picture, a sound, a film or a model", at: ["assets/", "output/", "footage/", "references/"], most: Infinity },
});

/** The most bytes a file of `kind` is read for. */
export const mostOf = (kind) => HELD_FILES[kind].most;

/** How much of a journal is read for an answer: as much as one may be long. */
export const JOURNAL_LONGEST = mostOf("journal");

/** What the file of `kind` at `file` holds, at once. Throws what readRegularFileSync does. */
export const readHeldSync = (kind, file) => readRegularFileSync(file, { maxBytes: mostOf(kind) });
/** The same, as text. */
export const readHeldTextSync = (kind, file) => readHeldSync(kind, file).toString("utf-8");
/** The same, for code that can wait. */
export const readHeld = (kind, file) => readRegularFile(file, { maxBytes: mostOf(kind) });
/** The same, as text. */
export const readHeldText = async (kind, file) => (await readHeld(kind, file)).toString("utf-8");

/** A file that is there and cannot be read, by the name `shown`: what it says is not known, and it is not taken for none. */
export class HeldUnread extends Error {
  constructor(shown, cause) {
    super(cause === null ? `${shown} is not there` : `${shown} cannot be read: ${whyNotRead(cause)}. A person puts the file right, or takes it away, and the same can be asked again`, { cause });
    this.name = "HeldUnread";
    this.shown = shown;
  }
}

/** Null where nothing is at `file`; where something is, `error` as it is said. A link to nothing is something, and so is a file where a folder of its path would be. */
function unreadAt(file, shown, error) {
  if (error?.code === "ENOENT" && !lstatSync(file, { throwIfNoEntry: false })) return null;
  throw new HeldUnread(shown, error);
}
/** What the file of `kind` at `file` holds, for whoever says what it could not read: null where there is none, and HeldUnread, which calls it `shown`, where there is one that cannot be read. */
export function askHeldSync(kind, file, shown) {
  try {
    return readHeldSync(kind, file);
  } catch (error) {
    return unreadAt(file, shown, error);
  }
}
/** The same, as text. */
export const askHeldTextSync = (kind, file, shown) => askHeldSync(kind, file, shown)?.toString("utf-8") ?? null;
/** The same, for code that can wait. */
export const askHeld = (kind, file, shown) => readHeld(kind, file).catch((error) => unreadAt(file, shown, error));
/** The same of a file that must be there: HeldUnread says that it is not. */
export function needHeldSync(kind, file, shown) {
  const held = askHeldSync(kind, file, shown);
  if (held === null) throw new HeldUnread(shown, null);
  return held;
}
export async function needHeld(kind, file, shown) {
  const held = await askHeld(kind, file, shown);
  if (held === null) throw new HeldUnread(shown, null);
  return held;
}
/** Its sha256 in hex, a piece at a time: for a file of which nothing else is wanted. */
export async function needHeldHash(kind, file, shown, { signal } = {}) {
  try {
    return await hashRegularFile(file, { maxBytes: mostOf(kind), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    unreadAt(file, shown, error);
    throw new HeldUnread(shown, null);
  }
}

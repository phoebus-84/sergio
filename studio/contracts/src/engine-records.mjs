// ---------------------------------------------------------------------------
// The records only the engine writes (#264)
// ---------------------------------------------------------------------------
// A unit's journal is what its stages' state, its takes and its signed
// decisions are replayed from; the file routes wrote it like any other file
// of the level, so a holder of the gateway's token could empty it and a
// stage read as never run. These are the files no route of a level's files
// may write, make, upload onto, move from or to, delete, or restore over;
// reading them stays. The one list: the routes ask it, the watcher and the
// listings ask it which file is a unit's session record. A record added to
// the engine is added here.
//
// Where each is written:
//   journal         `<unit>/journal/events.jsonl` (JOURNAL_RELATIVE_PATH):
//                   appended by the runtime's execution service (runtime
//                   execution/service.ts, appendJournalEvent) and by the
//                   gateway's journal of edits (journal/edits.ts); made empty
//                   when a unit is made (runtime workspace/init.ts, agent
//                   workspace-authoring.ts, film authoring.ts). Its signed
//                   gate reviews, take selections and retry grants are lines
//                   of it. Its place is the engine's too, whether or not it is
//                   there: nothing is made below its name. What stands there and
//                   is no file is a person's to move aside or take away
//                   (ADR-0139). The rest of a level's `journal/` is closed to the
//                   agent, and not to a person (file-place.mjs).
//   agent-session   `<unit>/journal/agent-session.jsonl` (AGENT_SESSION_PATH):
//                   the gateway's record of the unit's session with the
//                   agent (agent/session-record.ts, ADR-0064).
//   sheet-review    `<episode>/artifacts/layout-sheet/review.json`
//                   (SHEET_REVIEW_PATH): the operator's signed review of a
//                   layout sheet (runtime sheet-review.ts).
//   reference       `<series>/templates/<id>/references/<ref>.json` and
//                   `<ref>.withdrawal.json`: a golden reference's signed
//                   approval and its signed withdrawal, append-only (runtime
//                   references.ts, layout.mjs seriesReferencePath).
//   revisions       `<level>/.revisions/…`: the store of a file's earlier
//                   contents (file-revisions.mjs), any file or folder in it.
//   locks           `<unit>/.locks/…`: the locks of the unit's stages and of
//                   its spend ledger (runtime ports/file-lock.ts, budget.mjs):
//                   one removed or written by another lets two writers in.
//                   And the mark that what is kept of an episode's renders is
//                   the engine's (cache-mark.mjs, ADR-0117).
//   turns           `<unit>/.cache/turns/…`: the baseline an agent's turn is told
//                   from (turn-files.mjs, ADR-0090), there while it is open:
//                   one changed would have the history say what was not there.
//                   And `<unit>/journal/turns/…`: `<turn>.json`, the whole lists a
//                   turn's line in the journal names the first of.
//   media-copies    `<project>/.cache/media/…`: what is measured of a project's
//                   files, and the light copies a cut's draft is played from
//                   (the gateway's media-measures.ts and media-proxies.ts,
//                   ADR-0111). A person frees the copies with the unit's space.
//                   The rest of `.cache` is anyone's to remove.
//   cut-history     `<unit>/.cut/history/…`: the cuts a unit's cut replaced, and
//                   the steps between them (film cut-history.ts, ADR-0112).
//   sections        `<episode>/.cut/sections/…`: what each file a section of the
//                   episode was rendered to was made from, and what became of its
//                   last render (episode sections.ts, ADR-0117): one written by
//                   another would have a stale section said to be current. The
//                   files themselves are the episode's, `output/sections/`.
//   render-cache    `segments/`, `video/`, `audio/`, `loudness/` and `stills/` in
//                   `<unit>/.cache/remotion/` and `.cache/remotion-sections/`: what an episode's render, its layout sheet and its sections'
//                   (ADR-0117) take without drawing it again: segments, the whole
//                   picture, the sound mixed and levelled, stills. The composer
//                   writes them. Taken away on the disk, it is made again.
//                   And `<unit>/.cache/media/cut-pieces/…`: what a render of a
//                   unit's cut takes without drawing it again (ADR-0116), and
//                   `<unit>/.cut/pieces/…`, where that was kept before.
//   cut-work        what is kept of a unit's cut while it is written or rendered
//                   (ADR-0116): `artifacts/cut.json.lock`, whoever writes it
//                   (film cut-lock.ts); `.cut/render.lease.json`, whoever renders
//                   it (render-lease.ts); `.cut/scratch/…`, what that render lays
//                   out; `.cache/media/cut-journal/…`, a render's line that waits for the
//                   journal (cut-render.ts).
//   steps           `<unit>/journal/steps/…`: what a step of several files is
//                   about to do, there until it is made whole (step-record.mjs,
//                   ADR-0106): a step a process was stopped in is finished from it.
//   staging         `<unit>/.making/…`: what a tool at work has made so far,
//                   and who is at work there (unit-outputs.mjs, withStaging):
//                   removed by its own run, or by the next once it is dead.
//   pairings        `<library>/.pairings/…`: the models a person's approval has
//                   proven in a stage (model-pairings.mjs, ADR-0102), written
//                   by the review alone.
//   rentals         what is kept of rented machines in `<library>/.render`
//                   (ADR-0060, ADR-0115): `leases/…`, a machine started and not
//                   seen gone, with who pays for it (@av/machines lease.ts);
//                   `unsettled/…`, one stopped whose cost is not in every
//                   ledger yet (agent rented-ledger.ts); `approvals/…`, the
//                   terms a person was asked to approve (agent
//                   rented-approval.ts); `rented-speeds.json` and
//                   `executor-measurements.json`, what runs took, which the
//                   next estimate and its cap are made from; `images.json`,
//                   the prepared images and those that still bill.
//   requests        `<level>/.requests/…`: the keys clients sent with the requests
//                   that started paid or long work, each with its answer (the
//                   gateway's requests/keys.ts, ADR-0103): one removed lets the
//                   same request do its work again, one written answers for it.
//   place-set       `<level>/locations/<place>/sets/<set>/set.json`: what a 3D set of a
//                   film's place, a channel's or a series' holds, what each step was
//                   made by and what it is taken to have cost (agent set-record.ts,
//                   ADR-0138): the next step is asked for by it. And
//                   `…/jobs/<step>.json`, where a film's set noted its jobs before. It is
//                   of its set's folder, and goes with it. The set's other files are anyone's.
//   place-jobs      `<level>/.place-jobs/<place>/<set>.json`, and a film's
//                   `<film>/.place-jobs/<place>/<set>/<step>.json`: the job a 3D set of a
//                   channel's or a series' place has at a provider, which episode
//                   asked for it and on which reservation (agent place-jobs.ts,
//                   ADR-0137): one written by another would have work asked for that
//                   nobody reserved, one removed the same work paid for again.
//   reference-snapshot
//                   `<episode>/reviews/references/<id>/…`: a proposed
//                   reference's frozen spec, timeline and proposal, made once
//                   (episode references.ts, proposeReference) and hash-checked
//                   by its signed approval (contracts series-references.mjs).
//   reference-source
//                   `<episode>/output/<render>.mp4` and its `.report.json`
//                   when a reference of the series that is not withdrawn
//                   names them: hash-checked as the snapshot is. Decided by
//                   reading the series' references (file-place.mjs), not by
//                   name alone: a render no reference names is the episode's.
//
// A path is matched by its last names (the store, the locks, the staging and the requests by any one of them), as the
// watcher always matched the session record: a file of that name in that
// folder is the record, at whatever level the route that names it is.
// ---------------------------------------------------------------------------

import { basename } from "node:path";
import { CAST_MANIFEST, CHARACTERS_DIR, CHARACTER_MANIFEST } from "./character.mjs";
import { AGENT_SESSION_PATH, CONTAINERS, LOCATIONS_DIR, PLACE_JOBS_DIR, PLACE_MANIFEST } from "./layout.mjs";
import { JOURNAL_RELATIVE_PATH } from "./journal.mjs";
import { SHEET_REVIEW_PATH } from "./sheet-reviews.mjs";
import { REFERENCE_SNAPSHOT_DIR } from "./series-references.mjs";

/** The folder of a level's earlier contents (file-revisions.mjs). */
export const REVISIONS_DIR = ".revisions";

/** The folder of a unit's lock files, and of the library's (file-locks.mjs). */
export const LOCKS_DIR = ".locks";

/** The folder of a unit's open turns (turn-files.mjs), in its cache. */
export const TURNS_DIR = ".cache/turns";

/** The folder of a project where its files' measures and light copies are kept (the gateway's media-measures.ts). */
export const MEDIA_COPIES_DIR = ".cache/media";

/** The folder of a unit where the cuts its cut replaced are kept (film cut-history.ts). */
export const CUT_HISTORY_DIR = ".cut/history";

/** The folder of a unit where the lines of its renders wait for a journal that could not be written (film cut-render.ts): in the engine's own already, as the pieces are. */
export const CUT_JOURNAL_DIR = ".cache/media/cut-journal";
/** The lock of whoever writes a unit's cut (film cut-lock.ts), and the lease of whoever renders a film or an episode (render-lease.ts): a file each, and nothing below its name either. */
export const CUT_LOCK_PATH = "artifacts/cut.json.lock";
export const RENDER_LEASE_PATH = ".cut/render.lease.json";
/** The folder of an episode where the files of its sections are (episode sections.ts). */
export const SECTIONS_DIR = "output/sections";
/** The folder of an episode where the engine records what each of those was made from. */
export const SECTION_RECORDS_DIR = ".cut/sections";
/** The name (`withNameHeld`) one process at a time holds to make or free the sections of the episode whose real folder is `dir`: with `SECTIONS_HELD`, by all who ask. */
export const sectionsHold = (dir) => `sections of ${dir}`;
/** How it is held: nothing there is paid for, so it is free as soon as its process is gone. */
export const SECTIONS_HELD = Object.freeze({ freedWhenGone: true });

/** The folders of an episode where what is drawn for its render is kept, and for its sections (the composer's render cache; episode render-cache.ts). */
export const RENDER_CACHES = Object.freeze({ render: ".cache/remotion", sections: ".cache/remotion-sections" });
/** What each has: a folder for each kind of thing kept, and the engine's record is these. What else is put beside them is read by nothing. */
export const RENDER_CACHE_KINDS = Object.freeze(["segments", "video", "audio", "loudness", "stills"]);
const RENDER_CACHE_DIRS = Object.values(RENDER_CACHES).flatMap((dir) => RENDER_CACHE_KINDS.map((kind) => `${dir}/${kind}`));

/**
 * The folder of a unit where what its cut's renders are made from is kept (the
 * composer's pieces of a cut; film cut-render.ts), and the one where they are laid
 * out. It is in a folder that was the engine's (since 0.11.0) before this name
 * was given.
 */
export const CUT_PIECES_DIR = ".cache/media/cut-pieces";
/** Where they were kept before: read by nothing, and taken away by a render of the unit's cut. Nobody's to write in meanwhile. */
export const EARLIER_PIECES_DIR = ".cut/pieces";
export const CUT_SCRATCH_DIR = ".cut/scratch";

/** The folder of a unit's steps under way, or left undone (step-record.mjs). */
export const STEPS_DIR = "journal/steps";

/** The folder of a unit where its tools at work make things (unit-outputs.mjs). */
export const STAGING_DIR = ".making";

/** The folder of the library's proven pairings (model-pairings.mjs). */
export const PAIRINGS_DIR = ".pairings";
/**
 * The folder of a channel, or of a film, with who decides there, and of the
 * library with the lists accepted here (people.mjs, ADR-0127): a person's.
 */
export const PEOPLE_DIR = ".people";
/** Whether a path, by its names from the library's folder, is that folder or in it. */
export function isPeoplePlace(parts) {
  // A name with a backslash is a folder's on Windows, and one odd file's elsewhere: neither is made there.
  const [first, second] = parts.flatMap((part) => part.split("\\"));
  return [first, second].some((name) => name !== undefined && guardedName(name) === PEOPLE_DIR);
}
/** The folder of the library where its machines, its own ledger and its runs are kept. */
export const RENDER_DIR = ".render";
/** What the engine records of rented machines there: folders, with all they hold, and files (ADR-0115). */
export const RENTAL_FOLDERS = Object.freeze(["leases", "unsettled", "approvals"]);
export const RENTAL_FILES = Object.freeze(["rented-speeds.json", "executor-measurements.json", "images.json"]);
/** What a person writes there that says what is paid: the machines' prices and the account's own (ADR-0115). */
export const PRICE_FILES = Object.freeze(["machines.json", "worldlabs-atlas.json"]);
/** The folder of a level where the keys of the requests that started its work are kept (ADR-0103). */
export const REQUESTS_DIR = ".requests";

/**
 * Whether a path, by its names, is in a folder that only the engine reads: the
 * answers given to one credential are not another's (ADR-0103). Case is folded
 * whatever the disk does: a spelling too many is refused, and none gets by.
 */
export const isUnread = (parts) => parts.some((part) => guardedName(part) === REQUESTS_DIR);

const names = (relative) => relative.split(/[\\/]/).filter(Boolean);

/** `reviews/references`: a reference's snapshot is anything below it, the folder of one included. */
const SNAPSHOT = names(REFERENCE_SNAPSHOT_DIR);

// The two of a cut before the folder they are in, which is another record's.
// The journal is among them: nothing is below its name either, whether or not it is there yet.
const FOLDERS = [["journal", names(JOURNAL_RELATIVE_PATH)], ["render-cache", names(CUT_PIECES_DIR)], ["cut-work", names(CUT_JOURNAL_DIR)], ["render-cache", names(EARLIER_PIECES_DIR)], ["turns", names(TURNS_DIR)], ["turns", ["journal", "turns"]], ["steps", names(STEPS_DIR)], ["media-copies", names(MEDIA_COPIES_DIR)], ["cut-history", names(CUT_HISTORY_DIR)], ["cut-work", names(CUT_LOCK_PATH)], ["cut-work", names(RENDER_LEASE_PATH)], ["cut-work", names(CUT_SCRATCH_DIR)], ["sections", names(SECTION_RECORDS_DIR)], ...RENDER_CACHE_DIRS.map((dir) => ["render-cache", names(dir)])];

/** Each record by its last names; `*` is any one name, `*.json` any name so ending. */
const BY_TAIL = [
  { record: "agent-session", tail: names(AGENT_SESSION_PATH) },
  { record: "sheet-review", tail: names(SHEET_REVIEW_PATH) },
  { record: "reference", tail: ["templates", "*", "references", "*.json"] },
];

/** The record of a 3D set, and its notes of before, from the folder its place is in; and how many of these names are the set's folder, whose they are. */
const SET_TAILS = [[LOCATIONS_DIR, "*", "sets", "*", "set.json"], [LOCATIONS_DIR, "*", "sets", "*", "jobs", "*"]];
const SET_DEPTH = 4;

/** The case a name is compared in: folded where the file system folds it. */
export const foldName = (name, folds) => (folds ? name.normalize("NFC").toLowerCase() : name);

function matches(pattern, name) {
  if (pattern === "*") return true;
  if (pattern.startsWith("*")) return name.length > pattern.length - 1 && name.endsWith(pattern.slice(1));
  return pattern === name;
}

/**
 * A name as the widest of the disks that do not tell names apart takes it:
 * what a name is compared by where the question is whether a change is held.
 * More than `foldName`, which says when two paths are one file: a letter whose
 * other case is another letter's or two letters (`ſ` and `s`, the Kelvin sign
 * and `k`, `ß` and `ss`), a mark in one character or in two, a character that
 * shows nothing, a space before the name, a dot or a space after it, and what
 * follows a colon (Windows leaves a dot or a space out at the end, and reads
 * what follows a colon as a part of the file). A
 * spelling too many is held, and none gets by; so it never says that a path is
 * inside a folder, or that two files are one.
 */
export const guardedName = (name) =>
  name.normalize("NFD")
    .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e0fff}]/gu, "")
    .replace(/^ +(?=.)/, "")
    .replace(/(?<=.):.*$/s, "")
    .replace(/(?<=[^. ])[. ]+$/, "")
    .toUpperCase().toLowerCase().normalize("NFC");

/**
 * The record a path is, by its names (a level's path, or a whole one): null
 * when it is none. With `folds`, names are compared as a file system that
 * folds case may compare them (`guardedName`), so `Journal/Events.jsonl` is the journal there and
 * another file where case is kept.
 */
export function engineRecordAt(parts, folds = false) {
  return engineRecordIn(parts, folds)?.record ?? null;
}

/**
 * The record a path is, and how many of its first names are the folder it
 * belongs to: the unit whose journal it is, the series whose reference, the
 * level whose store. A folder moved or deleted whole with that one in it
 * takes the record with its owner, unchanged, as a unit renamed or deleted
 * always has (ADR-0073: the cut and its record travel with their unit).
 */
export function engineRecordIn(parts, folds = false) {
  const at = parts.map((part) => (folds ? guardedName(part) : part));
  const store = at.indexOf(REVISIONS_DIR);
  if (store >= 0) return { record: "revisions", owner: store };
  const locks = at.indexOf(LOCKS_DIR);
  if (locks >= 0) return { record: "locks", owner: locks };
  for (const [record, folder] of FOLDERS) {
    for (let i = 0; i + folder.length <= at.length; i++) {
      if (folder.every((name, j) => at[i + j] === name)) return { record, owner: i };
    }
  }
  const staging = at.indexOf(STAGING_DIR);
  if (staging >= 0) return { record: "staging", owner: staging };
  const pairings = at.indexOf(PAIRINGS_DIR);
  if (pairings >= 0) return { record: "pairings", owner: pairings };
  const render = at.findIndex((name, i) => name === RENDER_DIR && (RENTAL_FOLDERS.includes(at[i + 1]) || (at.length === i + 2 && RENTAL_FILES.includes(at[i + 1]))));
  if (render >= 0) return { record: "rentals", owner: render };
  const requests = at.indexOf(REQUESTS_DIR);
  if (requests >= 0) return { record: "requests", owner: requests };
  const placeJobs = at.indexOf(PLACE_JOBS_DIR);
  if (placeJobs >= 0) return { record: "place-jobs", owner: placeJobs };
  for (let i = 0; i + SNAPSHOT.length < at.length; i++) {
    if (SNAPSHOT.every((name, j) => at[i + j] === name)) return { record: "reference-snapshot", owner: i };
  }
  for (const tail of SET_TAILS) {
    if (at.length >= tail.length && tail.every((pattern, i) => matches(pattern, at[at.length - tail.length + i]))) return { record: "place-set", owner: at.length - tail.length + SET_DEPTH };
  }
  for (const { record, tail } of BY_TAIL) {
    if (at.length < tail.length) continue;
    const end = at.slice(at.length - tail.length);
    if (tail.every((pattern, i) => matches(pattern, end[i]))) return { record, owner: at.length - tail.length };
  }
  return null;
}

/** Where a level keeps the pictures it is made after, and how the record of one is named (research.mjs). */
export const REFERENCES_DIR = "references";
export const REFERENCE_SUFFIX = ".reference.json";

/** Where a unit keeps its review threads, a file each (review-thread.mjs, ADR-0080), and how one ends. */
export const REVIEWS_DIR = "reviews";
export const isThreadName = (name) => guardedName(name).endsWith(".json");
/**
 * Whether a path, by its names from the library's folder, is where a unit's
 * review thread is read: directly in the `reviews` of an episode, of a film, a
 * scene or a shot, or where an episode's used to be (`channel/series/episode`).
 * What else is in that folder, a comparison or a reference's snapshot, is in a
 * folder of its own.
 */
export const isThreadPlace = (parts, isFilm) =>
  parts.length > 2 && guardedName(parts.at(-2)) === REVIEWS_DIR && isThreadName(parts.at(-1)) && (parts.length === 5 || parts.length === 7 || (isFilm && parts.length === 3));

/** Whether a name is that of a production's cast, as the widest of the disks takes it. */
export const isCastName = (name) => guardedName(name) === CAST_MANIFEST;
/** Whether a path, by its names from the library's folder, is where a production's cast is read: of a series, of a film or of one of its scenes. */
export const isCastPlace = (parts, isFilm) =>
  parts.length > 1 && isCastName(parts.at(-1)) && ((isFilm && parts.length === 2) || (parts.length === 4 && guardedName(parts[1]) === CONTAINERS[isFilm ? "film" : "channel"][0]));

/** Whether a name is that of a place's record, as the widest of the disks takes it. */
export const isPlaceName = (name) => guardedName(name) === PLACE_MANIFEST;
/** Whether a path, by its names from the library's folder, is where the record of a place is read (ADR-0133): of a channel, or of a series. A film's places have none. */
export const isPlaceRecord = (parts, isFilm) =>
  !isFilm && (parts.length === 4 || (parts.length === 6 && guardedName(parts[1]) === CONTAINERS.channel[0])) && isPlaceName(parts.at(-1)) && guardedName(parts.at(-3)) === LOCATIONS_DIR;

/** Whether a path, by its names from the library's folder, is where a character's record is read: in the `characters` of a channel, a film, a series or a scene (ADR-0134). */
export const isCharacterPlace = (parts, isFilm) =>
  parts.length > 3 && guardedName(parts.at(-1)) === CHARACTER_MANIFEST && guardedName(parts.at(-3)) === CHARACTERS_DIR && (parts.length === 4 || (parts.length === 6 && guardedName(parts[1]) === CONTAINERS[isFilm ? "film" : "channel"][0]));

/**
 * The files of a level that are not the agent's to write as any file: each by
 * its name, and `level`, how many of a path's first names are the folder of the
 * level it is of, null where the path is no place of it. The one list: every door
 * asks `personsRecordAt` and `personsRecordOn`, so a record added here is held by them all.
 * The settings are judged by what they say, and are not here.
 */
const PERSONS_RECORDS = Object.entries({
  "cut-record": { isName: (name) => guardedName(name) === "cut-record.json", level: (parts) => (parts.length > 2 && guardedName(parts.at(-2)) === "artifacts" ? parts.length - 2 : null) },
  "reference-picture": { isName: (name) => guardedName(name).endsWith(REFERENCE_SUFFIX), level: (parts) => (parts.length > 2 && guardedName(parts.at(-2)) === REFERENCES_DIR ? parts.length - 2 : null) },
  "review-thread": { isName: isThreadName, level: (parts, isFilm) => (isThreadPlace(parts, isFilm) ? parts.length - 2 : null) },
  "cast": { isName: isCastName, level: (parts, isFilm) => (isCastPlace(parts, isFilm) ? parts.length - 1 : null) },
  "location": { isName: isPlaceName, level: (parts, isFilm) => (isPlaceRecord(parts, isFilm) ? parts.length - 3 : null) },
  "character": { isName: (name) => guardedName(name) === CHARACTER_MANIFEST, level: (parts, isFilm) => (isCharacterPlace(parts, isFilm) ? parts.length - 3 : null) },
});
/** Whether a file of this name may be one of them, wherever it is: asked before the disk is. */
export const isPersonsName = (name) => PERSONS_RECORDS.some(([, { isName }]) => isName(name));
/** Which of them a path is the place of, by its names from the library's folder, and the level it is of: `{ record, level }`, or null. */
export function personsRecordAt(parts, isFilm) {
  if (parts.length === 0) return null;
  for (const [record, { isName, level }] of PERSONS_RECORDS) {
    const of = isName(parts.at(-1)) ? level(parts, isFilm) : null;
    if (of !== null) return { record, level: of };
  }
  return null;
}
/** The same of a path that is one's place, or goes through it: what is made there makes a folder where the record is read. What is kept of earlier contents has folders so named, and is another door's. */
export function personsRecordOn(parts, isFilm) {
  const itself = personsRecordAt(parts, isFilm);
  if (itself || parts.some((part) => guardedName(part) === REVISIONS_DIR)) return itself;
  for (let much = parts.length - 1; much > 0; much -= 1) {
    const through = personsRecordAt(parts.slice(0, much), isFilm);
    if (through) return through;
  }
  return null;
}

/** The records that are one file of a unit, by their place in it, forward-slashed. */
export const RECORD_FILES = Object.freeze({ journal: JOURNAL_RELATIVE_PATH, "agent-session": AGENT_SESSION_PATH, "sheet-review": SHEET_REVIEW_PATH });

/** Those that are a folder of a level, with all it holds, by their place in it. */
export const RECORD_FOLDERS = Object.freeze([
  ["turns", TURNS_DIR], ["turns", "journal/turns"], ["steps", STEPS_DIR], ["media-copies", MEDIA_COPIES_DIR], ["cut-history", CUT_HISTORY_DIR], ["cut-work", CUT_JOURNAL_DIR], ["cut-work", CUT_LOCK_PATH], ["cut-work", RENDER_LEASE_PATH], ["cut-work", CUT_SCRATCH_DIR], ["render-cache", CUT_PIECES_DIR], ["render-cache", EARLIER_PIECES_DIR], ["sections", SECTION_RECORDS_DIR], ...RENDER_CACHE_DIRS.map((dir) => ["render-cache", dir]), ["revisions", REVISIONS_DIR], ["locks", LOCKS_DIR],
  ["staging", STAGING_DIR], ["requests", REQUESTS_DIR], ["place-jobs", PLACE_JOBS_DIR], ["reference-snapshot", SNAPSHOT.join("/")],
]);

/**
 * Whether each kind goes with its channel when that is shared (git), or stays on
 * the machine it was made on. A kind is written here with a yes or a no: what a
 * colleague is to have to read the work as it is, and what only this machine can
 * use, or would be wrong on another. travels.mjs makes git's rules of it.
 */
export const RECORD_TRAVELS = Object.freeze({
  journal: true, // the state of a unit is read from it, and its history
  "sheet-review": true, // a decision
  reference: true,
  "reference-snapshot": true, // what an approval is of
  "reference-source": true,
  turns: true, // the whole lists that a line of the journal names the first of; those of an open turn are in a cache
  "agent-session": false, // what a person and the agent said: to share it is a choice of its own
  revisions: false, // undo is of the machine a change was made on, but for REVISIONS_THAT_TRAVEL
  "cut-history": false,
  "cut-work": false, // a lock, a lease, and what a render lays out or has yet to say
  sections: false, // of files this machine drew
  locks: false, // of processes of this machine
  steps: false, // finished by who began them
  staging: false,
  requests: false,
  "place-set": true, // what the set is: without it a colleague has files, and no set
  "place-jobs": false, // collected on the ledger of an episode of this machine, by whoever began it
  "media-copies": false, // made again
  "render-cache": false,
  pairings: false, // of the library, as the machines it rents
  rentals: false,
});
/** The part of a level's earlier contents that travels: what the record of a reference picture was before, by which a still a provider gave stays known as one (ADR-0095). */
export const REVISIONS_THAT_TRAVEL = Object.freeze([REVISIONS_DIR, REFERENCES_DIR, `*${REFERENCE_SUFFIX}`]);
/** Folders that hold records, or none, and stay whole on the machine: what is made again, and a cut's own workings. */
export const LOCAL_FOLDERS = Object.freeze([".cache", ".cut"]);

/** Whether `dir/name` is a unit's record of its session with the agent. */
export function isAgentSessionRecord(dir, name) {
  return engineRecordAt([basename(dir), name]) === "agent-session";
}

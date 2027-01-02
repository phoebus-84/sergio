// ---------------------------------------------------------------------------
// What the hold on a cut stands on is a person's, through the gateway's routes
// ---------------------------------------------------------------------------
// A cut changed outside the studio's tools against a person's lock is held
// until a person keeps it (ADR-0073). The hold stands on two files: the cut's
// record (a unit's artifacts/cut-record.json), which says what was stored,
// and the settings.yaml that sets the operator's `agent.mode`. The gateway's
// file routes write any file of a level, those two among them: with the
// agent's credential, deleting the record, forging it or writing
// `agent: {mode: free}` released a held cut, and the accept route that
// refuses the agent (403 `operator`) was beside the point.
//
// Through the studio's routes the credential is known, so those two are a
// person's: every route that writes, makes, uploads, moves, deletes or
// restores a file asks here first, and the agent's credential is refused a
// change of a cut's record, and a change of a settings.yaml whose result
// changes the mode (one that leaves the mode as it was is the agent's to make,
// so it can still edit other settings). A person's credential is not refused.
// The same door holds a reference picture's record (ADR-0095): it says whether
// the picture may be used, which only a person says, so the agent's credential
// neither makes, changes, moves, deletes nor restores one. A series, an episode,
// a scene or a shot renamed takes its own with it, as they were: that is no
// change of them.
// And a budget is a person's at every level (ADR-0115): a unit's own settings,
// which say nothing of the mode, may declare one, and it is what holds for that
// unit. The agent's credential is refused what makes, changes or removes the
// `budget` of any settings.yaml; the rest of the file stays its own. A budget holds
// what is under it, so a move changes it too: the agent's is refused where a level
// with a budget of its own would go, or where a unit would be held to another than
// it is, or to none (`refusedByBudget`).
// So is a review thread (ADR-0080), `reviews/<id>.json` of a unit: it holds what a
// person said, and the review routes alone tell who says what. A unit renamed or
// deleted whole takes its own with it; the agent answers by those routes.
// So are the files that say whose decisions count (ADR-0127), the `.people` folder
// of a channel, a film and the library, with all it holds.
// So is a production's cast, `cast.yaml` of a series, a film or a scene (ADR-0129):
// the agent casts with its tool, which holds what it writes to the characters
// there are. A level set aside, renamed or deleted takes its own with it; one that
// comes back with a cast in it is a person's to bring.
// So is the record of a place of a channel or a series, `locations/<id>/location.yaml`
// (ADR-0133), and as a cast's: the agent's tools make and change one, and a level
// takes its own with it. A folder of places moved by itself does not.
// So is a character's record, `character.yaml` (ADR-0134), for the same reason: it says
// what a release was, by its hash. It goes with its level as a cast does; its own
// folder, or the folder of them all, is a person's to move or to take away.
// So are the prices a person writes in the library's `.render`, where a link
// has a level's route reach them.
// Which file a change is of is told by where it is, not by how it is named: the
// path as asked, its real place, and the names of the library that lead there,
// or would no longer, through whatever links (contracts guarded-names.mjs). A
// hard link is no such name: every write of the routes puts a
// new file in its place, and the other name keeps what it had.
// A shell is still not held: this is the gateway's door, not a sandbox.
// ---------------------------------------------------------------------------

import type { FastifyReply, FastifyRequest } from "fastify";
import { constants, existsSync, lstatSync, promises as fs, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml"; // what a film's mode is read with (film cut-record.ts): the two readers do not take the same texts
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, channelPath, isLevelName, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { REVIEWS_DIR, REVISIONS_DIR, guardedName, isPeoplePlace, isPersonsName, isThreadName, isThreadPlace, personsRecordAt, personsRecordOn } from "@studio/contracts/src/engine-records.mjs";
import { REFERENCES_DIR, REFERENCE_SUFFIX } from "@studio/contracts/src/research.mjs";
import { changedNames, guardedAt, guardedNames, type GuardedLibrary, type Looks } from "@studio/contracts/src/guarded-names.mjs";
import { refusedToMake } from "@studio/contracts/src/doors.mjs";
import { realPathOfSync } from "@studio/contracts/src/write-place.mjs";
import { CUT_RECORD_PATH } from "@studio/film";
import { budgetInSettings } from "@studio/runtime";
import { NO_SETTINGS, declaresNothing, isNoSettings, readSettingsSync, textHeld } from "@studio/contracts/src/budget-said.mjs";
import { modeChange, modeInForce, settingsChange } from "@studio/contracts/src/settings-said.mjs";
import { envelopeFromSettings, readBudget } from "@studio/contracts/src/budget.mjs";
import { agentModeOfFiles } from "@studio/contracts/src/agent-mode.mjs";
import { sheetApprovalOfFiles } from "@studio/contracts/src/sheet-reviews.mjs";
import { isReadAt, isReadForIt, isUnitRecord, whoDecidesChange } from "@studio/contracts/src/who-decides.mjs";
import { carryMoved, carryTouched, saysSpend } from "@studio/contracts/src/older-spend.mjs";
import type { LinkedSettings } from "@studio/contracts/bindings/ts/level-files.js";
import { originOf } from "./edits.js";
import { refuse } from "../errors/index.js";

/**
 * A change a route is about to make: the file at `absolute` holds `after`, or
 * is gone (null). A function is asked for the text only of a file that is
 * judged by it (a settings.yaml), so that a kept render is not read for it.
 */
export interface FileChange {
  absolute: string;
  after: Buffer | string | null | (() => string);
  /** It is a folder that is made there. */
  folder?: true;
  /** The entry alone is taken away, a link: what it leads to stays. */
  entry?: true;
  /** It goes, or comes, with the folder it is in: where no mode is read from it, the one that then holds is told of the folder (`freerMoved`). */
  moved?: true;
  /** The path as the request named it, said in the refusal; `absolute` relative to the root when absent. */
  named?: string;
}

/** Why the agent's credential may not make these changes, with the path refused; null when it may, or the credential is a person's. */
export interface OperatorRefusal {
  message: string;
  path: string;
  /** It is for who would then decide (ADR-0136, ADR-0140). */
  decides?: true;
}

const SETTINGS = "settings.yaml";

// Names are compared as the widest of the disks that do not tell names apart
// takes them (contracts `guardedName`). The operator's disk (macOS, by
// default) does not tell `SETTINGS.YAML` from `settings.yaml`, nor
// `ARTIFACTS/CUT-RECORD.JSON` from a unit's record, and Windows leaves out the
// dot or the space a name ends with: there a write under one spelling is a
// write of the other. What a disk would do with the name of a file that is not
// there cannot be asked of it without making the file. On a disk that does
// tell them apart this refuses the agent a second file, `Settings.yaml` that
// would set another mode or `ARTIFACTS/cut-record.json` in a unit, that the
// studio never reads: that over-refusal is accepted, a person's credential
// being refused none of it.
const foldedPath = (file: string): string => path.resolve(file).split(path.sep).map(guardedName).join(path.sep);
const same = (a: string, b: string): boolean => foldedPath(a) === foldedPath(b);

/** The parts of `place` below the library's root, by its names; null when it is not below it. */
function partsOf(root: string, place: string): string[] | null {
  const rel = path.relative(root, place);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

// ── Where a file is ─────────────────────────────────────────────────────────

/** A path's entry itself: its folders' links followed, its last name as written. */
const entryAt = (file: string): string => path.join(realPathOfSync(path.dirname(path.resolve(file))), path.basename(path.resolve(file)));

/** The places a change is of by its own path: as asked, the entry it names and, but for a link taken away, where it really is. */
function placesOf(library: string, root: string, change: FileChange): string[] {
  const asked = path.resolve(change.absolute);
  const spelled = partsOf(path.resolve(root), asked);
  return [...new Set([
    ...(spelled ? [path.join(library, ...spelled)] : []), entryAt(asked), ...(change.entry ? [] : [realPathOfSync(asked)]),
  ])];
}

/**
 * The mode that the settings read at `place` give, in the library as `names` has
 * it, with `written` as what is at a real place (null: gone), here or above.
 * `place` is where the text is read, also when nothing is there yet.
 */
function modeAt(names: GuardedLibrary, place: string, written?: { real: string; text: string | null }): string {
  const parts = partsOf(names.root, place)!;
  const above = parts.length > 2 ? [path.join(names.root, parts[0]!, SETTINGS)] : [];
  const text = (at: string): string | null => {
    const name = names.names.get(at);
    if (written && (at === place || (name && same(name.real, written.real)))) return written.text;
    return name?.origin ? textIn(name.origin) : null;
  };
  return modeInForce([place, ...above].map(text), parseYaml);
}

/** The text that is at `place`, by the names of the library as `names` has it, with `written` as `modeAt` takes it. */
function textAt(names: GuardedLibrary, place: string, written?: { real: string; text: string | null }): string | null {
  const name = names.names.get(place);
  // One that is not there yet is where the text is written.
  if (written && (!name || same(name.real, written.real))) return written.text;
  return name?.origin ? textIn(name.origin) : null;
}

/** What is in a file now; null when there is none. What is there and cannot be read says no settings that can be told. */
function textIn(file: string): string | null {
  try {
    return readSettingsSync(file);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : ": unreadable: [";
  }
}

/** Whether the mode is read from the settings at `place`: a channel's, a film's or a series', and no unit's. */
function setsMode(names: GuardedLibrary, place: string): boolean {
  const parts = partsOf(names.root, place);
  return parts !== null && (parts.length === 2 || (parts.length === 4 && names.levels.get(path.join(names.root, parts[0]!))?.kind !== "film"));
}

/**
 * The mode that a folder is held to, in the library as `look` has it: a level,
 * by the settings that are read for it; any other, as one kept, by the nearest
 * on its way up that say one, and then its project's. `origin`: where what is at
 * a place is on the disk now; null for nothing.
 */
function modeOver(look: GuardedLibrary, folder: string, { origin = (place) => place }: { origin?: (place: string) => string | null } = {}): string {
  const level = look.levels.get(folder);
  const parts = partsOf(look.root, folder)!;
  const project = path.join(look.root, parts[0]!, SETTINGS);
  if (level) return modeAt(look, level.kind === "series" || level.kind === "episode" ? path.join(look.root, ...parts.slice(0, 3), SETTINGS) : project);
  const above = parts.slice(1).map((_, i) => origin(path.join(look.root, ...parts.slice(0, parts.length - i), SETTINGS)));
  return modeInForce([...above.map((file) => (file === null ? null : textIn(file))), textAt(look, project)], parseYaml);
}

/**
 * Why the agent may not move what is at `from` to `to`: the folder, or a level
 * that is read in it or through a link, would then be under a freer mode than it
 * is. To as strict a one, or a stricter, it may. A series whose own mode is
 * another than its channel's was refused before: a person moves it.
 */
function freerMoved(before: GuardedLibrary, after: GuardedLibrary, from: string, to: string, named: string): string | null {
  const wasAt = new Map<string, string>();
  for (const { kind, real, place } of before.levels.values()) if (kind !== "library" && !wasAt.has(before.disk.key(real))) wasAt.set(before.disk.key(real), place);
  /** What holds of it where it is: nothing reads the settings of a folder that is kept, so those that say free free nothing by themselves. */
  const held = (folder: string): string => (before.levels.has(folder) || modeOver(before, folder) !== "free" ? modeOver(before, folder) : modeAt(before, path.join(before.root, partsOf(before.root, folder)![0]!, SETTINGS)));
  const freer = (was: string, would: string): string | null => (would === "free" ? modeChange(named, was, would) : null);
  for (const { kind, origin, place } of after.levels.values()) {
    if (kind === "library" || origin === null) continue;
    const was = before.levels.has(place) ? place : wasAt.get(after.disk.key(origin)) ?? origin;
    const why = freer(held(was), modeOver(after, place));
    if (why !== null) return why;
  }
  if (!isFolder(from)) return null;
  // Kept, and no level: it is one again when it is put back.
  const origin = (place: string): string | null => (after.disk.holds(to, place) ? path.join(from, path.relative(to, place)) : after.disk.holds(from, place) ? null : place);
  return freer(held(from), modeOver(after, to, { origin }));
}

/** Whether the settings.yaml of a folder is a link, whatever it leads to: what it says is then in a file that nothing here holds. */
const isLinked = (folder: string): boolean => lstatSync(path.join(folder, SETTINGS), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/**
 * Why the agent may not move the folder at `from` to `to`, for what is kept: a
 * folder that is no level, and holds what is in it by its settings all the same.
 * What is in one whose settings say a budget, or are a link, stays in it; and one
 * whose own are a link, or that has a level in it whose are, is made a level by a person.
 * A level holds by its budget what is kept in it too, a unit or what holds one:
 * those that are read are `refusedByBudget`'s.
 */
function keptHeld(before: GuardedLibrary, after: GuardedLibrary, from: string, to: string): string | null {
  if (!isFolder(from)) return null;
  const ask = "a person moves it. Nothing was changed";
  const inLibrary = (place: string): string => path.relative(before.root, place).split(path.sep).join("/");
  const wasLevel = new Set([...before.levels.values()].map(({ real }) => before.disk.key(real)));
  const isLevel = (place: string): boolean => wasLevel.has(before.disk.key(place));
  const comes = [...after.levels.values()].filter(({ origin }) => origin !== null && !isLevel(origin)) as { origin: string; place: string }[];
  let isOfUnits: boolean | undefined;
  /** Whether what is moved is a unit that is kept, or has one in it: by its name where units are, by what it would be, or by what is in it. */
  const hasUnit = (): boolean => (isOfUnits ??= !isLevel(from) && (isAside(from) || comes.length > 0 || holdsUnit(from)));
  for (let kept = path.dirname(from); path.dirname(kept) !== before.root && kept !== before.root && before.disk.holds(before.root, kept); kept = path.dirname(kept)) {
    if (before.disk.holds(kept, to)) continue;
    const held = isLevel(kept);
    if (!held && isLinked(kept)) return `would be taken out of ${inLibrary(kept)}, whose settings are read through a link and hold what is in it (ADR-0140): ${ask}`;
    if (budgetInSettings(textIn(path.join(kept, SETTINGS))) !== null && (!held || hasUnit())) return `would be taken out of ${inLibrary(kept)}, whose settings say a budget for what is in it (ADR-0115): ${ask}`;
  }
  for (const { origin, place } of comes) {
    if (isLinked(origin)) return `would be read as ${inLibrary(place)} with settings that are read through a link, and may say another thing than when it was set aside (ADR-0140): ${ask}`;
  }
  return null;
}

/** Whether a folder is one set aside where units are: by its name, in a folder of them. */
const isAside = (folder: string): boolean => /^[._]/.test(path.basename(folder)) && ([EPISODES_CONTAINER, SHOTS_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER] as string[]).includes(guardedName(path.basename(path.dirname(folder))));
/** Whether a unit, by its manifest or its journal, is in a folder, or is the folder; one that cannot be listed may have any. */
function holdsUnit(folder: string): boolean {
  const left = [folder];
  while (left.length > 0) {
    const at = left.pop()!;
    try {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (isUnitRecord(entry.name) || (guardedName(entry.name) === path.basename(JOURNAL_RELATIVE_PATH) && guardedName(path.basename(at)) === path.dirname(JOURNAL_RELATIVE_PATH))) return true;
        if (entry.isDirectory()) left.push(path.join(at, entry.name));
      }
    } catch {
      return true;
    }
  }
  return false;
}

const isFolder = (place: string): boolean => {
  try {
    return statSync(place).isDirectory();
  } catch {
    return false;
  }
};

// ── What a place is ─────────────────────────────────────────────────────────

/** Which record the agent does not write as any file is read at `place` (contracts `personsRecordAt`), or on the way to it (`personsRecordOn`). */
function recordOf(root: string, place: string, of: typeof personsRecordAt): ReturnType<typeof personsRecordAt> {
  const parts = partsOf(root, place);
  return parts && of(parts, projectKind(root, parts[0]!) === "film");
}

const namesReference = (name: string): boolean => guardedName(name).endsWith(REFERENCE_SUFFIX);

/**
 * Which level's folder `place` is, by where it is, whether or not it is
 * there: a series', an episode's, a scene's, a shot's. Null for any other
 * folder, and for a name no level has (one kept aside, "_old", or hidden).
 */
function levelAt(root: string, place: string): string | null {
  const parts = partsOf(root, place);
  if (!parts || (parts.length !== 3 && parts.length !== 5) || !parts.every(isLevelName)) return null;
  const film = projectKind(root, parts[0]!) === "film";
  if (parts[1] !== (film ? SCENES_CONTAINER : SERIES_CONTAINER)) return null;
  if (parts.length === 3) return film ? "scene" : "series";
  if (parts[3] !== (film ? SHOTS_CONTAINER : EPISODES_CONTAINER)) return null;
  return film ? "shot" : "episode";
}

/** Whether `place` is where a reference picture's record is, at any level. */
function isReferenceRecord(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  return parts !== null && parts.length > 2 && namesReference(parts.at(-1)!) && guardedName(parts.at(-2)!) === REFERENCES_DIR;
}

/** Whether `place` is where a unit's review thread is read (ADR-0080). */
function isThread(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  return parts !== null && isThreadPlace(parts, projectKind(root, parts[0]!) === "film");
}

/** Whether `place` is the folder that says whose decisions count, a project's or the library's, or in it (ADR-0127). */
function isPeople(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  return parts !== null && isPeoplePlace(parts);
}

/**
 * The settings files the mode is read from when `place` is one of them,
 * nearest first, `place` first; null when it is not: a channel's or a
 * film's settings.yaml, and a series' (never a film's scene's).
 */
function modeSettingsAt(root: string, place: string): string[] | null {
  const parts = partsOf(root, place);
  if (!parts || guardedName(parts.at(-1)!) !== SETTINGS) return null;
  const channel = parts[0]!;
  const channelFile = path.join(channelPath(root, channel), SETTINGS);
  if (same(place, channelFile)) return [channelFile];
  if (parts.length !== 4) return null;
  try {
    if (projectKind(root, channel) === "film") return null;
    const seriesFile = path.join(seriesPath(root, channel, parts[2]!), SETTINGS);
    return same(place, seriesFile) ? [seriesFile, channelFile] : null;
  } catch {
    return null;
  }
}

/** Whether `place` is where a level's settings are, of any level: a project's, a series', an episode's, a scene's or a shot's. */
function isSettingsPlace(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  if (!parts || guardedName(parts.at(-1)!) !== SETTINGS) return false;
  return parts.length === 2 || levelAt(root, path.dirname(place)) !== null;
}

/** Whether `place` goes through where a level's settings are: made, it would be a folder there. */
function throughSettings(root: string, place: string): boolean {
  const parts = partsOf(root, place) ?? [];
  return parts.some((part, i) => i < parts.length - 1 && guardedName(part) === SETTINGS && isSettingsPlace(root, path.join(root, ...parts.slice(0, i + 1))));
}

const refusals = {
  "cut-record": (named: string) => `${named} is the record a cut is held to (ADR-0073): it is a person's to change, not the agent's. Nothing was changed`,
  "reference-picture": (named: string) => `${named} is the record of a reference picture, which says whether the picture may be used (ADR-0095): it is a person's to change, not the agent's. The agent keeps one with pva_save_reference_picture. Nothing was changed`,
  "review-thread": (named: string) => `${named} is a review thread, with what a person said in it (ADR-0080): the file is a person's to change, not the agent's. The agent reads it, and answers the person in the conversation. Nothing was changed`,
  people: (named: string) => `${named} is where a person says whose decisions count (ADR-0127): it is a person's to change, not the agent's. Nothing was changed`,
  cast: (named: string) => `${named} is where a series or a film says who plays what (ADR-0052): the agent changes it with pva_cast, not by its file. Nothing was changed`,
  location: (named: string) => `${named} is the record of a place (ADR-0133): the agent makes one with pva_create_place and changes it with pva_update_place, not by its file. Nothing was changed`,
  character: (named: string) => `${named} is the record of a character (ADR-0052): the agent makes and changes it with pva_create_character and pva_update_character, not by its file. Nothing was changed`,
  place: (named: string) => `${named} is where the operator's settings are read (ADR-0073): no folder is made there by the agent. Nothing was changed`,
  prices: (named: string) => `${named} is where a person says what is paid (ADR-0115): it is a person's to change, not the agent's. Nothing was changed`,
  link: (named: string) => `${named} is a link that a person has the settings of a folder read through (ADR-0140): it is a person's to take away, not the agent's. Nothing was changed`,
  "no-settings": (named: string) => `${named} ${NO_SETTINGS}`,
};

/** Whether a path is that of settings in a project, in a level's folder or in any other. */
const isOfSettings = (root: string, place: string): boolean => guardedName(path.basename(place)) === SETTINGS && (partsOf(root, place) ?? []).length > 1;

/** What a change would have a file hold: null for gone. Bytes are made a text by whoever reads what they say, and by nobody else. */
const heldBy = (change: FileChange): Buffer | string | null => (typeof change.after === "function" ? change.after() : change.after);
/** The same, as the text that settings are read by. */
const textOf = (change: FileChange): string | null => {
  const held = heldBy(change);
  return held === null ? null : textHeld(held);
};

/** Refused by the names of the changes' own paths. */
function refusedByName(root: string, change: FileChange, named: string): string | null {
  const library = realPathOfSync(path.resolve(root));
  const places = placesOf(library, root, change);
  if (places.some((place) => isPeople(library, place))) return refusals.people(named);
  for (const place of places) {
    const record = recordOf(library, place, personsRecordOn);
    if (record) return refusals[record.record](named);
    if (throughSettings(library, place)) return refusals.place(named);
    if (!change.folder && isOfSettings(library, place) && isNoSettings(place)) return refusals["no-settings"](named);
  }
  for (const place of places) {
    // Of any folder of a project, a level's or not: one set aside is a level's again when a person renames it.
    if (!isOfSettings(library, place)) continue;
    const isLevels = isSettingsPlace(library, place);
    // The link that a folder's settings are read through, in one that is kept: what it leads to is told by it alone.
    if (change.after === null && !change.folder && !change.moved && !isLevels && isLinked(path.dirname(place))) return refusals.link(named);
    if (change.folder) {
      if (isLevels) return refusals.place(named);
      continue;
    }
    // In a unit, or a folder that is no level, no mode is read: it is held as it would be where one is, its project's where it says none.
    const files = modeSettingsAt(library, place);
    const why = settingsChange(named, textIn(place), textOf(change), { above: (files?.slice(1) ?? [path.join(library, partsOf(library, place)![0]!, SETTINGS)]).map(textIn), says: files !== null || !change.moved, modeBy: parseYaml });
    if (why !== null) return why;
  }
  return null;
}

/** Refused by a name of the library that leads, through a link, to where the change is made. */
function refusedByLink(names: GuardedLibrary, change: FileChange, named: string): string | null {
  const real = realPathOfSync(path.resolve(change.absolute));
  const settings: string[] = [];
  for (const { record, place } of guardedAt(names, real)) {
    if (record === "cut-record" || record === "reference-picture" || record === "prices" || record === "review-thread" || record === "people" || record === "cast" || record === "location" || record === "character") return refusals[record](named);
    if (record === "settings") settings.push(place);
  }
  for (const place of settings) {
    if (change.folder) return refusals.place(named);
    const origin = names.names.get(place)?.origin;
    if (origin && isNoSettings(origin)) return refusals["no-settings"](named);
    const written = { real, text: textOf(change) };
    const says = setsMode(names, place);
    if (says) {
      const why = modeChange(named, modeAt(names, place), modeAt(names, place, written));
      if (why !== null) return why;
    }
    const why = settingsChange(named, textAt(names, place), textAt(names, place, written), { says: false });
    if (why !== null) return why;
  }
  const made = refusedToMake(names, real);
  return made === null ? null : `${named} ${made}`;
}

const namedIn = (root: string, change: FileChange): string => change.named ?? path.relative(root, change.absolute).split(path.sep).join("/");

/**
 * Whether the request's credential may write `changes`: a person's may make
 * any; the agent's is refused a change of a cut's record, of a reference
 * picture's, and one of a settings.yaml that changes the operator's mode,
 * whichever of its names is written. Asked before anything is changed. The one
 * place the file routes and `PUT …/file/*` ask it.
 */
export async function refusedToAgent(
  root: string, request: Pick<FastifyRequest, "principal">, changes: readonly FileChange[], looks: Looks = {},
): Promise<OperatorRefusal | null> {
  if (originOf(request) === "human") return null;
  for (const change of changes) {
    const named = namedIn(root, change);
    const message = refusedByName(root, change, named) ?? refusedByLink(await (looks.library ??= guardedNames(root)), change, named);
    if (message) return { path: named, message };
  }
  const decides = whoDecidesRefused(await (looks.library ??= guardedNames(root)), root, changes);
  if (decides) return decides;
  for (const change of changes) {
    const kept = carried(await (looks.library ??= guardedNames(root)), [entryAt(change.absolute), realPathOfSync(path.resolve(change.absolute))], namedIn(root, change), { brings: () => !change.folder && change.after !== null && saysSpend(heldBy(change)!) });
    if (kept) return kept;
  }
  return null;
}

/**
 * The same for a move (`to`) or a delete (null) of `from`: by what is in it
 * (`changesOfTree`), and by the names of the library that would then be read
 * from another file, from none, or from one where there was none, whatever is
 * taken: the file, a folder that holds it, or a link on the way to it. `named`
 * says a path as the request would.
 */
export async function refusedMove(
  root: string, request: Pick<FastifyRequest, "principal">, from: string, to: string | null, named: (absolute: string) => string, looks: Looks = {},
): Promise<OperatorRefusal | null> {
  if (originOf(request) === "human") return null;
  const library = realPathOfSync(path.resolve(root));
  // By the folder, whatever is in it: what is moved there is read there, and one gone says of a shared channel that it is none.
  for (const place of [from, ...(to === null ? [] : [to])]) {
    if (placesOf(library, root, { absolute: place, after: null }).some((each) => isPeople(library, each))) return { path: named(place), message: refusals.people(named(place)) };
  }
  for (const change of await changesOfTree(root, from, to)) {
    const as = named(change.absolute);
    const message = refusedByName(root, change, as);
    if (message) return { path: as, message };
  }
  const before = await (looks.library ??= guardedNames(root));
  const after = await (looks.after ??= guardedNames(root, { taken: entryAt(from), put: to === null ? null : entryAt(to) }, before));
  const settings = new Set<string>();
  const inLibrary = (place: string): string => path.relative(before.root, place).split(path.sep).join("/");
  for (const change of await changedNames(before, after, { strict: true })) {
    if (change.mark !== undefined) {
      return { path: named(from), message: `${named(from)} moved or deleted would change whether ${inLibrary(change.mark)} is a film or a channel, and nothing in it would be read as it was (ADR-0073): that is a person's to do, not the agent's. Nothing was changed` };
    }
    if (change.came !== undefined) {
      return { path: named(from), message: `${named(from)} would be read as ${inLibrary(change.came)} with what only a person or the engine puts there (${change.record}) already in it (ADR-0073). A new one is made with the tool that makes it, and what goes in it is put there after; to bring back one that was set aside, ask the person. Nothing was changed` };
    }
    const { record } = (change.before ?? change.after)!;
    if (change.left !== undefined) {
      return { path: named(from), message: `${named(from)} would leave ${inLibrary(change.left)} where it is not read as what it is, with a person's file in it that the agent may not change (ADR-0073). Ask the person to set it aside; the agent may rename it, or move it to another place of the same kind. Nothing was changed` };
    }
    const as = change.before || to === null ? named(from) : named(to);
    if (record === "cut-record" || record === "reference-picture" || record === "prices" || record === "review-thread" || record === "people" || record === "cast" || record === "location" || record === "character") return { path: as, message: refusals[record](as) };
  }
  // A level that comes or goes has a mode too: that of what it is in, where it has no settings.
  for (const [place, { record }] of [...before.names, ...after.names]) if (record === "settings") settings.add(place);
  for (const place of settings) {
    const [then, now] = [before.names.get(place), after.names.get(place)];
    if (then?.origin === now?.origin) continue;
    if ([then, now].some((each) => each?.origin && isNoSettings(each.origin))) return { path: named(from), message: refusals["no-settings"](named(from)) };
    // What is read where a level is, or was, is the mode it was: one that has another than its channel's stays where it is.
    if (setsMode(before, place)) {
      const why = modeChange(named(from), modeAt(before, place), modeAt(after, place));
      if (why !== null) return { path: named(from), message: why };
    }
    const why = settingsChange(named(from), textAt(before, place), textAt(after, place), { says: false });
    if (why !== null) return { path: named(from), message: why };
  }
  const mode = to === null ? null : freerMoved(before, after, entryAt(from), entryAt(to), named(from));
  if (mode !== null) return { path: named(from), message: mode };
  const kept = to === null ? null : keptHeld(before, after, entryAt(from), entryAt(to));
  if (kept !== null) return { path: named(from), message: `${named(from)} ${kept}` };
  // Who decides in a film's units, as they would be read after it (ADR-0136).
  const decides = whoDecidesChange(before, named(from), { op: { taken: entryAt(from), put: to === null ? null : entryAt(to) } });
  if (decides !== null) return { path: named(from), message: decides };
  const held = await refusedByBudget(before, after, to === null);
  if (held !== null) return { path: named(from), message: `${named(from)} ${held}` };
  return carried(before, [entryAt(from), ...(to === null ? [] : [entryAt(to)])], named(from), { brings: to !== null, ...(to === null ? {} : { moved: entryAt(from) }) });
}

/**
 * What the settings say of a folder that is now a level at `to`, and of each in
 * it, where they are read through a link, for the person who moved it there from
 * `from`, where it was none: the file they are read from was not held meanwhile
 * (ADR-0140). None where it was a level.
 */
export function linkedSettingsOf(root: string, levelDir: string, from: string, to: string): LinkedSettings[] {
  const library = realPathOfSync(path.resolve(root));
  const at = (place: string): string => path.relative(library, place).split(path.sep).join("/");
  const [was, is] = [entryAt(from), entryAt(to)];
  if (levelAt(library, was) !== null || !isFolder(is)) return [];
  const told: LinkedSettings[] = [];
  const look = (folder: string, deep: number): void => {
    if (levelAt(library, folder) !== null && isLinked(folder)) {
      const settings = path.join(folder, SETTINGS);
      const real = realPathOfSync(settings);
      told.push({ path: path.relative(realPathOfSync(levelDir), settings).split(path.sep).join("/"), file: partsOf(library, real) === null ? null : at(real), ...saidIn(settings) });
    }
    if (deep === 0) return;
    for (const name of readdirSync(folder)) if (isFolder(path.join(folder, name)) && isOnWay(library, path.join(folder, name))) look(path.join(folder, name), deep - 1);
  };
  look(is, 4);
  return told;
}
/** Whether a folder is a level, or one that levels are in. */
const isOnWay = (library: string, folder: string): boolean => levelAt(library, folder) !== null || levelAt(library, path.join(folder, "a")) !== null;

/** What the settings in a file say of the mode, the budget and who reviews a layout sheet; null for nothing. `problem`: what of it cannot be told, and what then holds. */
function saidIn(file: string): Omit<LinkedSettings, "path" | "file"> {
  const nothing = { mode: null, budget: null, sheet: null };
  if (!existsSync(file)) return { ...nothing, problem: "the link leads to nothing: no settings are read" };
  const text = textIn(file);
  let doc: unknown;
  try {
    doc = text === null || declaresNothing(text) ? {} : parseYaml(text);
  } catch {
    doc = undefined;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return { mode: "guarded", budget: null, sheet: "review", problem: "the file cannot be read as settings: the tools hold the agent, a person reviews the layout sheet, and nothing is paid until it can" };
  const budget = envelopeFromSettings(doc);
  const mode = agentModeOfFiles([file], parseYaml);
  const sheet = sheetApprovalOfFiles([file], parseYaml);
  const problems = [...(budget === null && ((doc as { budget?: unknown }).budget ?? null) !== null ? ["its budget has no limitMicros that is a whole number from 0 up: nothing is paid until it has"] : []), ...(sheet.why === null ? [] : [`it ${sheet.why}: a person reviews the layout sheet`])];
  return {
    mode: mode.from === null ? null : mode.mode, budget: budget === null ? null : { limitMicros: budget.limitMicros, currency: budget.currency },
    sheet: sheet.from === null ? null : sheet.approval, problem: problems.length === 0 ? null : problems.join("; "),
  };
}

// ── What a unit may spend, wherever it goes (ADR-0115) ──────────────────────

/** What the settings of a level say of a budget, as the file is on the disk now. */
const budgetOf = (level: { origin: string | null }): string | null =>
  (level.origin === null ? null : budgetInSettings(textIn(path.join(level.origin, SETTINGS))));

/** Which level's budget one is held to: the nearest whose settings say one, of its own and of what it is in; null for none. */
function budgetOver(look: GuardedLibrary, place: string): string | null {
  for (let at = place; ; at = path.dirname(path.dirname(at))) {
    const level = look.levels.get(at);
    if (!level) return null;
    if (budgetOf(level) !== null) return look.disk.key(level.origin!);
    if (path.dirname(at) === look.root) return null;
  }
}

/**
 * Why the agent may not make the move or the delete that `before` becomes
 * `after` by, for the budgets of the levels it moves; null when it may. One that
 * takes a level whose own settings say a budget was refused before, as a change
 * of those settings, wherever they are. Refused here is one that has a level held
 * to another budget than it was, another level's, or none; and a delete of a unit that is held to one and has spent: what it spent
 * would count no more, and one made again under its name would begin anew.
 */
async function refusedByBudget(before: GuardedLibrary, after: GuardedLibrary, isDelete: boolean): Promise<string | null> {
  const inLibrary = (place: string): string => path.relative(before.root, place).split(path.sep).join("/");
  /** Where each folder is read as a level after it; a link may give one more names than one. */
  const nowAt = new Map<string, string[]>();
  for (const { origin, place } of after.levels.values()) if (origin !== null) nowAt.set(after.disk.key(origin), [...(nowAt.get(after.disk.key(origin)) ?? []), place]);
  for (const level of before.levels.values()) {
    if (level.kind === "library") continue;
    const at = nowAt.get(before.disk.key(level.real)) ?? [];
    if (at.includes(level.place)) continue;
    // Where it comes to be read, and not another name that a link gave it before: that one is as it was.
    const now = at.filter((place) => before.levels.get(place)?.real !== level.real);
    const what = inLibrary(level.place);
    const ask = "what may be spent is a person's to say, not the agent's: ask them to do it. Nothing was changed";
    const was = budgetOver(before, level.place);
    if (now.length === 0 ? was === null : now.every((place) => budgetOver(after, place) === was)) continue;
    // One deleted is held to nothing any more: that counts where it spent, and its ledger goes with it.
    if (isDelete && now.length === 0 && !(level.kind === "episode" && (await hasSpent(level.real)))) continue;
    return `would ${isDelete ? `delete ${what} with what it has spent of its budget` : `have ${what} held to another budget than it is, or to none`} (ADR-0115): ${ask}`;
  }
  return null;
}

/** Whether anything was spent or set aside in a unit's own ledger; one that cannot be read may have. */
const hasSpent = (dir: string): Promise<boolean> =>
  readBudget(dir).then(({ committedMicros, otherCurrencies, counts }) => committedMicros > 0 || otherCurrencies !== undefined || counts.unpriced > 0, () => true);

/** What was spent before the ledger, taken in before a change of the file it is in, or a move (`moved`) of its unit; refused where it cannot be read. */
function carried(names: GuardedLibrary, places: readonly string[], named: string, { brings, moved }: { brings: boolean | (() => boolean); moved?: string }): OperatorRefusal | null {
  try {
    for (const place of places) carryTouched(names, place, { brings });
    if (moved !== undefined) carryMoved(names, moved);
    return null;
  } catch (error) {
    return { path: named, message: `${named} was not changed: ${(error as Error).message}` };
  }
}

/** The changes of a request, judged together by who decides after them (ADR-0136); each as it is where its links lead. */
function whoDecidesRefused(look: GuardedLibrary, root: string, changes: readonly FileChange[]): OperatorRefusal | null {
  const [first] = changes;
  if (!first) return null;
  const writes = changes.flatMap((change) => {
    const real = realPathOfSync(path.resolve(change.absolute));
    // A folder says nothing, but by a declaration's name or a manifest's, where none can then be read.
    if (change.folder) return isReadForIt(real) ? [{ real, content: undefined }] : [];
    // A kept text is read only for a file that is judged by it.
    return [{ real, content: typeof change.after === "function" && !isReadAt(look, real) ? undefined : heldBy(change) }];
  });
  const named = namedIn(root, changes.find((change) => isReadForIt(realPathOfSync(path.resolve(change.absolute)))) ?? first);
  const message = whoDecidesChange(look, named, { writes });
  return message === null ? null : { path: named, message, decides: true };
}

/** The refusal, as the file routes send it: 403 `operator` (level-files.schema.json: FileRefusal). */
export function refuseToAgent(reply: FastifyReply, refusal: OperatorRefusal): FastifyReply {
  return refuse(reply, 403, "operator", refusal.message, { path: refusal.path });
}

/** The bytes of a regular file, what was opened being looked at and not waited for; null for anything else, and for one that cannot be read. */
async function bytesOf(file: string): Promise<Buffer | null> {
  const opened = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  try {
    return opened && (await opened.stat()).isFile() ? await opened.readFile() : null;
  } catch {
    return null;
  } finally {
    await opened?.close();
  }
}

/**
 * The changes a move or a delete of a folder makes to the files that matter
 * here: each cut record, reference picture's record and settings.yaml under `from` is gone, and, for a
 * move, is at its place under `to` with the same text. A file that is not a
 * folder is itself.
 *
 * A record whose unit's folder is `from` or inside it is not judged here, but
 * by the whole library as it would be (`changedNames`): the unit travels whole
 * to a place of its kind, or is deleted whole, and one that comes to such a
 * place from elsewhere is refused. Its
 * `artifacts` folder alone, or the record alone, is still a change: taken
 * away, it leaves a cut with nothing to compare; brought into another unit,
 * a cut with a record the agent chose.
 *
 * A cast in a folder goes with it, and is no change here: a folder that comes to
 * be a level with one in it is told by the whole library too.
 *
 * A character's record is one unless the level it is of goes with it: that is
 * told by the whole library, as a cast is.
 *
 * A review thread is one unless the unit it is of is renamed, to a unit's place
 * of the same kind, or deleted, whole: set aside with its folder, or brought from
 * there, what is said in it could have been changed meanwhile.
 *
 * A reference picture's record is no change only when its level is renamed:
 * `from` and `to` are both the folder of a series, or of an episode, a scene
 * or a shot, and the record is that level's or one's inside it. It is read
 * there as it was, with the versions kept of it. Gone with its level, or taken
 * where no level is, it is a change: nothing would say what the picture is.
 */
async function changesOfTree(root: string, from: string, to: string | null): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  const library = realPathOfSync(path.resolve(root));
  const add = async (file: string): Promise<void> => {
    const link = await fs.lstat(file).then((stat) => stat.isSymbolicLink(), () => false);
    const moved = path.resolve(file) !== path.resolve(from) ? { moved: true as const } : {};
    changes.push({ absolute: file, after: null, ...(link ? { entry: true as const } : {}), ...moved });
    if (to !== null) {
      const put = path.join(to, path.relative(from, file));
      // What it holds is asked only where settings are read, and of a regular file alone: elsewhere its place says all.
      const isRead = placesOf(library, root, { absolute: put, after: null }).some((place) => isOfSettings(library, place));
      changes.push({ absolute: put, after: isRead ? await bytesOf(file) : "", ...moved });
    }
  };
  /** Whether `file` is at a unit's record place, and that unit's folder is `from` or inside it. */
  const travelsWithItsUnit = (file: string): boolean => {
    const parts = path.resolve(file).split(path.sep);
    const record = CUT_RECORD_PATH.split("/");
    if (parts.slice(-record.length).map(guardedName).join("/") !== CUT_RECORD_PATH) return false;
    const unit = parts.slice(0, -record.length).join(path.sep);
    const inside = path.relative(path.resolve(from), unit);
    return !inside.startsWith("..") && !path.isAbsolute(inside);
  };
  const levelOf = (folder: string) => levelAt(library, realPathOfSync(folder));
  const renamed = to !== null && levelOf(from) !== null && levelOf(from) === levelOf(to);
  /** Whether `file` is a reference picture's record of a level that is renamed, or of one inside it. */
  const travelsWithItsLevel = (file: string): boolean => {
    if (!renamed || !isReferenceRecord(library, realPathOfSync(file))) return false;
    const holder = path.dirname(path.dirname(file));
    return levelOf(path.basename(holder) === REVISIONS_DIR ? path.dirname(holder) : holder) !== null;
  };
  /** Whether the unit whose review thread `file` is goes with it: renamed, or deleted, whole. */
  const goesWithItsUnit = (file: string): boolean => {
    const inside = path.relative(path.resolve(from), path.dirname(path.dirname(path.resolve(file))));
    return (to === null || renamed) && !inside.startsWith("..") && !path.isAbsolute(inside);
  };
  /** A review thread where it is, or where it would be. */
  const isThreadHere = (file: string): boolean =>
    [file, ...(to === null ? [] : [path.join(to, path.relative(from, file))])]
      // Asked of the disk only where the names say it may be one: a unit holds many files.
      .some((each) => isThreadName(path.basename(each)) && guardedName(path.basename(path.dirname(entryAt(each)))) === REVIEWS_DIR && isThread(library, entryAt(each)));
  /** Whether `file`, a file or a folder, has the place of a record where it is or where it would be, and the level that is of is not what is moved: a level takes its own with it, and one that comes with some is told by the level (`came`). */
  const isRecordMoved = (file: string): boolean =>
    isPersonsName(path.basename(file)) && [file, ...(to === null ? [] : [path.join(to, path.relative(from, file))])].some((each) => {
      const entry = entryAt(each);
      const record = recordOf(library, entry, personsRecordAt);
      if (!record) return false;
      const up = partsOf(library, entry)!.length - record.level;
      const inside = path.relative(path.resolve(from), path.resolve(file, ...Array<string>(up).fill("..")));
      return inside.startsWith("..") || path.isAbsolute(inside);
    });
  const stat = await fs.lstat(from).catch(() => null);
  if (!stat) return changes;
  if (!stat.isDirectory()) {
    await add(from);
    return changes;
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      // What a record said before is kept in a folder of its name, that of one deleted since too: it goes as the record does.
      if (entry.isDirectory() && namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) changes.push({ absolute: file, after: null });
      } else if (entry.isDirectory()) {
        // A folder by a record's name takes its place, whatever is in it.
        if (isRecordMoved(file)) await add(file);
        await walk(file);
      }
      else if (guardedName(entry.name) === SETTINGS) await add(file);
      else if (namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) await add(file);
      }
      else if (isThreadHere(file)) {
        if (!goesWithItsUnit(file)) await add(file);
      }
      else if (guardedName(entry.name) === path.basename(CUT_RECORD_PATH)) {
        if (!travelsWithItsUnit(file)) await add(file);
      }
      else if (isRecordMoved(file)) await add(file);
    }
  };
  // The folder itself: it may be, or go, where a record is read.
  await add(from);
  await walk(from);
  return changes;
}

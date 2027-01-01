// ---------------------------------------------------------------------------
// This copy's person, and what they decided with a key they no longer have
// ---------------------------------------------------------------------------
// A person is their operator key (ADR-0121). With another key, what they decided
// before does not verify any more, on their own copy too: stages wait again,
// takes they chose are not held. So whoever replaces it says, with the new
// key, which decisions the old one shows to be theirs (`replaceKey`), and a
// studio that finds itself with another key says how many do not count
// (`noticeKey`), and goes on.
//
// The old key is never deleted, written over or said. What it shows is all it
// can: were it taken by somebody, what they signed with it is among it.
// ---------------------------------------------------------------------------

import { randomBytes } from "node:crypto";
import { copyFileSync, constants, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, isLevelName, projectKind } from "@studio/contracts/src/layout.mjs";
import { readOperatorKey } from "@studio/contracts/src/operator-key.mjs";
import { keepPerson, peopleOf, personBeside, validatePeople, vouching, whyNotVouched, type KeyReplaced, type PersonHere } from "@studio/contracts/src/people.mjs";
import { NoPersonKeys, personKeyOf, whyNoPersonKeys } from "@studio/contracts/src/person-key.mjs";
import { SHEET_REVIEW_PATH } from "@studio/contracts/src/sheet-reviews.mjs";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

/** What a studio reads at its start, at most, to say how many decisions do not count: the rest is said to be more. */
export const MOST_READ = { units: 500, bytes: 64 * 1024 * 1024 };

// ── The decisions of a library ──────────────────────────────────────────────

interface Decision {
  unit: string;
  where: string;
  record: Record<string, unknown>;
  /** Where it was read, for a person: its file in the library, and its line in a journal. */
  file: string;
  line?: number;
}

/** What was not read, or cannot be carried over, by its file in the library, and its line in a journal. */
export interface LeftOut {
  file: string;
  line?: number;
  why: string;
}

const isMissing = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
const isFolder = (dir: string): boolean => {
  try {
    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false; // a link that leads back to itself, or nowhere
  }
};
/** The folders in one of a library, by their names; one that cannot be read is said. */
function folders(root: string, reading: Reading, ...at: string[]): string[] {
  try {
    return readdirSync(join(root, ...at)).filter((name) => isLevelName(name) && isFolder(join(root, ...at, name))).sort();
  } catch (error) {
    if (!isMissing(error)) reading.leave(join(...at), `it cannot be read (${(error as NodeJS.ErrnoException).code})`);
    return [];
  }
}

/** How much of a library is read: null for all of it. */
type Limit = { units: number; bytes: number } | null;

/** What is left of what may be read, and whether something was left out. */
class Reading {
  more = false;
  readonly left: LeftOut[] = [];
  private units = 0;
  private bytes = 0;
  constructor(private readonly root: string, private readonly most: Limit) {}
  leave(file: string, why: string, line?: number): void {
    this.more = true;
    this.left.push({ file: placed(file), ...(line === undefined ? {} : { line }), why });
  }
  unit(): boolean {
    this.units += 1;
    return this.may(this.units, this.most?.units);
  }
  /** The text of a plain file of the library; null when there is none, or it may not be read any more. One that cannot be is said. */
  text(file: string): string | null {
    try {
      const size = statSync(join(this.root, file), { throwIfNoEntry: false })?.size;
      if (size === undefined || !this.may(this.bytes + size, this.most?.bytes)) return null;
      this.bytes += size;
      return readHeldTextSync(basename(file) === basename(JOURNAL_RELATIVE_PATH) ? "journal" : "record", join(this.root, file));
    } catch (error) {
      if (!isMissing(error)) this.leave(file, `it cannot be read (${(error as NodeJS.ErrnoException).code ?? "no plain file"})`);
      return null;
    }
  }
  /** What a text of JSON says; undefined, and said, when it is none. */
  json(file: string, text: string, line?: number): unknown {
    try {
      return JSON.parse(text);
    } catch {
      this.leave(file, "it is not JSON, so what it said is not known", line);
      return undefined;
    }
  }
  private may(n: number, most: number | undefined): boolean {
    if (most === undefined || n <= most) return true;
    this.more = true;
    return false;
  }
}

const placed = (file: string): string => file.split("\\").join("/");
/** An event's id as the engine makes one, or near it. */
const EVENT_ID = /^[\x21-\x7e]{1,64}$/;

/** Every record of a project that says a person signed it, wherever one is kept, with where it was read. */
function* decisionsIn(root: string, project: string, reading: Reading): Generator<Decision> {
  const film = projectKind(root, project) === "film";
  const signed = (record: unknown, where: string, file: string, line?: number): Decision[] => {
    const { origin, signature, episode } = (typeof record === "object" ? record ?? {} : {}) as Record<string, unknown>;
    return origin === "human" && typeof signature === "string" ? [{ unit: String(episode), where, record: record as Record<string, unknown>, file, ...(line === undefined ? {} : { line }) }] : [];
  };
  const one = (file: string, of: (doc: unknown) => unknown = (doc) => doc): Decision[] => {
    const text = reading.text(file);
    return text === null ? [] : signed(of(reading.json(file, text)), placed(relative(project, file)), file);
  };
  const [outer, inner] = film ? [SCENES_CONTAINER, SHOTS_CONTAINER] : [SERIES_CONTAINER, EPISODES_CONTAINER];
  const levels = folders(root, reading, project, outer);
  const units = levels.flatMap((level) => [...(film ? [join(project, outer, level)] : []), ...folders(root, reading, project, outer, level, inner).map((unit) => join(project, outer, level, inner, unit))]);
  for (const unit of film ? [project, ...units] : units) {
    if (!reading.unit()) return;
    const journal = join(unit, JOURNAL_RELATIVE_PATH);
    for (const [i, line] of (reading.text(journal) ?? "").split(/\r?\n/).entries()) {
      if (line.trim() === "") continue;
      const event = reading.json(journal, line, i + 1);
      if (event === undefined) continue;
      if (event === null || typeof event !== "object" || Array.isArray(event)) {
        reading.leave(journal, "it is no event, so what it said is not known", i + 1);
        continue;
      }
      // By its id, where it has one; one that has none, or no such one, is told by its place, and counts as it did.
      const { id, data } = event as { id?: unknown; data?: unknown };
      yield* signed(data, typeof id === "string" && EVENT_ID.test(id) ? id : `${placed(relative(project, journal))}:${i + 1}`, journal, i + 1);
    }
    yield* one(join(unit, SHEET_REVIEW_PATH));
  }
  if (film) return;
  for (const series of levels) {
    for (const template of folders(root, reading, project, outer, series, "templates")) {
      const at = join(project, outer, series, "templates", template, "references");
      let names: string[] = [];
      try {
        names = readdirSync(join(root, at)).filter((name) => name.endsWith(".json")).sort();
      } catch (error) {
        if (!isMissing(error)) reading.leave(at, `it cannot be read (${(error as NodeJS.ErrnoException).code})`);
      }
      for (const name of names) yield* one(join(at, name), name.endsWith(".withdrawal.json") ? undefined : (doc) => (doc as { approval?: unknown } | null | undefined)?.approval);
    }
  }
}

/** How many decisions of the library nothing shows, with this key, to be anybody's. */
export function unproven(root: string, key: string, most: Limit = MOST_READ): { decisions: number; more: boolean } {
  const reading = new Reading(root, most);
  let decisions = 0;
  for (const project of folders(root, reading)) {
    const people = peopleOf(root, project, { key, warn: () => {} });
    for (const { record } of decisionsIn(root, project, reading)) if (people.standingOf(record).standing === "unproven") decisions += 1;
  }
  return { decisions, more: reading.more };
}

// ── Who it is ───────────────────────────────────────────────────────────────

/** This copy's person's key, or why there is none. */
function whoHolds(key: string): { key: string } | { key: null; why: string } {
  try {
    return { key: personKeyOf(key) };
  } catch (error) {
    return { key: null, why: (error as Error).message };
  }
}

/** The person of this copy, as a client is told it. */
export function personHere(keyFile: string, key: string): PersonHere {
  const kept = personBeside(keyFile);
  return { ...whoHolds(key), name: kept?.name ?? null, replaced: kept?.replaced ?? null };
}

/** Keep what they call themselves; null for nothing. Throws when it is no name. */
export function namePerson(keyFile: string, key: string, name: string | null): PersonHere {
  const given = name === null ? null : name.normalize("NFC").trim();
  const [wrong] = validatePeople("PersonChange", { name: given });
  if (wrong) throw new Error(`that is no name to be shown by: ${wrong.message}`);
  keepPerson(keyFile, { key: whoHolds(key).key, name: given, replaced: personBeside(keyFile)?.replaced ?? null });
  return personHere(keyFile, key);
}

/**
 * Notice, as a studio starts, that its operator key is not the one it had:
 * `made` when it has just made it, there being none. What was decided with the
 * one before is counted, and kept to be said until it counts again. Answers
 * what to say, or null.
 */
export function noticeKey({ root, keyFile, key, made, now = new Date(), most = MOST_READ }: {
  root: string; keyFile: string; key: string; made: boolean; now?: Date; most?: Limit;
}): KeyReplaced | null {
  const before = personBeside(keyFile);
  const { key: who } = whoHolds(key);
  // One that no person's key is made of leaves no trace beside it, by which it could be guessed: two of those are not told apart.
  const changed = made || (before !== null && before.key !== who);
  let replaced: KeyReplaced | null = null;
  if (changed || before?.replaced) {
    const { decisions, more } = unproven(root, key, most);
    if (decisions > 0) replaced = { at: changed ? now.toISOString() : before!.replaced!.at, decisions, more };
  }
  const next = { key: who, name: before?.name ?? null, replaced };
  if (before === null || JSON.stringify(next) !== JSON.stringify({ key: before.key, name: before.name, replaced: before.replaced })) keepPerson(keyFile, next);
  return replaced;
}

/** What to show a person of it. */
export const keyReplacedSaid = ({ decisions, more }: KeyReplaced): string =>
  `the operator key is not the one that ${more ? "at least " : ""}${decisions} decision${decisions === 1 ? "" : "s"} of this library ${decisions === 1 ? "was" : "were"} signed with, so ${decisions === 1 ? "it does" : "they do"} not count here: ` +
  "stages approved then wait again, and takes chosen then are not held. With the key before, `vpr person replace-key --old-key-file <file>` carries them over; without it, decide again";

// ── Another key ─────────────────────────────────────────────────────────────

const next = (keyFile: string) => `${keyFile}.next`;
const SET_ASIDE = ".replaced-";
const setAside = (keyFile: string): string[] => readdirSync(dirname(keyFile))
  .filter((name) => name.startsWith(basename(keyFile) + SET_ASIDE)).sort().map((name) => join(dirname(keyFile), name));

export interface KeyReplacing {
  /** Whether the operator key is another than before. */
  replaced: boolean;
  /** The person's key now. */
  key: string;
  /** Where the key before is kept; null when no key was replaced. */
  kept: string | null;
  /** Decisions carried over now, and those that were already. */
  carried: number;
  already: number;
  /** Decisions said to be a person's that neither key shows to be, or that cannot be carried over. */
  unverified: number;
  /** What of the library was not read, or cannot be carried over, and why. */
  left: LeftOut[];
}

type Carried = Pick<KeyReplacing, "carried" | "already" | "unverified" | "left">;

/**
 * Say with `key` that what `from` shows to be this person's is theirs. What is to
 * be said of each channel and film is held to its reader before any is written,
 * and read again after: throws when one would not count, and nothing goes on.
 */
function carry(root: string, from: string, key: string, dryRun: boolean): Carried {
  const count: Carried = { carried: 0, already: 0, unverified: 0, left: [] };
  const old = whoHolds(from).key;
  const writes: { project: string; missing: Decision[]; write(): void }[] = [];
  const reading = new Reading(root, null);
  for (const project of folders(root, reading)) {
    const theirs = peopleOf(root, project, { key: from, warn: () => {} });
    const now = peopleOf(root, project, { key, warn: () => {} });
    const missing: Decision[] = [];
    for (const one of decisionsIn(root, project, reading)) {
      const { standing, by } = theirs.standingOf(one.record);
      const mine = standing === "yours" || (standing === "vouched" && by === old);
      const counts = ["yours", "vouched"].includes(now.standingOf(one.record).standing);
      if (counts && mine) count.already += 1;
      else if (!mine) count.unverified += now.standingOf(one.record).standing === "unproven" ? 1 : 0;
      else {
        const why = whyNotVouched(one);
        if (why === null) missing.push(one);
        else {
          count.unverified += 1;
          reading.leave(one.file, why, one.line);
        }
      }
    }
    if (missing.length > 0) writes.push({ project, missing, ...vouching(root, project, key, missing) });
    count.carried += missing.length;
  }
  if (!dryRun) {
    for (const { write } of writes) write();
    for (const { project, missing } of writes) {
      const now = peopleOf(root, project, { key, warn: () => {} });
      const lost = missing.filter(({ record }) => now.standingOf(record).permits !== true).length;
      if (lost > 0) throw new Error(`${lost} decisions of ${project} would not count with the other key, though it was said that they are yours`);
    }
  }
  return { ...count, left: reading.left };
}

/** A new operator key, whole before it has its name: another program that starts now finds it all or not at all. */
function makeKey(file: string): string {
  writeFileSync(file, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 });
  return readOperatorKey(file)!;
}

/**
 * Replace the operator key by a new one, with what was decided carried over;
 * the one before is kept beside it. Asked again, it goes on where it was
 * stopped; once done, it carries over only what the key before shows and is not
 * yet, and makes no other key but with `again`. With `oldKeyFile` it replaces
 * none: what that key shows is carried over to the one there is.
 */
export function replaceKey({ root, keyFile, again = false, oldKeyFile, dryRun = false, now = new Date() }: {
  root: string; keyFile: string; again?: boolean; oldKeyFile?: string; dryRun?: boolean; now?: Date;
}): KeyReplacing {
  const current = readOperatorKey(keyFile);
  if (current === null) throw new Error("there is no operator key to replace: the gateway makes one when it starts");
  const waiting = existsSync(next(keyFile));
  const before = oldKeyFile !== undefined ? [oldKeyFile] : waiting || again ? [] : setAside(keyFile);
  if (before.length > 0) {
    const mine = personKeyOf(current);
    const left: LeftOut[] = [];
    const counts = before.flatMap((file) => {
      let old: string | null;
      try {
        old = readOperatorKey(file);
      } catch (error) {
        if (oldKeyFile !== undefined) throw error;
        // One set aside that is no key says nothing, and holds up none of the others.
        left.push({ file, why: statSync(file).size === 0 ? "it is empty, and no key can be read from it: move it away" : `no key can be read from it: ${(error as Error).message}` });
        return [];
      }
      if (old === null) throw new Error(`there is no key at ${file}`);
      return old === current ? [] : [carry(root, old, current, dryRun)];
    });
    // What was not read is the same for each key.
    left.push(...(counts[0]?.left ?? []));
    const sum = (what: "carried" | "already") => counts.reduce((total, one) => total + one[what], 0);
    if (!dryRun) keepPerson(keyFile, { key: mine, name: personBeside(keyFile)?.name ?? null, replaced: stillToSay(root, current, now, keyFile) });
    return { replaced: false, key: mine, kept: null, carried: sum("carried"), already: sum("already"), unverified: unproven(root, current, null).decisions, left };
  }
  if (dryRun) {
    // With a key that is nobody's and is written nowhere: what would be carried is told by the one there is.
    const nobody = randomBytes(32).toString("base64url");
    return { replaced: false, key: personKeyOf(nobody), kept: null, ...carry(root, current, nobody, true) };
  }
  const why = whyNoPersonKeys();
  if (why) throw new NoPersonKeys(why);
  const waited = keyWaiting(next(keyFile));
  const made = waited ?? makeKey(next(keyFile));
  const key = personKeyOf(made);
  try {
    carry(root, current, made, true);
  } catch (error) {
    // Refused before anything was said with it: no key is left to wait beside the one there is.
    if (waited === null) rmSync(next(keyFile), { force: true });
    throw error;
  }
  const counts = carry(root, current, made, false);
  const kept = `${keyFile}${SET_ASIDE}${now.toISOString().replace(/[:.]/g, "-")}`;
  // Whole, and never over another: a copy that a stopped run left is of this same key, and stays too.
  if (!setAside(keyFile).some((file) => readFileSync(file).equals(readFileSync(keyFile)))) copyFileSync(keyFile, kept, constants.COPYFILE_EXCL);
  const at = setAside(keyFile).find((file) => readFileSync(file).equals(readFileSync(keyFile)))!;
  renameSync(next(keyFile), keyFile);
  readOperatorKey(keyFile);
  keepPerson(keyFile, { key, name: personBeside(keyFile)?.name ?? null, replaced: null });
  return { replaced: true, key, kept: at, ...counts };
}

/** The key a run that was stopped had made; one it did not write whole is taken away, since nothing was signed with it. */
function keyWaiting(file: string): string | null {
  if (!existsSync(file)) return null;
  try {
    const key = readOperatorKey(file)!;
    personKeyOf(key);
    return key;
  } catch {
    rmSync(file);
    return null;
  }
}

/** What is still to be said of a key replaced before, once some of it was carried over. */
function stillToSay(root: string, key: string, now: Date, keyFile: string): KeyReplaced | null {
  const { decisions, more } = unproven(root, key);
  return decisions === 0 ? null : { at: personBeside(keyFile)?.replaced?.at ?? now.toISOString(), decisions, more };
}

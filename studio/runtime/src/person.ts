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
import { basename, dirname, join } from "node:path";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, isLevelName, projectKind } from "@studio/contracts/src/layout.mjs";
import { readOperatorKey } from "@studio/contracts/src/operator-key.mjs";
import { keepPerson, peopleOf, personBeside, validatePeople, vouchFor, type KeyReplaced, type PersonHere } from "@studio/contracts/src/people.mjs";
import { NoPersonKeys, personKeyOf, whyNoPersonKeys } from "@studio/contracts/src/person-key.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { SHEET_REVIEW_PATH } from "@studio/contracts/src/sheet-reviews.mjs";

/** What a studio reads at its start, at most, to say how many decisions do not count: the rest is said to be more. */
export const MOST_READ = { units: 500, bytes: 64 * 1024 * 1024 };

// ── The decisions of a library ──────────────────────────────────────────────

interface Decision {
  unit: string;
  where: string;
  record: Record<string, unknown>;
}

const folders = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((name) => isLevelName(name) && statSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory()).sort();
  } catch {
    return []; // not there, or not to be read: nothing is said of it
  }
};
/** The units below a container of a level, each by its folder from the project's. */
const below = (project: string, outer: string, inner: string, own: boolean): string[] =>
  folders(join(project, outer)).flatMap((level) => [...(own ? [join(outer, level)] : []), ...folders(join(project, outer, level, inner)).map((unit) => join(outer, level, inner, unit))]);

/** How much of a library is read: null for all of it. */
type Limit = { units: number; bytes: number } | null;

/** What is left of what may be read, and whether something was left out. */
class Reading {
  more = false;
  private units = 0;
  private bytes = 0;
  constructor(private readonly most: Limit) {}
  unit(): boolean {
    this.units += 1;
    return this.may(this.units, this.most?.units);
  }
  /** The text of a plain file; null when there is none, or it may not be read any more. */
  text(file: string): string | null {
    const size = statSync(file, { throwIfNoEntry: false })?.size;
    if (size === undefined || !this.may(this.bytes + size, this.most?.bytes)) return null;
    this.bytes += size;
    try {
      return readRegularFileSync(file).toString("utf-8");
    } catch {
      this.more = true;
      return null;
    }
  }
  private may(n: number, most: number | undefined): boolean {
    if (most === undefined || n <= most) return true;
    this.more = true;
    return false;
  }
}

/** Every record of a project that says a person signed it, wherever one is kept. */
function* decisionsIn(root: string, project: string, reading: Reading): Generator<Decision> {
  const dir = join(root, project);
  const film = projectKind(root, project) === "film";
  const signed = (record: unknown, where: string): Decision[] => {
    const { origin, signature, episode } = (record ?? {}) as Record<string, unknown>;
    return origin === "human" && typeof signature === "string" && typeof episode === "string" && episode.split("/").length === 3 && !episode.split("/").includes("")
      ? [{ unit: episode, where, record: record as Record<string, unknown> }] : [];
  };
  const json = (file: string): unknown => {
    const text = reading.text(join(dir, file));
    try {
      return text === null ? null : JSON.parse(text);
    } catch {
      return null;
    }
  };
  const place = (file: string) => file.split("\\").join("/");
  for (const unit of film ? ["", ...below(dir, SCENES_CONTAINER, SHOTS_CONTAINER, true)] : below(dir, SERIES_CONTAINER, EPISODES_CONTAINER, false)) {
    if (!reading.unit()) return;
    const journal = reading.text(join(dir, unit, JOURNAL_RELATIVE_PATH));
    if (journal !== null) for (const event of parseJournal(journal)) yield* signed(event.data, event.id);
    yield* signed(json(join(unit, SHEET_REVIEW_PATH)), place(join(unit, SHEET_REVIEW_PATH)));
  }
  if (film) return;
  for (const series of folders(join(dir, SERIES_CONTAINER))) {
    for (const template of folders(join(dir, SERIES_CONTAINER, series, "templates"))) {
      const at = join(SERIES_CONTAINER, series, "templates", template, "references");
      let names: string[] = [];
      try {
        names = readdirSync(join(dir, at)).filter((name) => name.endsWith(".json")).sort();
      } catch { /* none */ }
      for (const name of names) {
        const doc = json(join(at, name)) as { approval?: unknown } | null;
        yield* signed(name.endsWith(".withdrawal.json") ? doc : doc?.approval, place(join(at, name)));
      }
    }
  }
}

/** How many decisions of the library nothing shows, with this key, to be anybody's. */
export function unproven(root: string, key: string, most: Limit = MOST_READ): { decisions: number; more: boolean } {
  const reading = new Reading(most);
  let decisions = 0;
  for (const project of folders(root)) {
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
  /** Decisions said to be a person's that neither key shows to be. */
  unverified: number;
}

/** Say with `key` that what `from` shows to be this person's is theirs. */
function carry(root: string, from: string, key: string, dryRun: boolean): Pick<KeyReplacing, "carried" | "already" | "unverified"> {
  const count = { carried: 0, already: 0, unverified: 0 };
  const old = whoHolds(from).key;
  for (const project of folders(root)) {
    const theirs = peopleOf(root, project, { key: from, warn: () => {} });
    const now = peopleOf(root, project, { key, warn: () => {} });
    const found = [...decisionsIn(root, project, new Reading(null))];
    const mine = found.filter(({ record }) => {
      const { standing, by } = theirs.standingOf(record);
      return standing === "yours" || (standing === "vouched" && by === old);
    });
    const missing = mine.filter(({ record }) => !["yours", "vouched"].includes(now.standingOf(record).standing));
    count.unverified += found.filter((one) => !mine.includes(one) && now.standingOf(one.record).standing === "unproven").length;
    count.already += mine.length - missing.length;
    count.carried += dryRun || missing.length === 0 ? missing.length : vouchFor(root, project, key, missing);
  }
  return count;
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
    const counts = before.map((file) => {
      const old = readOperatorKey(file);
      if (old === null) throw new Error(`there is no key at ${file}`);
      return old === current ? { carried: 0, already: 0, unverified: 0 } : carry(root, old, current, dryRun);
    });
    const sum = (what: "carried" | "already") => counts.reduce((total, one) => total + one[what], 0);
    if (!dryRun) keepPerson(keyFile, { key: mine, name: personBeside(keyFile)?.name ?? null, replaced: left(root, current, now, keyFile) });
    return { replaced: false, key: mine, kept: null, carried: sum("carried"), already: sum("already"), unverified: unproven(root, current, null).decisions };
  }
  if (dryRun) {
    // With a key that is nobody's and is written nowhere: what would be carried is told by the one there is.
    const nobody = randomBytes(32).toString("base64url");
    return { replaced: false, key: personKeyOf(nobody), kept: null, ...carry(root, current, nobody, true) };
  }
  const why = whyNoPersonKeys();
  if (why) throw new NoPersonKeys(why);
  const made = keyWaiting(next(keyFile)) ?? makeKey(next(keyFile));
  const key = personKeyOf(made); // before anything is written with it: a runtime that cannot make one says so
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
function left(root: string, key: string, now: Date, keyFile: string): KeyReplaced | null {
  const { decisions, more } = unproven(root, key);
  return decisions === 0 ? null : { at: personBeside(keyFile)?.replaced?.at ?? now.toISOString(), decisions, more };
}

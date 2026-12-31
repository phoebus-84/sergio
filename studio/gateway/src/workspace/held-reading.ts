// ---------------------------------------------------------------------------
// Reading what a level holds without following a link or waiting on anything (ADR-0120)
// ---------------------------------------------------------------------------
// The lists of a level's characters, cast and places read many small records
// that anyone may have written, and look at the files those name. So one
// answer reads through one HeldReading: every step of every path below the
// level is looked at and a link is named, never followed; what is no regular
// file is never opened to be read; and what is read, looked at and hashed is
// counted against one ceiling for the whole answer. A ceiling reached is said
// in the answer's `limits`, and what could not be read in its `problems`.
//
// The level's own folder may be a link its owner made (ADR-0097): it is where
// the paths begin.
// ---------------------------------------------------------------------------

import { constants, copyFile, lstat, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { RECORD_LONGEST, RECORD_MS, RecordNotRead, inTreeOrder, readRecord, type NotReadWhy, type RecordAsked, type RecordCost, type RecordRead } from "@studio/cast";
import type { HeldFile, ReadLimit, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import { readCheckedFile } from "@studio/contracts/src/read-checked.mjs";
import type { Level } from "@studio/contracts/src/research.mjs";
import { contentTypeFor } from "../routes/workspace-files.js";

/** The ceilings of one answer. A test gives smaller ones. */
export const READ_CEILINGS = {
  /** Names read of one folder, and of all of them; a folder is listed once in an answer. */
  entries: 10_000, listed: 40_000,
  characters: 500, forms: 50, releases: 100, roles: 200, places: 500, sets: 50, views: 50,
  // Of one entry.
  clips: 100, "left-out": 100, makers: 50, tags: 100, names: 500, pictures: 200, posed: 500, splats: 10, meshes: 50, stills: 500, pending: 100,
  /** Files and folders looked at, in the whole answer. */
  files: 20_000,
  /** Bytes of the records read, in the whole answer. */
  bytes: 4 * 1024 * 1024,
  /** Milliseconds that reading YAML may take, in the whole answer: a record can be written so that it takes its reader seconds. */
  time: 10_000,
  /** Milliseconds its YAML may wait for a turn to be read, in the whole answer: the process reads a few records at once, whoever asks. */
  waiting: 10_000,
  /** Bytes of released files compared with what a cast pins, in the whole answer. */
  "hashed-bytes": 2 * 1024 * 1024 * 1024,
  /** Problems of one entry, and in the whole answer. */
  "entry-problems": 20, problems: 500,
  /** Bytes of the answer itself, as it is sent. */
  answer: 4 * 1024 * 1024,
} satisfies Record<ReadLimit["what"], number>;
export type Ceilings = Record<ReadLimit["what"], number>;

/** The longest record parsed: a form.json or a set.json; and a character.yaml or a cast.yaml, whose reading costs far more. */
export const RECORD_LIMIT = 512 * 1024;
export const YAML_LIMIT = RECORD_LONGEST;
/** The longest text of a form.json or a set.json that an answer says. */
const TEXT_SAID = 4_000;
/** How long an answer is made without giving the others their turn, in milliseconds. */
const TURN_MS = 15;

type Code = ReadProblem["code"];

/** What is said of a YAML record that was not read. */
const NOT_READ: Record<NotReadWhy, { code: Code; message: string }> = {
  time: { code: "too-costly", message: "it takes too long to read" },
  memory: { code: "too-costly", message: "it takes more memory to read than a record is given" },
  busy: { code: "not-read", message: "the engine was busy with other records, and its turn did not come in time" },
  failed: { code: "unreadable", message: "what reads the records did not begin, or ended by itself" },
};

/** What there is at a path of a level, no link followed. */
export type Look = { is: "file"; bytes: number } | { is: "folder" } | { is: "missing" } | { is: "link" | "not-regular" | "unreadable" | "not-read"; at: string };

/** What a folder holds. */
export interface Listed { found: readonly Named[]; whole: boolean }

/** A name in a folder. */
export interface Named { name: string; is: "file" | "folder" | "link" | "not-regular" }

export type TextRead = { text: string; bytes: Buffer } | { problem: Code; message: string };

const WHAT: Record<"link" | "not-regular" | "unreadable" | "not-read", string> = {
  link: "is a symbolic link: it is not followed, and nothing in it is read",
  "not-regular": "is neither a file nor a folder: it is not read",
  unreadable: "could not be looked at",
  "not-read": "was not looked at: the reading reached its ceiling",
};

/** A path a record names, as names of one folder each; null when it leads up, is a system's, or goes through a hidden name. */
export function namesOf(path: unknown): string[] | null {
  if (typeof path !== "string" || path === "" || path.length > 1024 || /[\\\0]/.test(path) || path.startsWith("/")) return null;
  const names = path.split("/").filter((name) => name !== "" && name !== ".");
  return names.length > 0 && names.every((name) => !name.startsWith(".")) ? names : null;
}

export class HeldReading {
  readonly limits: ReadLimit[] = [];
  readonly problems: ReadProblem[] = [];
  private readonly spent = { files: 0, listed: 0, bytes: 0, time: 0, waiting: 0, "hashed-bytes": 0, answer: 0, problems: 0 };
  private since = performance.now();
  /** Whether a record of this answer was slow to read: its next ones do not stand before others' ordinary ones. */
  private slow = false;

  /** `signal` is that of the client that asked: when it has gone, the reading ends with the signal's reason, wherever it is. */
  constructor(readonly ceilings: Ceilings = READ_CEILINGS, readonly signal?: AbortSignal, /** Whether a person asks, and not the agent. */ private readonly person = false) {}

  /** Say that a ceiling was reached: once for each, with the first place where it was and how many were left out in all, when that is known. */
  reached(what: ReadLimit["what"], at: { at: Level; path: string } | null = null, left: number | null = null): void {
    const said = this.limits.find((limit) => limit.what === what);
    if (!said) this.limits.push({ what, most: this.ceilings[what], left, at: at?.at ?? null, path: at?.path ?? null });
    else said.left = said.left === null || left === null ? null : said.left + left;
  }

  /** Take from a ceiling of the whole answer; false, and nothing taken, when there is no room. */
  take(what: "files" | "listed" | "bytes" | "hashed-bytes" | "answer", much: number, at: { at: Level; path: string } | null = null): boolean {
    this.signal?.throwIfAborted();
    if (this.spent[what] + much > this.ceilings[what]) {
      this.reached(what, at);
      return false;
    }
    this.spent[what] += much;
    return true;
  }

  /** Whether there is room in the answer for one thing more, as it is sent; it is counted when there is. */
  room(at: { at: Level; path: string }, one: unknown): boolean {
    return this.take("answer", Buffer.byteLength(JSON.stringify(one)), at);
  }

  /** Give the others of the process their turn, when this answer has had its own: what it finds already looked at makes it wait for nothing. */
  async breathe(): Promise<void> {
    this.signal?.throwIfAborted();
    if (performance.now() - this.since < TURN_MS) return;
    await turn();
    this.since = performance.now();
  }

  /** Say a problem of an entry, in its list, or beside the list. */
  note(problems: ReadProblem[], problem: ReadProblem): void {
    if (problems !== this.problems && problems.length >= this.ceilings["entry-problems"]) return this.reached("entry-problems", problem, 1);
    if (this.spent.problems >= this.ceilings.problems) return this.reached("problems", problem, 1);
    this.spent.problems += 1;
    problems.push({ ...problem, path: cut(problem.path), message: cut(problem.message) });
  }

  /** Say a problem beside the list. */
  beside(problem: ReadProblem): void {
    this.note(this.problems, problem);
  }

  /** What a YAML record says, read apart from this process's other work; or the problem it is, when it was not read. */
  async record(asked: RecordAsked, at: { at: Level; path: string }): Promise<RecordRead | ReadProblem> {
    const left = this.ceilings.time - this.spent.time;
    const notRead = (why: NotReadWhy, retryMs: number | null = null): ReadProblem => ({
      ...at, code: NOT_READ[why].code, message: `${at.path} was not read: ${NOT_READ[why].message}${retryMs === null ? "" : `. Ask again in ${Math.max(1, Math.ceil(retryMs / 1000))} s: it is tried again then`}`,
    });
    if (left <= 0) return notRead("time");
    let cost: RecordCost | undefined;
    try {
      const read = await readRecord(asked, { ms: Math.min(left, RECORD_MS), waitMs: Math.max(0, this.ceilings.waiting - this.spent.waiting), person: this.person, slow: this.slow, signal: this.signal });
      cost = read;
      return read;
    } catch (error) {
      if (!(error instanceof RecordNotRead)) throw error;
      cost = error.cost;
      if (error.why === "busy") this.reached("waiting", at, 1);
      return notRead(error.why, error.retryMs);
    } finally {
      this.spent.time += cost?.took ?? 0;
      this.spent.waiting += cost?.waited ?? 0;
      this.slow ||= cost?.slow ?? false;
      if (this.spent.time >= this.ceilings.time) this.reached("time");
    }
  }

  /** A level's folder, to read in. */
  async level(at: Level, dir: string): Promise<HeldLevel> {
    return new HeldLevel(this, at, await realpath(dir));
  }
}

const cut = (text: string): string => (text.length > 1000 ? `${text.slice(0, 1000)}…` : text);

export class HeldLevel {
  private readonly looks = new Map<string, Promise<Look>>();
  private readonly listings = new Map<string, Promise<Listed>>();
  private readonly pictures = new Map<string, Promise<readonly string[]>>();

  constructor(readonly reading: HeldReading, readonly at: Level, /** The folder's real path. */ private readonly dir: string) {}

  /** The first of a list, as many as are read; how many were left out is said in the answer's limits. */
  first<T>(what: ReadLimit["what"], list: readonly T[], path: string): T[] {
    const most = this.reading.ceilings[what];
    if (list.length > most) this.reading.reached(what, { at: this.at, path }, list.length - most);
    return list.slice(0, most);
  }

  /** Say a problem of an entry in its list. */
  note(problems: ReadProblem[], code: Code, path: string, message: string): void {
    this.reading.note(problems, this.problem(code, path, message));
  }

  problem(code: Code, path: string, message: string): ReadProblem {
    return { code, at: this.at, path, message };
  }

  /** The problem a look is, for something that should be there: said of the link itself, when one is on the way. */
  problemOf(path: string, look: Exclude<Look, { is: "file" } | { is: "folder" }>): ReadProblem {
    return look.is === "missing" ? this.problem("missing", path, `${path} is not there`) : this.problem(look.is, look.at, `${look.at} ${WHAT[look.is]}`);
  }

  /** What is at a path, looked at step by step from the level's folder: the first that is no folder on the way is what is said. */
  look(names: readonly string[]): Promise<Look> {
    const path = names.join("/");
    let look = this.looks.get(path);
    if (!look) this.looks.set(path, look = this.lookAt(names, path));
    return look;
  }

  private async lookAt(names: readonly string[], path: string): Promise<Look> {
    if (names.length === 0) return { is: "folder" };
    const around = await this.look(names.slice(0, -1));
    if (around.is === "file") return { is: "missing" };
    if (around.is !== "folder") return around;
    if (!this.reading.take("files", 1, { at: this.at, path })) return { is: "not-read", at: path };
    try {
      const entry = await lstat(join(this.dir, ...names));
      if (entry.isSymbolicLink()) return { is: "link", at: path };
      if (entry.isDirectory()) return { is: "folder" };
      return entry.isFile() ? { is: "file", bytes: entry.size } : { is: "not-regular", at: path };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? { is: "missing" } : { is: "unreadable", at: path };
    }
  }

  /** The names in a folder that is one, in order, listed once. `whole` is false when some are not among them: there were too many, or it could not be listed. */
  names(names: readonly string[]): Promise<Listed> {
    const path = names.join("/");
    let listed = this.listings.get(path);
    if (!listed) this.listings.set(path, listed = this.list(names, path));
    return listed;
  }

  private async list(names: readonly string[], path: string): Promise<Listed> {
    const found: Named[] = [];
    let whole = true;
    try {
      for await (const entry of await opendir(join(this.dir, ...names))) {
        if (found.length >= this.reading.ceilings.entries) {
          this.reading.reached("entries", { at: this.at, path });
          whole = false;
        } else if (!this.reading.take("listed", 1, { at: this.at, path })) whole = false;
        if (!whole) break;
        found.push({ name: entry.name, is: entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : entry.isFile() ? "file" : "not-regular" });
      }
    } catch {
      this.reading.signal?.throwIfAborted();
      this.reading.beside(this.problem("unreadable", path, `${path} could not be listed`));
      whole = false;
    }
    return { found: found.sort((a, b) => inTreeOrder(a.name, b.name)), whole };
  }

  /** The names of the pictures lying in a folder, found once: many entries can name the same one. */
  picturesIn(names: readonly string[]): Promise<readonly string[]> {
    const path = names.join("/");
    let found = this.pictures.get(path);
    if (!found) {
      this.pictures.set(path, found = this.names(names).then((listed) => listed.found
        .filter(({ name, is }) => is !== "folder" && !name.startsWith(".") && /\.(?:png|jpe?g|webp|gif|svg)$/i.test(name)).map(({ name }) => name)));
    }
    return found;
  }

  /** The text of a record, when it is a regular file no longer than one is. */
  async text(names: readonly string[], look: { bytes: number }): Promise<TextRead> {
    const path = names.join("/");
    const most = path.endsWith(".json") ? RECORD_LIMIT : YAML_LIMIT;
    if (look.bytes > most) return { problem: "too-large", message: `${path} is ${look.bytes} bytes: a record like it is read up to ${most}` };
    if (!this.reading.take("bytes", look.bytes, { at: this.at, path })) return { problem: "not-read", message: `${path} was not read: the reading reached its ceiling` };
    try {
      // The file that was looked at, opened without waiting and held to the level's folder.
      const bytes = await readCheckedFile(this.dir, join(this.dir, ...names), { maxBytes: most });
      return { text: bytes.toString("utf-8"), bytes };
    } catch {
      // What the system says names the machine's own path.
      return { problem: "unreadable", message: `${path} could not be read` };
    }
  }

  /** A JSON record that is a mapping, or what is wrong with it; null when there is none. */
  async json(names: readonly string[]): Promise<{ doc: Record<string, unknown> } | { wrong: ReadProblem } | null> {
    const path = names.join("/");
    const look = await this.look(names);
    if (look.is === "missing") return null;
    if (look.is === "folder") return { wrong: this.problem("not-regular", path, `${path} is a folder, where a file should be`) };
    if (look.is !== "file") return { wrong: this.problemOf(path, look) };
    const read = await this.text(names, look);
    if ("problem" in read) return { wrong: this.problem(read.problem, path, read.message) };
    try {
      const doc: unknown = JSON.parse(read.text);
      if (doc !== null && typeof doc === "object" && !Array.isArray(doc)) return { doc: doc as Record<string, unknown> };
      return { wrong: this.problem("invalid", path, `${path} is not a record: a mapping was expected`) };
    } catch {
      return { wrong: this.problem("unreadable", path, `${path} is not JSON`) };
    }
  }

  /**
   * A file that a record names, `under` the folder its path is relative to.
   * Null for a path that is not held, or a file that is a link or no file:
   * what is wrong goes to `problems`.
   */
  async file(under: readonly string[], path: unknown, problems: ReadProblem[]): Promise<HeldFile | null> {
    const names = namesOf(path);
    if (!names) {
      this.note(problems, "name", under.join("/"), `a file is named there by a path that is not one of its folder: ${typeof path === "string" ? JSON.stringify(path.slice(0, 100)) : "it is no text"}`);
      return null;
    }
    await this.reading.breathe();
    const all = [...under, ...names];
    const full = all.join("/");
    const look = await this.look(all);
    if (look.is === "file") return { path: full, there: true, bytes: look.bytes, contentType: contentTypeFor(full) };
    this.reading.note(problems, look.is === "folder" ? this.problem("not-regular", full, `${full} is a folder, where a file should be`) : this.problemOf(full, look));
    return look.is === "missing" ? { path: full, there: false, bytes: null, contentType: contentTypeFor(full) } : null;
  }

  /** Copy a file that was looked at to `to`, in a staging of the caller's; false when a link has come on the way to it since: what is at `to` is then not to be used. */
  async copy(names: readonly string[], to: string): Promise<boolean> {
    const from = this.place(names);
    await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    return (await realpath(from).catch(() => null)) === from;
  }

  /** Where a path really is, for what reads the bytes of a file that was looked at. */
  place(names: readonly string[]): string {
    return join(this.dir, ...names);
  }
}

/**
 * A form.json or a set.json as an entry says it: what is not there is null, and
 * what is not of the kind it should be is a problem of the entry, never copied out.
 */
export class Said {
  constructor(private readonly level: HeldLevel, private readonly path: string, private readonly doc: Record<string, unknown>, private readonly problems: ReadProblem[]) {}

  private of<T>(key: string, kind: string, is: (value: unknown) => T | null): T | null {
    const value = this.doc[key];
    if (value === undefined || value === null) return null;
    const said = is(value);
    if (said === null) this.level.note(this.problems, "invalid", this.path, `${this.path}: its ${key} is not ${kind}`);
    return said;
  }

  /** As it is, for what is judged where it is used. */
  raw(key: string): unknown {
    return this.doc[key];
  }

  text(key: string): string | null {
    const text = this.of(key, "a text", (value) => (typeof value === "string" ? value : null));
    if (text === null || text === "") return null;
    if (text.length <= TEXT_SAID) return text;
    this.level.note(this.problems, "too-large", this.path, `${this.path}: its ${key} is ${text.length} characters: one is said up to ${TEXT_SAID}`);
    return null;
  }

  number(key: string): number | null {
    return this.of(key, "a number", (value) => (typeof value === "number" && Number.isFinite(value) ? value : null));
  }

  count(key: string): number | null {
    return this.of(key, "a whole number", (value) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null));
  }

  flag(key: string): boolean | null {
    return this.of(key, "true or false", (value) => (typeof value === "boolean" ? value : null));
  }

  part(key: string): Said | null {
    const doc = this.of(key, "a mapping", recordOf);
    return doc && new Said(this.level, this.path, doc, this.problems);
  }

  /** The first of a list. */
  list(key: string, what: ReadLimit["what"]): unknown[] {
    return this.level.first(what, this.of(key, "a list", (value) => (Array.isArray(value) ? (value as unknown[]) : null)) ?? [], this.path);
  }

  /** The first mappings of a list. */
  parts(key: string, what: ReadLimit["what"]): Said[] {
    return this.list(key, what).flatMap((value) => this.each(key, value));
  }

  /** The first mappings of a mapping, by their names. */
  named(key: string, what: ReadLimit["what"]): [string, Said][] {
    const all = this.of(key, "a mapping", recordOf);
    return all ? this.level.first(what, Object.keys(all), this.path).flatMap((name) => this.each(key, all[name]).map((said) => [name, said] as [string, Said])) : [];
  }

  private each(key: string, value: unknown): Said[] {
    const doc = recordOf(value);
    if (doc) return [new Said(this.level, this.path, doc, this.problems)];
    this.level.note(this.problems, "invalid", this.path, `${this.path}: one of its ${key} is not a mapping`);
    return [];
  }
}

export const recordOf = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

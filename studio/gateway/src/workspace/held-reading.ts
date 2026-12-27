// ---------------------------------------------------------------------------
// Reading what a level holds without following a link or waiting on anything (ADR-NNNN)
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

import { lstat, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inTreeOrder } from "@studio/cast";
import type { HeldFile, ReadLimit, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import { readCheckedFile } from "@studio/contracts/src/read-checked.mjs";
import type { Level } from "@studio/contracts/src/research.mjs";
import { contentTypeFor } from "../routes/workspace-files.js";

/** The ceilings of one answer. A test gives smaller ones. */
export const READ_CEILINGS = {
  /** Names read of one folder. */
  entries: 10_000,
  characters: 500, forms: 50, releases: 100, roles: 200, places: 500, sets: 50, views: 50,
  /** Files and folders looked at, in the whole answer. */
  files: 20_000,
  /** Bytes of the records parsed, in the whole answer. */
  bytes: 8 * 1024 * 1024,
  /** Bytes of released files compared with what a cast pins, in the whole answer. */
  "hashed-bytes": 2 * 1024 * 1024 * 1024,
  problems: 200,
} satisfies Record<ReadLimit["what"], number>;
export type Ceilings = Record<ReadLimit["what"], number>;

/** The longest record parsed: a character.yaml, a cast.yaml, a form.json, a set.json. */
export const RECORD_LIMIT = 512 * 1024;

type Code = ReadProblem["code"];

/** What there is at a path of a level, no link followed. */
export type Look = { is: "file"; bytes: number } | { is: "folder" } | { is: "missing" } | { is: "link" | "not-regular" | "unreadable" | "not-read"; at: string };

/** A name in a folder. */
export interface Named { name: string; is: "file" | "folder" | "link" | "not-regular" }

export type TextRead = { text: string } | { problem: Code; message: string };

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
  private readonly spent = { files: 0, bytes: 0, "hashed-bytes": 0 };

  constructor(readonly ceilings: Ceilings = READ_CEILINGS) {}

  /** Say that a ceiling was reached, once. */
  reached(what: ReadLimit["what"]): void {
    if (!this.limits.some((limit) => limit.what === what)) this.limits.push({ what, most: this.ceilings[what] });
  }

  /** The first of a list, as many as are read; and that there were more. */
  first<T>(what: ReadLimit["what"], list: readonly T[]): T[] {
    if (list.length > this.ceilings[what]) this.reached(what);
    return list.slice(0, this.ceilings[what]);
  }

  /** Take from a ceiling of the whole answer; false, and nothing taken, when there is no room. */
  take(what: "files" | "bytes" | "hashed-bytes", much: number): boolean {
    if (this.spent[what] + much > this.ceilings[what]) {
      this.reached(what);
      return false;
    }
    this.spent[what] += much;
    return true;
  }

  /** Say a problem beside the list. */
  beside(problem: ReadProblem): void {
    if (this.problems.length >= this.ceilings.problems) this.reached("problems");
    else this.problems.push(problem);
  }

  /** A level's folder, to read in. */
  async level(at: Level, dir: string): Promise<HeldLevel> {
    return new HeldLevel(this, at, await realpath(dir));
  }
}

export class HeldLevel {
  private readonly looks = new Map<string, Promise<Look>>();

  constructor(readonly reading: HeldReading, readonly at: Level, /** The folder's real path. */ private readonly dir: string) {}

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
    if (!this.reading.take("files", 1)) return { is: "not-read", at: path };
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

  /** The names in a folder that is one, in order. `whole` is false when some are not among them: there were too many, or it could not be listed. */
  async names(names: readonly string[]): Promise<{ found: Named[]; whole: boolean }> {
    const found: Named[] = [];
    let whole = true;
    const most = this.reading.ceilings.entries;
    try {
      for await (const entry of await opendir(join(this.dir, ...names))) {
        if (found.length >= most) {
          this.reading.reached("entries");
          whole = false;
          break;
        }
        found.push({ name: entry.name, is: entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : entry.isFile() ? "file" : "not-regular" });
      }
    } catch {
      const path = names.join("/");
      this.reading.beside(this.problem("unreadable", path, `${path} could not be listed`));
      whole = false;
    }
    return { found: found.sort((a, b) => inTreeOrder(a.name, b.name)), whole };
  }

  /** The text of a record, when it is a regular file no longer than one is. */
  async text(names: readonly string[], look: { bytes: number }): Promise<TextRead> {
    const path = names.join("/");
    if (look.bytes > RECORD_LIMIT) return { problem: "too-large", message: `${path} is ${look.bytes} bytes: a record is read up to ${RECORD_LIMIT}` };
    if (!this.reading.take("bytes", look.bytes)) return { problem: "not-read", message: `${path} was not read: the reading reached its ceiling` };
    try {
      // The file that was looked at, opened without waiting and held to the level's folder.
      return { text: (await readCheckedFile(this.dir, join(this.dir, ...names), { maxBytes: RECORD_LIMIT })).toString("utf-8") };
    } catch {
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
      problems.push(this.problem("name", under.join("/"), `a file is named there by a path that is not one of its folder: ${(JSON.stringify(path) ?? "nothing").slice(0, 120)}`));
      return null;
    }
    const all = [...under, ...names];
    const full = all.join("/");
    const look = await this.look(all);
    if (look.is === "file") return { path: full, there: true, bytes: look.bytes, contentType: contentTypeFor(full) };
    problems.push(look.is === "folder" ? this.problem("not-regular", full, `${full} is a folder, where a file should be`) : this.problemOf(full, look));
    return look.is === "missing" ? { path: full, there: false, bytes: null, contentType: contentTypeFor(full) } : null;
  }

  /** Where a path really is, for what reads the bytes of a file that was looked at. */
  place(names: readonly string[]): string {
    return join(this.dir, ...names);
  }
}

/** What a record says, taken only when it is of the kind it should be: a record is anybody's writing. */
export const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
export const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
export const countOf = (value: unknown): number | null => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null);
export const recordOf = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
export const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

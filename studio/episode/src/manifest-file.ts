// ---------------------------------------------------------------------------
// A file of a record, read without waiting and without guessing
// ---------------------------------------------------------------------------
// A series' series.json and an episode's three files are read in the process
// that serves every other request. What stands at their names may be anything:
// a pipe that nobody writes to, a file of gigabytes, bytes in another
// encoding. Each is said as why the file holds nothing, and none is waited
// on, taken whole into memory, or read as if it said something else: what is
// not read is never taken as a file that says nothing. Nor is a file out of its
// level read, whatever its name leads to as it is read: what was opened is judged.
// ---------------------------------------------------------------------------

import { parseDocument } from "yaml";
import { validateApproach, type ManifestProblem } from "@studio/contracts/src/film.mjs";
import { inWords, recordProblems } from "@studio/contracts/src/problems-said.mjs";
import { readCheckedFileSync } from "@studio/contracts/src/read-checked.mjs";
import { join } from "node:path";

export type Mapping = Record<string, unknown>;

/** The longest series.json that is read, in bytes: a record of a few lines, answered whole. */
export const SERIES_LIMIT = 256 * 1024;

/** The longest file of an episode's record that is read, in bytes: as the gateway's texts (ADR-0065). */
export const RECORD_LIMIT = 8 * 1024 * 1024;

export interface ReadFile {
  /** Null when it is not there, or was not read. */
  bytes: Buffer | null;
  /** The bytes as the text they are; null when they are none. */
  text: string | null;
  /** What it holds; null when it is not there or is no mapping that parses. */
  value: Mapping | null;
  /** Why it holds nothing, when it is there. */
  why?: string;
  /** It leads out of its level: none of it was read. */
  outside?: true;
}

export function mapping(value: unknown): Mapping | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Mapping) : null;
}

const unread = (why: string): ReadFile => ({ bytes: null, text: null, value: null, why });

function parsed(text: string, format: "json" | "yaml"): { value: Mapping | null } | { why: string } {
  if (format === "yaml") {
    const document = parseDocument(text);
    if (document.errors.length > 0) return { why: `it does not parse: ${document.errors[0]!.message.split("\n")[0]}` };
    return { value: mapping(document.toJS()) };
  }
  const value = mapping(JSON.parse(text));
  try {
    // It is answered as JSON again, and JSON.parse takes what JSON.stringify cannot walk.
    JSON.stringify(value);
  } catch {
    return { why: "it nests too deep" };
  }
  return { value };
}

/** What these bytes hold. */
export function readBytes(bytes: Buffer, format: "json" | "yaml"): ReadFile {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // Read all the same, what was not understood would be written back changed.
    return { bytes, text: null, value: null, why: "it is not UTF-8" };
  }
  try {
    const found = parsed(text, format);
    if ("why" in found) return { bytes, text, value: null, why: found.why };
    return found.value ? { bytes, text, value: found.value } : { bytes, text, value: null, why: "it holds no fields" };
  } catch (error) {
    return { bytes, text, value: null, why: `it does not parse: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

/** The file `name` of the level at `dir`, read at once. */
export function readFile(dir: string, name: string, format: "json" | "yaml", maxBytes = RECORD_LIMIT): ReadFile {
  try {
    return readBytes(readCheckedFileSync(dir, join(dir, ...name.split("/")), { maxBytes }), format);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { bytes: null, text: null, value: null };
    if (code === "PATH_LINK_ESCAPE") return { ...unread("it leads out of its level"), outside: true };
    if (code === "LINK_TO_NOTHING") return unread("it is a link that leads to nothing");
    if (code === "NOT_A_REGULAR_FILE") return unread("it is not a regular file");
    if (code === "FILE_TOO_LARGE") return unread((error as Error).message);
    return unread(`it could not be read (${code ?? "error"})`);
  }
}

/** Where the approach a file gives does not hold, as problems of that file, the first few, and how many more; none when it holds, or gives none. */
export function approachFlaws<F extends string>(file: F, { value }: ReadFile): { problems: { file: F; code: "invalid"; path: string; message: string }[]; left: number } {
  if (value?.approach === undefined) return { problems: [], left: 0 };
  const { problems, left } = validateApproach(value.approach);
  return { problems: problems.map(({ path, message }) => ({ file, code: "invalid", path, message: `${file}: ${path} ${message}` })), left };
}

/** What a list of problems, and how many more there are, is in an answer: bounded (contracts problems-said.mjs). */
export function saidOf<P extends { message: string; path?: string }>(all: P[], left: number): { problems: P[]; problemsLeft: number } {
  const said = recordProblems(all, left);
  return { problems: said.problems, problemsLeft: said.left };
}

/** An approach that would not hold: what is wrong with it, the first few, and how many more. */
export interface Flawed {
  problems: ManifestProblem[];
  left: number;
}

/** How an approach refused is said, the same for a series and an episode; and what its refusal has beside its problems. */
export const doesNotHold = (unit: string, { problems, left }: Flawed): string => `${unit}: the change does not hold: ${inWords(problems, left)}`;
export const leftOf = ({ left }: Flawed): { problemsLeft: number } | undefined => (left > 0 ? { problemsLeft: left } : undefined);

export const jsonText = (value: Mapping): string => `${JSON.stringify(value, null, 2)}\n`;

/** What a string says; null when it is none, or blank. */
export const said = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

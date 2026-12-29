// ---------------------------------------------------------------------------
// The files the engine keeps in a channel's folder, and those it reads there
// ---------------------------------------------------------------------------
// A channel's own files (.gitignore, .gitattributes, the media lock, the cache
// of hashes) are files of the channel, never links to one elsewhere: each is
// written new, under a name of its own beside its place, and then takes its
// name. A file is read as the one that was looked at.
//
// The folder a file is in is held open while it is looked at, opened, made or
// named, and on Linux all of that is asked of the open folder: what its path
// leads to by then changes nothing. Other systems have no such way from Node;
// there the folders are looked at before and after.
// ---------------------------------------------------------------------------

import { accessSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync, type BigIntStats, type Dirent } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { movingIn } from "@studio/contracts/src/move-at-once.mjs";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";

/** A path in the channel, `/`-separated: bytes, for a name that is no text. */
type Path = string | Buffer;
const bytes = (path: Path) => (typeof path === "string" ? Buffer.from(path, "utf-8") : path);
const said = (path: Path) => shown(path) || "The channel's folder";

/** A refusal whose own words say that nothing was written. */
export class Unwritten extends Error {}

const linked = (path: Path, note = "") => new (note ? Unwritten : Error)(`${said(path)} is a link, and the engine reads and writes a channel's own files in the channel alone. ${note}Take the link away, or put what it leads to in its place, and run this again`);
const noFile = (path: Path, note = "") => new (note ? Unwritten : Error)(`${said(path)} is no file (a folder, a pipe or a device). ${note}Move it away, and run this again`);
const moved = (path: Path) => new Error(`${said(path)} was changed for something else while it was read or written: run this again when nothing else is at work in the channel`);

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const lookedAt = (path: Path): BigIntStats | undefined => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const split = (path: Buffer): [folder: Buffer, name: Buffer] => {
  const at = path.lastIndexOf(0x2f);
  return at < 0 ? [Buffer.alloc(0), path] : [path.subarray(0, at), path.subarray(at + 1)];
};
const under = (channel: string, path: Buffer) => (path.length === 0 ? Buffer.from(channel) : Buffer.concat([Buffer.from(`${channel}/`), path]));

/** The text these bytes are, or null when they are none: read as text, they would name something else. */
export function textOf(content: Buffer): string | null {
  const text = content.toString("utf-8");
  return Buffer.from(text, "utf-8").equals(content) ? text : null;
}

/** The disk's refusal of whoever runs this. */
const isRefused = (error: unknown) => ["EACCES", "EPERM", "EROFS"].includes(code(error) ?? "");

/** Refuses a channel whoever runs this may not write in, before anything is. */
export function requireWritable(channelDir: string): void {
  try {
    accessSync(channelDir, constants.W_OK);
  } catch (error) {
    if (!isRefused(error)) throw error;
    throw new Error(`${shown(channelDir)} cannot be written in by whoever runs this`, { cause: error });
  }
}

/**
 * Do `work`, which writes the files it names in `written` as they are; what it
 * throws says them, or that there was none, where it does not itself
 * (`Unwritten`). After words of several lines, git's among them, on a line of
 * its own, set in as each after the first is.
 */
export function sayingWritten<T>(work: (written: string[]) => T): T {
  const written: string[] = [];
  try {
    return work(written);
  } catch (error) {
    if (!(error instanceof Error) || error instanceof Unwritten) throw error;
    const said = error.message.replace(/\.$/, "");
    throw new Error(`${said}${said.includes("\n") ? "\n  " : ". "}${written.length > 0 ? `Written before that: ${written.join(", ")}` : "Nothing was written"}`, { cause: error });
  }
}

/** What a folder holds, each by its name; `isText` is false for a name that is no text, by which nothing can be opened. Refuses, in words, one whose files whoever runs this cannot come to. */
export function entriesIn(folder: string): { name: string; isText: boolean; entry: Dirent<Buffer> }[] {
  try {
    accessSync(folder, constants.R_OK | constants.X_OK);
    return readdirSync(folder, { withFileTypes: true, encoding: "buffer" }).map((entry) => {
      const name = textOf(entry.name);
      return { name: name ?? entry.name.toString("utf-8"), isText: name !== null, entry };
    });
  } catch (error) {
    if (!isRefused(error)) throw error;
    throw new Error(`${shown(folder)} cannot be listed and entered by whoever runs this. Its owner lets them in with chmod u+rx`, { cause: error });
  }
}

const escaped = (byte: number) => `\\x${byte.toString(16).padStart(2, "0")}`;
/** What a terminal obeys, or an eye does not see or takes for another place: controls, a line's end by another name, what turns the direction of a text, what has no width. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
const asEscape = (letter: string) => (letter < "\x80" ? escaped(letter.charCodeAt(0)) : letter.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));

/** A text of more than one line, with all that is unseen in it as escapes but its line ends: the last net, for words that are not the engine's. A name goes through `shown`, before it is part of any. */
export const unseenAway = (text: string) => text.replace(new RegExp(UNSEEN, "gu"), (letter) => (letter === "\n" ? letter : asEscape(letter)));

/** A path to be said to a person: each byte that is no text, and each character that is not seen, as an escape; a backslash as two. No two paths are said by the same characters. */
export function shown(path: string | Buffer): string {
  const bytes = typeof path === "string" ? Buffer.from(path, "utf-8") : path;
  let said = "";
  for (let at = 0; at < bytes.length;) {
    const first = bytes[at] ?? 0;
    const length = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
    const letter = textOf(bytes.subarray(at, at + length));
    if (letter === null || [...letter].length !== 1) {
      said += escaped(first);
      at += 1;
      continue;
    }
    said += letter === "\\" ? "\\\\" : UNSEEN.test(letter) ? asEscape(letter) : letter;
    at += length;
  }
  return said;
}

/** A line, or more, told of the channel of this name. */
export const lineOf = (name: string, message: string) => `${shown(name)}: ${unseenAway(message)}`;

/** What is said, before anything is written, of a name in a folder of the channel by which nothing can be opened. */
export const noText = (folder: string, entry: Dirent<Buffer>, mend = "Give it another name") => new Unwritten(`${shown(folder.split(sep).join("/")) || "The channel's folder"} holds ${entry.isDirectory() ? "a folder" : "a file"} whose name is no text (UTF-8), which reads as ${shown(entry.name)}. Nothing was written. ${mend}, and run this again`);

/** Refuses a path with a link, or what is no folder, on its way. Whether the folder is there. */
function wayTo(channel: string, folder: Buffer, note = ""): boolean {
  for (let end = folder.indexOf(0x2f); folder.length > 0; end = folder.indexOf(0x2f, end + 1)) {
    const part = end < 0 ? folder : folder.subarray(0, end);
    const there = lookedAt(under(channel, part));
    if (!there) return false;
    if (there.isSymbolicLink()) throw linked(part, note);
    if (!there.isDirectory()) throw new (note ? Unwritten : Error)(`${said(part)} is no folder. ${note}Move it away, and run this again`);
    if (end < 0) break;
  }
  return true;
}

/**
 * Refuses, before anything is written, a channel where one of `paths` is a
 * link or no file, or has a link on its way. What is not there yet is right.
 */
export function placesOf(channelDir: string, paths: readonly string[]): void {
  const channel = realpathSync(channelDir);
  for (const path of paths) {
    const note = "Nothing was written. ";
    const there = wayTo(channel, split(bytes(path))[0], note) ? lookedAt(join(channel, path)) : undefined;
    if (there?.isSymbolicLink()) throw linked(path, note);
    if (there && !there.isFile()) throw noFile(path, note);
  }
}

/** Do `work` in a folder of the channel, held; `at` is where a name of that folder is. */
function inFolder<T>(channel: string, folder: Buffer, work: (at: (name: Path) => Buffer) => T): T {
  const place = under(channel, folder);
  if (!wayTo(channel, folder)) throw Object.assign(new Error(`${said(folder)} is not there`), { code: "ENOENT" });
  if (process.platform === "linux") {
    const fd = openSync(place, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      let real: Buffer | null = null;
      try {
        real = readlinkSync(`/proc/self/fd/${fd}`, { encoding: "buffer" });
      } catch { /* no /proc here: as on other systems */ }
      if (real) {
        if (!real.equals(place)) throw moved(folder);
        return work((name) => Buffer.concat([Buffer.from(`/proc/self/fd/${fd}/`), bytes(name)]));
      }
    } finally {
      closeSync(fd);
    }
  }
  const before = lookedAt(place);
  const done = work((name) => Buffer.concat([place, Buffer.from("/"), bytes(name)]));
  const after = wayTo(channel, folder) ? lookedAt(place) : undefined;
  if (!before || after?.dev !== before.dev || after.ino !== before.ino) throw moved(folder);
  return done;
}

/** What is at a path of the channel: a link, by the bytes it holds, or a file, open. Whoever asked closes it. */
export type Opened = { stat: BigIntStats; link: Buffer } | { stat: BigIntStats; fd: number };

/** Look at a path of the channel and open it, following no link: the file opened is the one looked at. The disk's ENOENT when nothing is there. */
export function openIn(channelDir: string, path: Path): Opened {
  const [folder, name] = split(bytes(path));
  let fd: number | undefined;
  try {
    return inFolder(realpathSync(channelDir), folder, (at) => {
      const seen = lstatSync(at(name), { bigint: true });
      if (seen.isSymbolicLink()) return { stat: seen, link: readlinkSync(at(name), { encoding: "buffer" }) };
      if (!seen.isFile()) throw noFile(path);
      try {
        fd = openSync(at(name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      } catch (error) {
        if (["ELOOP", "ENXIO", "ENOENT"].includes(code(error)!)) throw moved(path);
        throw error;
      }
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.dev !== seen.dev || stat.ino !== seen.ino) throw moved(path);
      return { stat, fd };
    });
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    if (isRefused(error)) throw new Error(`${said(path)} cannot be read by whoever runs this`, { cause: error });
    throw error;
  }
}

/** What one of the engine's own files in the channel holds; null when there is none. A link is refused, and what is no file. */
export function ownBytes(channelDir: string, path: string): Buffer | null {
  let opened: Opened;
  try {
    opened = openIn(channelDir, path);
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw error;
  }
  if ("link" in opened) throw linked(path);
  try {
    return readFileSync(opened.fd);
  } finally {
    closeSync(opened.fd);
  }
}

/** The same, as text. */
export const ownText = (channelDir: string, path: string): string | null => ownBytes(channelDir, path)?.toString("utf-8") ?? null;

/** Write one of the engine's own files in the channel, new, making the folder it is in. */
export function putOwn(channelDir: string, path: string, content: string | Buffer): void {
  try {
    putOwnNow(channelDir, path, content);
  } catch (error) {
    if (!isRefused(error)) throw error;
    throw new Error(`${said(path)} cannot be written by whoever runs this`, { cause: error });
  }
}

function putOwnNow(channelDir: string, path: string, content: string | Buffer): void {
  const channel = realpathSync(channelDir);
  const [folder, name] = split(bytes(path));
  if (folder.length > 0 && !wayTo(channel, folder)) {
    const [above, last] = split(folder);
    inFolder(channel, above, (at) => {
      try {
        mkdirSync(at(last));
      } catch (error) {
        if (code(error) !== "EEXIST") throw error;
      }
    });
  }
  inFolder(channel, folder, (at) => {
    const there = lookedAt(at(name));
    if (there?.isSymbolicLink()) throw linked(path);
    if (there && !there.isFile()) throw noFile(path);
    const temporary = at(basename(temporaryFor(join(sep, name.toString("utf-8")))));
    try {
      writeFileSync(temporary, content, { flag: "wx" });
      movingIn(path, () => renameSync(temporary, at(name)), dirname(resolve(channelDir)));
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}

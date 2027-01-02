// ---------------------------------------------------------------------------
// A regular file, read: at once, waited for, or held open
// ---------------------------------------------------------------------------
// What a level holds is read by these alone, each opening without waiting and
// judging what was opened, never the name. How long each kind of file may be is
// held-files.mjs's to say (ADR-0139).
// Apart from read-checked.mjs, which holds a path to its level besides, for a
// module that the guard of a path itself stands on (sheet-reviews.mjs).
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, fstatSync, openSync, readSync } from "node:fs";
import { NotRegularFile, copyFile, openRegular, readRegular } from "./disk.mjs";

/** A regular file longer than whoever reads it takes: none of it was read. */
export class FileTooLarge extends Error {
  constructor(size, maxBytes) {
    super(`it is ${size} bytes, over the ${maxBytes} that are read`);
    this.name = "FileTooLarge";
    this.code = "FILE_TOO_LARGE";
  }
}

/**
 * `readRegularFileSync` for code that can wait, which then holds none of the
 * process's file threads for what never answers. It reads what the file held
 * when it was opened, and no more. Asked through the gate of disk.mjs, where there is one.
 */
export const readRegularFile = (file, { maxBytes = Infinity } = {}) =>
  readRegular(file, (size) => (size > maxBytes ? new FileTooLarge(size, maxBytes) : null));

/**
 * A regular file held open to be read, for a part of it, a copy, or a length to
 * say before its bytes: `{ handle, stat }`. Whoever asks closes the handle. What
 * is refused is what `readRegularFile` refuses.
 */
export const openRegularFile = (file, { maxBytes = Infinity } = {}) =>
  openRegular(file, (size) => (size > maxBytes ? new FileTooLarge(size, maxBytes) : null));

/** The sha256 of a regular file, in hex, for code that can wait: a piece at a time, of what it held when it was opened. Refuses as `readRegularFile`. */
export async function hashRegularFile(file, { maxBytes = Infinity, signal } = {}) {
  const { handle, stat: { size } } = await openRegularFile(file, { maxBytes });
  try {
    const hash = createHash("sha256"), piece = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(1, size)));
    for (let at = 0; at < size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(piece, 0, Math.min(piece.length, size - at), at);
      if (bytesRead === 0) break;
      hash.update(piece.subarray(0, bytesRead));
      at += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/** A descriptor of a regular file, opened at once and to read; whoever asks closes it, and reads no more than it held (`bytesOfSync`). Refuses as `readRegularFileSync`. */
export const openRegularFileSync = (file, options) => openedSync(file, options).fd;

/** The same, with how long the file was as it was opened: looked at once, for the ceiling and for the reading. */
function openedSync(file, { maxBytes = Infinity } = {}) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw error.code === "ENXIO" ? new NotRegularFile(file) : error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new NotRegularFile(file);
    if (stat.size > maxBytes) throw new FileTooLarge(stat.size, maxBytes);
    return { fd, size: stat.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * `copyFileSync`, of a regular file alone. On Linux it is the file that was
 * opened that is copied, by its descriptor, whatever its name leads to by then;
 * elsewhere the one at that name, looked at just before.
 */
export function copyRegularFileSync(from, to, mode = 0) {
  const fd = openRegularFileSync(from);
  try {
    copyFileSync(process.platform === "linux" ? `/proc/self/fd/${fd}` : from, to, mode);
  } finally {
    closeSync(fd);
  }
}

/** The same, for code that can wait. */
export async function copyRegularFile(from, to, mode = 0) {
  const { handle } = await openRegularFile(from);
  try {
    await copyFile(process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : from, to, mode);
  } finally {
    await handle.close();
  }
}

/** What an open file holds of its first `size` bytes, at once: one that grows, or that has no end, is read no further. */
export function bytesOfSync(fd, size) {
  const bytes = Buffer.allocUnsafe(size);
  let at = 0;
  while (at < size) {
    const read = readSync(fd, bytes, at, size - at, at);
    if (read === 0) break;
    at += read;
  }
  return bytes.subarray(0, at);
}

/**
 * `readFileSync`, of a regular file alone, for code that cannot wait: a pipe
 * there would hold the whole process until somebody wrote to it. It is opened
 * without waiting and what was opened is looked at; a pipe, a socket, a device
 * or a folder throws NotRegularFile, and what is missing or may not be read the
 * system's own error. With `maxBytes`, a longer file throws FileTooLarge, unread.
 * It reads what the file held when it was opened, and no more.
 * The path is trusted: whoever asks has held it.
 */
export function readRegularFileSync(file, options) {
  const { fd, size } = openedSync(file, options);
  try {
    return bytesOfSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

/** How much of a journal is read for an answer: held-files.mjs says it, and it is had from here too. */
export { JOURNAL_LONGEST } from "./held-files.mjs";
const PIECE = 64 * 1024;
const NEWLINE = 0x0a;

/**
 * Hand each line of a regular file to `line`, in order and without its newline,
 * until it answers true: then nothing more is read. Answers whether it did. The
 * file is opened and looked at as `readRegularFileSync` does, and throws the
 * same; it is read a piece at a time, so a long one costs as far as its answer.
 * Where there is none in its first `maxBytes`, and it goes on, FileTooLarge.
 * It ends where the file did when it was opened.
 */
export function someLineSync(file, line, { maxBytes = Infinity } = {}) {
  const { fd, size: long } = openedSync(file);
  try {
    const piece = Buffer.allocUnsafe(PIECE);
    let begun = []; // the pieces of a line whose end is not read yet
    for (let read = 0; ;) {
      const size = read < long ? readSync(fd, piece, 0, Math.min(PIECE, long - read), null) : 0;
      if (size === 0) return begun.length > 0 && line(Buffer.concat(begun).toString("utf-8")) === true;
      const held = Math.min(size, maxBytes - read);
      let from = 0;
      for (let end = piece.indexOf(NEWLINE); end >= 0 && end < held; end = piece.indexOf(NEWLINE, from)) {
        const rest = piece.subarray(from, end);
        const text = begun.length === 0 ? rest.toString("utf-8") : Buffer.concat([...begun, rest]).toString("utf-8");
        begun = [];
        from = end + 1;
        if (line(text) === true) return true;
      }
      read += size;
      if (read > maxBytes) throw new FileTooLarge(long, maxBytes);
      if (from < size) begun.push(Buffer.from(piece.subarray(from, size)));
    }
  } finally {
    closeSync(fd);
  }
}

/** Why a file was not read, in words that name no place of the machine: what follows "it cannot be read: ". */
export const whyNotRead = (error) =>
  (error?.code === "NOT_A_REGULAR_FILE" ? "it is not a file: a folder, a pipe, a socket or a device"
    : error?.code === "FILE_TOO_LARGE" ? error.message
      // Said of what is there: its name leads to nothing.
      : error?.code === "ENOENT" ? "it is a link to nothing"
      : error?.code === "ENOTDIR" ? "it is in no folder: a part of its path is a file"
      : error?.code === "EACCES" || error?.code === "EPERM" ? "it may not be read"
      : error?.code === "ELOOP" ? "its path leads back to itself"
      : error?.code ?? "the machine could not read it");

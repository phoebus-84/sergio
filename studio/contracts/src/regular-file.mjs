// ---------------------------------------------------------------------------
// A regular file, read: at once, waited for, or held open
// ---------------------------------------------------------------------------
// What a level holds is read by these alone, each opening without waiting and
// judging what was opened, never the name. How long each kind of file may be is
// held-files.mjs's to say (ADR-0139).
// Apart from read-checked.mjs, which holds a path to its level besides, for a
// module that the guard of a path itself stands on (sheet-reviews.mjs).
// ---------------------------------------------------------------------------

import { closeSync, constants, copyFileSync, fstatSync, openSync, readFileSync } from "node:fs";
import { NotRegularFile, openRegular, readRegular } from "./disk.mjs";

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

/** A descriptor of a regular file, opened at once and to read; whoever asks closes it. Refuses as `readRegularFileSync`. */
export function openRegularFileSync(file, { maxBytes = Infinity } = {}) {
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
    return fd;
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

/**
 * `readFileSync`, of a regular file alone, for code that cannot wait: a pipe
 * there would hold the whole process until somebody wrote to it. It is opened
 * without waiting and what was opened is looked at; a pipe, a socket, a device
 * or a folder throws NotRegularFile, and what is missing or may not be read the
 * system's own error. With `maxBytes`, a longer file throws FileTooLarge, unread.
 * The path is trusted: whoever asks has held it.
 */
export function readRegularFileSync(file, options) {
  const fd = openRegularFileSync(file, options);
  try {
    return readFileSync(fd);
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
      : error?.code ?? "the machine could not read it");

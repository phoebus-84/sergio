// ---------------------------------------------------------------------------
// A regular file, read at once
// ---------------------------------------------------------------------------
// Apart from read-checked.mjs, which says it again, for a module that the guard
// of a path itself stands on (sheet-reviews.mjs).
// ---------------------------------------------------------------------------

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { NotRegularFile } from "./disk.mjs";

/** A regular file longer than whoever reads it takes: none of it was read. */
export class FileTooLarge extends Error {
  constructor(size, maxBytes) {
    super(`it is ${size} bytes, over the ${maxBytes} that are read`);
    this.name = "FileTooLarge";
    this.code = "FILE_TOO_LARGE";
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
export function readRegularFileSync(file, { maxBytes = Infinity } = {}) {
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
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

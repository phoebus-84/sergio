// ---------------------------------------------------------------------------
// A regular file, read at once
// ---------------------------------------------------------------------------
// Apart from read-checked.mjs, which says it again, for a module that the guard
// of a path itself stands on (sheet-reviews.mjs).
// ---------------------------------------------------------------------------

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { NotRegularFile } from "./disk.mjs";

/**
 * `readFileSync`, of a regular file alone, for code that cannot wait: a pipe
 * there would hold the whole process until somebody wrote to it. It is opened
 * without waiting and what was opened is looked at; a pipe, a socket, a device
 * or a folder throws NotRegularFile, and what is missing or may not be read the
 * system's own error. The path is trusted: whoever asks has held it.
 */
export function readRegularFileSync(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw error.code === "ENXIO" ? new NotRegularFile(file) : error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new NotRegularFile(file);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

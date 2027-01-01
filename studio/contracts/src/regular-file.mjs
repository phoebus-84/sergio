// ---------------------------------------------------------------------------
// A regular file, read at once
// ---------------------------------------------------------------------------
// Apart from read-checked.mjs, which says it again, for a module that the guard
// of a path itself stands on (sheet-reviews.mjs).
// ---------------------------------------------------------------------------

import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { NotRegularFile } from "./disk.mjs";

/** A regular file longer than whoever reads it takes: none of it was read. */
export class FileTooLarge extends Error {
  constructor(size, maxBytes) {
    super(`it is ${size} bytes, over the ${maxBytes} that are read`);
    this.name = "FileTooLarge";
    this.code = "FILE_TOO_LARGE";
  }
}

/** Do `work` with a regular file opened to be read, and what it is: opened without waiting, and looked at once it is. */
function withRegularFile(file, work) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw error.code === "ENXIO" ? new NotRegularFile(file) : error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new NotRegularFile(file);
    return work(fd, stat);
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
export function readRegularFileSync(file, { maxBytes = Infinity } = {}) {
  return withRegularFile(file, (fd, stat) => {
    if (stat.size > maxBytes) throw new FileTooLarge(stat.size, maxBytes);
    return readFileSync(fd);
  });
}

/** How much of a journal is read for an answer: about 160 000 of its lines. */
export const JOURNAL_LONGEST = 64 * 1024 * 1024;
const PIECE = 64 * 1024;
const NEWLINE = 0x0a;

/**
 * Hand each line of a regular file to `line`, in order and without its newline,
 * until it answers true: then nothing more is read. Answers whether it did. The
 * file is opened and looked at as `readRegularFileSync` does, and throws the
 * same; it is read a piece at a time, so a long one costs as far as its answer.
 * Where there is none in its first `maxBytes`, and it goes on, FileTooLarge.
 */
export function someLineSync(file, line, { maxBytes = Infinity } = {}) {
  return withRegularFile(file, (fd, stat) => {
    const piece = Buffer.allocUnsafe(PIECE);
    let begun = []; // the pieces of a line whose end is not read yet
    for (let read = 0; ;) {
      const size = readSync(fd, piece, 0, PIECE, null);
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
      if (read > maxBytes) throw new FileTooLarge(Math.max(stat.size, read), maxBytes);
      if (from < size) begun.push(Buffer.from(piece.subarray(from, size)));
    }
  });
}

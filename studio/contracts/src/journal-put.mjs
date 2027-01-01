// ---------------------------------------------------------------------------
// A line put at the end of a journal
// ---------------------------------------------------------------------------
// Whoever adds to a journal does it here. The look at how long it is and the
// line are one step: what is looked at is the file that was opened, the line is
// one call of the system, and nothing of this process comes between the two.
// Whether the journal takes the line is who asks's to say (journal.mjs).
//
// A line is there whole, or not at all. Where the system wrote less than it was
// given (a full disk), what it wrote is taken away. Where that cannot be done,
// or a process was ended as it wrote, the next line begins on a line of its own.
// ---------------------------------------------------------------------------

import { closeSync, constants, fstatSync, ftruncateSync, openSync, readSync, writeSync } from "node:fs";
import { NotRegularFile } from "./disk.mjs";

/** Opened for what it ends with and for what is open in it as well, and without waiting: a pipe there is refused, as by whoever reads. */
const ADD = constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NONBLOCK ?? 0);
const NEWLINE = 0x0a;

const readAt = (fd, size, from) => {
  const bytes = Buffer.alloc(size);
  return bytes.subarray(0, readSync(fd, bytes, 0, size, from));
};

/**
 * Put `line`, whose newline it ends with, at the end of the journal at `file`.
 * `takes`, given the open file and its length, answers true, or why not: that
 * is answered, and nothing is written. Null once the line is there; throws when
 * it is not. `flags` are more to open by; `last` is done between the opening
 * and the look, and may throw.
 */
export function putLine(file, line, takes, { flags = 0, last } = {}) {
  let fd;
  try {
    fd = openSync(file, ADD | flags);
  } catch (error) {
    throw error.code === "ENXIO" ? new NotRegularFile(file) : error;
  }
  try {
    last?.();
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new NotRegularFile(file);
    const why = takes(fd, stat.size);
    if (why !== true) return why;
    const isBegun = stat.size > 0 && readAt(fd, 1, stat.size - 1)[0] !== NEWLINE;
    const bytes = Buffer.from(isBegun ? `\n${line}` : line);
    const written = writeSync(fd, bytes);
    if (written === bytes.length) return null;
    takeBack(file, fd, bytes.subarray(0, written));
    throw Object.assign(new Error(`the disk took ${written} bytes of a line of ${bytes.length}`), { code: "ENOSPC" });
  } finally {
    closeSync(fd);
  }
}

/** Take away the part of a line that is the last thing in the file, and only that: another may have added a line of its own since. */
function takeBack(file, fd, part) {
  if (part.length === 0) return;
  const { size, dev, ino } = fstatSync(fd);
  const from = size - part.length;
  if (from < 0 || !readAt(fd, part.length, from).equals(part)) return;
  // By another opening: where a file opened to be added to may not be made shorter, this one may.
  let whole;
  try {
    whole = openSync(file, constants.O_RDWR | (constants.O_NONBLOCK ?? 0));
    const now = fstatSync(whole);
    if (now.dev === dev && now.ino === ino && now.size === size) ftruncateSync(whole, from);
  } catch {
    // What is left is no line, and the next begins after it.
  } finally {
    if (whole !== undefined) closeSync(whole);
  }
}

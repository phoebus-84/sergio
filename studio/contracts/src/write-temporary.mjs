// ---------------------------------------------------------------------------
// The temporary file a text is written through
// ---------------------------------------------------------------------------
// A text is written to a file beside it, then renamed over it (#211). That
// file lives an instant, and is nothing a client should hear of: one name
// pattern for it, made here and recognised here, so the library's watcher
// leaves exactly it out (it used to say `…/run.sh.<pid>.<n>.tmp` removed after
// every save). Hidden by its leading dot from the listings that hide those.
//
// A file deleted is renamed to another beside it first (`.sergio-removed`),
// and the same is true of that one. A crash can leave either: the names say
// which file they were of, so that its next change removes them
// (file-history.mjs, ADR-0084).
// ---------------------------------------------------------------------------

import * as path from "node:path";

// From a random number, not 0: a process id is one process's only until it
// ends, and only in its own container, and a name must never be another's.
let made = Math.floor(Math.random() * 2 ** 40);

const PATTERN = /^\.(.+)\.\d+\.\d+\.sergio-(write|removed)$/;

const beside = (target, what) => path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${(made += 1)}.sergio-${what}`);

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export function temporaryFor(target) {
  return beside(target, "write");
}

/** A fresh path beside `target` for it to be moved to as it is deleted: `.<name>.<pid>.<n>.sergio-removed`. */
export function removedFor(target) {
  return beside(target, "removed");
}

/** Which file a name temporaryFor or removedFor makes is of, and which of the two; null for any other name. */
export function temporaryOf(name) {
  const [, of, what] = PATTERN.exec(name) ?? [];
  return of === undefined ? null : { of, what };
}

/** Whether a path (or a name) is one temporaryFor or removedFor makes. */
export function isWriteTemporary(file) {
  return PATTERN.test(path.basename(file));
}

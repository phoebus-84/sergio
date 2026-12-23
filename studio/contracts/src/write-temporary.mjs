// ---------------------------------------------------------------------------
// The temporary file a text is written through
// ---------------------------------------------------------------------------
// A text is written to a file beside it, then renamed over it (#211). That
// file lives an instant, and is nothing a client should hear of: one name
// pattern for it, made here and recognised here, so the library's watcher
// leaves exactly it out (it used to say `…/run.sh.<pid>.<n>.tmp` removed after
// every save). Hidden by its leading dot from the listings that hide those.
//
// A file or a folder deleted is renamed beside itself first
// (`.sergio-removing`), and again once it is certain that the delete stands
// (`.sergio-removed`); the same is true of those. A crash can leave any: the
// names say what they were of and how far it went, so that the next change of
// it removes them or puts them back (file-history.mjs, ADR-0084).
// ---------------------------------------------------------------------------

import * as path from "node:path";

// From a random number, not 0: a process id is one process's only until it
// ends, and only in its own container, and a name must never be another's.
let made = Math.floor(Math.random() * 2 ** 40);

const PATTERN = /^\.(.+)\.\d+\.\d+\.sergio-(write|removing|removed)$/;

const beside = (target, what) => path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${(made += 1)}.sergio-${what}`);

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export function temporaryFor(target) {
  return beside(target, "write");
}

/** A fresh path beside `target` for it to be moved to as it is deleted, to be put back unless the delete stands. */
export function removingFor(target) {
  return beside(target, "removing");
}

/** A fresh path beside `target` for what was there, deleted for good. */
export function removedFor(target) {
  return beside(target, "removed");
}

/** Which file a name made here is of, and which of the three; null for any other name. */
export function temporaryOf(name) {
  const [, of, what] = PATTERN.exec(name) ?? [];
  return of === undefined ? null : { of, what };
}

/** Whether a path (or a name) is one made here. */
export function isWriteTemporary(file) {
  return PATTERN.test(path.basename(file));
}

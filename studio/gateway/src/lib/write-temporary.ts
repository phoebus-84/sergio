// ---------------------------------------------------------------------------
// The temporary file a text is written through
// ---------------------------------------------------------------------------
// A text is written to a file beside it, then renamed over it (#211). That
// file lives an instant, and is nothing a client should hear of: one name
// pattern for it, made here and recognised here, so the library's watcher
// leaves exactly it out (it used to say `…/run.sh.<pid>.<n>.tmp` removed after
// every save). Hidden by its leading dot from the listings that hide those.
// ---------------------------------------------------------------------------

import * as path from "node:path";

let made = 0;

const PATTERN = /^\..+\.\d+\.\d+\.sergio-write$/;

/** A fresh temporary path beside `target`: `.<name>.<pid>.<n>.sergio-write`. */
export function temporaryFor(target: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${(made += 1)}.sergio-write`);
}

/** Whether a path (or a name) is one temporaryFor makes. */
export function isWriteTemporary(file: string): boolean {
  return PATTERN.test(path.basename(file));
}

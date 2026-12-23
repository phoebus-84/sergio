// A file another process looks for and reads, written whole before it has its
// name (#348). `writeFileSync` makes the file and then fills it: a scripted
// agent that looks every few milliseconds can find it there and empty. A
// rename is one step, so a look finds nothing, or all of it.

import { renameSync, writeFileSync } from "node:fs";

/** Write `text` at `path`, for a reader that polls for `path` and reads it (scripted-pi.mjs and scripted-codex.mjs: `die`, `self-turn`). */
export function writeWhole(path: string, text: string): void {
  const beside = `${path}.writing`;
  writeFileSync(beside, text);
  renameSync(beside, path);
}

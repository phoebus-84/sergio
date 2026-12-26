// How a runtime of the engine's own is started.
//
// bun reads two things of the folder it starts in before any code runs: its
// settings (bunfig.toml), which may name code to run first, and the .env files,
// which it puts in the environment. A look at the folder says what is there
// then; what is started again later, by another program too, is started by the
// same command. So the command itself says both: the settings are those of an
// empty file, and so is the environment's.

import { lstatSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** The empty file the engine carries: settings that set nothing, and an environment that adds nothing. */
export const EMPTY_FILE = fileURLToPath(new URL("./empty", import.meta.url));

/**
 * The command that starts a program of the engine's own with the runtime this
 * process is run by, or with `runtime`, and its arguments: what comes first is
 * the runtime's, and stands before the program, as an option after it would be
 * the program's. On Node, which reads nothing of the folder it starts in,
 * `args` are as they are given. On bun, the settings and the environment's
 * files are the engine's empty file, whatever a folder holds. Throws where that
 * file is not there or is not empty: bun itself refuses
 * a settings file it does not find, and says nothing of an environment's file.
 * @param {readonly string[]} args the runtime's own options, the program, and the program's arguments
 */
export function ownRuntime(args, { command = process.execPath, isBun = Boolean(process.versions.bun), empty = EMPTY_FILE } = {}) {
  if (!isBun) return { command, args: [...args] };
  let is;
  try {
    const there = lstatSync(empty);
    is = !there.isFile() ? "is not a plain file" : there.size > 0 ? "is not empty" : null;
  } catch (error) {
    is = `could not be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? "unknown"})`;
  }
  if (is) throw new Error(`${empty} is a file of the engine, to be there and empty, and it ${is}: nothing was started. Put it back with: git -C "${dirname(empty)}" checkout -- ${basename(empty)} (where the engine is no git checkout, make it an empty file)`);
  return { command, args: [`--config=${empty}`, `--env-file=${empty}`, ...args] };
}

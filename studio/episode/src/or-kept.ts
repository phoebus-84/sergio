// What was fetched, heard, drawn or made for a while, and may not be put in its
// place when it is done (contracts doors.mjs), is kept where what could not be
// placed is (contracts recovered.mjs), and the refusal says where of each.

import { lstatSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { isRefusal } from "@studio/contracts/src/doors.mjs";
import type { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { keepRecovered } from "@studio/contracts/src/recovered.mjs";
import { describeRescued, whereUnitIs } from "@studio/contracts/src/unit-outputs.mjs";

type MadeFile = Parameters<typeof keepRecovered>[1][number];

/**
 * Do `work` in the folder `dir` as it is now (`here`, its folderNow): it gives
 * `files`, made already, their places. Refused, those still there are kept
 * under `dir`, or, where that is no more the folder they were made for, under
 * the level it was in.
 */
export async function orKept<T>(here: ReturnType<typeof folderNow>, dir: string, files: readonly MadeFile[], work: () => T): Promise<T> {
  const { root } = whereUnitIs(dir);
  try {
    return await here(work);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const left = files.filter(({ temporary }) => temporary === undefined || lstatSync(temporary, { throwIfNoEntry: false }));
    const above = dirname(dirname(dir));
    const level = here.isStill() ? dir : relative(root, above).startsWith("..") ? root : above;
    const kept = (await keepRecovered({ root, dir: level }, left)).map((each) => (each.at === null ? each : { ...each, at: relative(root, each.at).startsWith("..") ? each.at : relative(root, each.at).split(sep).join("/") }));
    if (kept.length > 0) (error as Error).message += `; ${describeRescued(kept)}`;
    throw error;
  }
}

/** The files of a folder made aside, each to be `<place>/<its path in it>`. */
export function filesOf(folder: string, place: string): MadeFile[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((temporary) => ({ path: `${place}/${relative(folder, temporary).split(sep).join("/")}`, temporary }));
}

// ---------------------------------------------------------------------------
// What was made and could not be put in its unit (ADR-0088)
// ---------------------------------------------------------------------------
// A clip that was paid for, or an hour's render, whose place cannot be had (a
// link out, a full disk, a file another change holds) is kept under the unit
// it was for, in `.cache/recovered/<run>/`: the engine's own, so no listing
// shows it, the watcher does not say it and the library's address does not
// serve it. Each file has a number for a name, taken so that no other can
// have it, and a line in `files.jsonl` says what it was to be called.
//
// `<run>` is the engine's own id of the run, or one made here: an id that a
// client sent is data in the list, never a name on the disk.
//
// A person clears it: nothing here removes any.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { realPlaceWithin } from "./path-guard.mjs";
import { isStepId, newStepId } from "./step-id.mjs";

const PLACE = [".cache", "recovered"];
const LIST = "files.jsonl";
const NUMBERED = /^([0-9]+)(\.[a-z0-9]{1,8})?$/;

/** The levels a folder of work is in, itself first, the library last (the layout: a level is two folders below the one above). */
function levelsOf(root, dir) {
  const names = path.relative(root, dir).split(path.sep).filter(Boolean);
  const levels = [];
  for (let n = names.length; n > 0; n -= 2) levels.push(path.join(root, ...names.slice(0, n)));
  return [...levels, root];
}

/** Give a file a number nothing has in `folder`, and what it holds. */
async function takeNumber(folder, { path: was, content, temporary }, last) {
  const ending = NUMBERED.exec(`0${path.extname(was).toLowerCase()}`)?.[2] ?? "";
  if (!last.has(folder)) last.set(folder, Math.max(0, ...(await fs.readdir(folder)).map((name) => Number(NUMBERED.exec(name)?.[1] ?? 0))));
  for (;;) {
    const n = last.get(folder) + 1;
    last.set(folder, n);
    const at = path.join(folder, `${n}${ending}`);
    const handle = await fs.open(at, "wx").catch((error) => {
      if (error.code === "EEXIST") return null;
      throw error;
    });
    if (!handle) continue;
    try {
      if (temporary === undefined) await handle.writeFile(content);
      await handle.close();
      if (temporary !== undefined) await fs.rename(temporary, at).catch(() => fs.copyFile(temporary, at, fs.constants.COPYFILE_FICLONE));
      return at;
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fs.rm(at, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

/**
 * Keep files that could not be put in the unit at `dir`: under it, or, where
 * it is gone or cannot hold them, under the nearest level that can, the
 * library last. Answers where each is, in their order; one no level can hold
 * is left out. `run` names the folder when it is an id of the engine's own;
 * `step` is said in the list.
 */
export async function keepRecovered({ root, dir, run, step }, files) {
  const name = isStepId(run) ? run : newStepId();
  const kept = [];
  const last = new Map(); // the last number taken in each folder, read once
  for (const file of files) {
    for (const level of levelsOf(root, dir)) {
      try {
        if (!(await fs.stat(level)).isDirectory() || !(await realPlaceWithin(root, level)).inside) continue;
        const folder = await makeEngineFolder(level, ...PLACE, name);
        const at = await takeNumber(folder, file, last);
        kept.push(at);
        const { size } = await fs.stat(at);
        const line = { file: path.basename(at), path: file.path.split(path.sep).join("/"), bytes: size, at: new Date().toISOString(), ...(step === undefined ? {} : { step }) };
        // The file is kept, whatever comes of its line.
        await fs.appendFile(path.join(folder, LIST), `${JSON.stringify(line)}\n`).catch(() => undefined);
        break;
      } catch { /* the next level */ }
    }
  }
  return kept;
}

/** How much a level's recovered files take: how many, their bytes, and when the oldest was kept (null when there is none). Follows no link, removes nothing. */
export async function recoveredFiles(levelDir) {
  const place = await engineFolder(levelDir, ...PLACE).catch(() => null);
  const all = { count: 0, bytes: 0, oldest: null };
  if (!place) return all;
  for (const run of await fs.readdir(place, { withFileTypes: true })) {
    if (!run.isDirectory()) continue;
    for (const entry of await fs.readdir(path.join(place, run.name), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile() || !NUMBERED.test(entry.name)) continue;
      const stat = await fs.lstat(path.join(place, run.name, entry.name)).catch(() => null);
      if (!stat) continue;
      // When it came there: a file moved in keeps the time it was written, a little before.
      const at = stat.mtime.toISOString();
      all.count += 1;
      all.bytes += stat.size;
      if (all.oldest === null || at < all.oldest) all.oldest = at;
    }
  }
  return all;
}

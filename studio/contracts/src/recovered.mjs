// ---------------------------------------------------------------------------
// What was made and could not be put in its unit (ADR-0088)
// ---------------------------------------------------------------------------
// A clip that was paid for, or an hour's render, whose place cannot be had (a
// link out, a full disk, a file another change holds) is kept under the unit
// it was for, in `.cache/recovered/<run>/` (or, where that cannot hold it, in
// the next place that can): the engine's own, so no listing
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
import * as os from "node:os";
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

/** Give a file a number nothing has in `folder`, and what it holds. A file half written is no file: it goes, and its room with it. */
async function takeNumber(folder, { path: was, content, temporary }, last) {
  const ending = NUMBERED.exec(`0${path.extname(was).toLowerCase()}`)?.[2] ?? "";
  if (!last.has(folder)) last.set(folder, Math.max(0, ...(await fs.readdir(folder)).map((name) => Number(NUMBERED.exec(name)?.[1] ?? 0))));
  for (;;) {
    const n = last.get(folder) + 1;
    last.set(folder, n);
    const at = path.join(folder, `${n}${ending}`);
    try {
      await fs.writeFile(at, "", { flag: "wx" });
    } catch (error) {
      if (error.code === "EEXIST") continue;
      throw error;
    }
    try {
      if (temporary === undefined) await fs.writeFile(at, content);
      else await fs.rename(temporary, at).catch(() => fs.copyFile(temporary, at, fs.constants.COPYFILE_FICLONE));
      return at;
    } catch (error) {
      await fs.rm(at, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

/** The records beside a file (`x.json`): kept after what they are of, which is what was paid for. */
const isRecord = (file) => path.extname(file.path).toLowerCase() === ".json";

/** The last place: this user's own folder where the system keeps temporary files. Anyone can make one of its name there, so one that is another's is not used. */
async function lastPlace(name) {
  const uid = process.getuid?.();
  const mine = `sergio-recovered${uid === undefined ? "" : `-${uid}`}`;
  const own = await makeEngineFolder(os.tmpdir(), mine);
  if (uid !== undefined) {
    if ((await fs.lstat(own)).uid !== uid) throw new Error(`${own} belongs to another user`);
    await fs.chmod(own, 0o700);
  }
  return makeEngineFolder(os.tmpdir(), mine, name);
}

/**
 * Keep files that could not be put in the unit at `dir`. Each is tried in each
 * place until one holds it: under the unit, under the nearest levels above it,
 * the library last, then the system's temporary folder. A file too large for
 * one goes on to the next, whatever became of the others; what was paid for
 * is kept first, and its record after. Answers each file, in the order given,
 * with where it is (`at`), or with why it is nowhere (`why`).
 *
 * `run` names the folder when it is an id of the engine's own; `step` is said
 * in the list.
 */
export async function keepRecovered({ root, dir, run, step }, files) {
  const name = isStepId(run) ? run : newStepId();
  const last = new Map(); // the last number taken in each folder, read once
  const places = [
    ...levelsOf(root, dir).map((level) => async () => {
      if (!(await fs.stat(level)).isDirectory() || !(await realPlaceWithin(root, level)).inside) throw new Error(`${level} is not there`);
      return makeEngineFolder(level, ...PLACE, name);
    }),
    () => lastPlace(name),
  ];
  const answers = new Map();
  for (const file of [...files.filter((file) => !isRecord(file)), ...files.filter(isRecord)]) {
    let why = "";
    for (const place of places) {
      let folder;
      try {
        folder = await place();
        const at = await takeNumber(folder, file, last);
        answers.set(file, { path: file.path, at });
        const line = { file: path.basename(at), path: file.path.split(path.sep).join("/"), bytes: (await fs.stat(at)).size, at: new Date().toISOString(), ...(step === undefined ? {} : { step }) };
        // The file is kept, whatever comes of its line.
        await fs.appendFile(path.join(folder, LIST), `${JSON.stringify(line)}\n`).catch(() => undefined);
        break;
      } catch (error) { // the next place
        why = error.message;
        if (folder) await fs.rmdir(folder).catch(() => undefined); // nothing went in it
      }
    }
    if (!answers.has(file)) answers.set(file, { path: file.path, at: null, why });
  }
  return files.map((file) => answers.get(file));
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

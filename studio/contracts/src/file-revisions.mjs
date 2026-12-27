// ── File revisions ──────────────────────────────────────────────────────────
//
// Editing a text artifact used to be destructive. There was a
// `GET .../revisions/*` endpoint, but it read a `.revisions.json` sidecar that
// nothing ever wrote, so it always answered `[]` — and the studio never called
// it anyway. "Assets are versioned but you cannot move between versions" was
// generous: at the file level they were not versioned at all.
//
// Every write now snapshots the *previous* content first, so history accrues
// as a side effect of ordinary editing. Restoring is itself a write, so it
// snapshots too. One function in here destroys a version, `dropVersion`, and
// only for a person who frees space (unit-space.mjs, ADR-0094): its bytes go
// and its record stays, saying when. Whether a version is kept is always told
// by whether its bytes are there, never by what its record says.
//
// Snapshots live in `<level>/.revisions/<relative-path>/<id>`, beside the work
// rather than in a central store, so moving a workspace moves its history.
// The level is the one that holds the file, whichever level's route writes
// it (#251): a file of an episode written through the channel's routes used
// to keep its history in the channel's store, apart from the episode's. Those
// histories are read still, after the holder's, and never written again: a
// file's store is a list of places (file-place.mjs: FilePlace.store),
// the first the one new snapshots go to.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import * as fs from "./disk.mjs";
import { engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { REVISIONS_DIR } from "./engine-records.mjs";
import { isWriteTemporary, temporaryFor } from "./write-temporary.mjs";

/** What the name of a snapshot's record adds to its id. */
const META = ".meta.json";

/** The revision of a file's bytes: the first 16 hex digits of their SHA-256. Streamed: a file can be a render. Throws NotRegularFile (disk.mjs) at a pipe, a socket or a device, which it does not wait on. */
export async function revisionOfFile(file) {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex").slice(0, 16);
}

/**
 * Directory holding one file's snapshots.
 *
 * `relPath` is the file's path relative to the level, already resolved (the
 * routes pass `storeKey`). One that would leave the store is refused rather
 * than joined: a `..` in it put a file's history among the level's own files
 * (#241).
 *
 * Looked at each time it is used, every name of it from the level down: null
 * when it is not there, unless `make` asks for it, and EngineFolderRefused
 * when one is a link, wherever it leads (engine-folder.mjs).
 */
async function storeFor(levelDir, relPath, { make = false } = {}) {
  const store = path.resolve(levelDir, REVISIONS_DIR);
  const dir = path.resolve(store, relPath);
  if (!dir.startsWith(store + path.sep)) throw new RangeError(`Not a file's path inside the level: ${relPath}`);
  const names = [REVISIONS_DIR, ...path.relative(store, dir).split(path.sep)];
  return make ? makeEngineFolder(levelDir, ...names) : engineFolder(levelDir, ...names);
}

/** A filename-safe, chronologically sortable revision id. */
export function makeId(when, revision) {
  return `${when.toISOString().replace(/[:.]/g, "-")}__${revision}`;
}

/**
 * Snapshot a file's current content before it is overwritten or deleted,
 * whatever its size and type (ADR-0084).
 *
 * Kept as bytes of its own, never as another name of the file: a program
 * that has the file open, or another name for it, writes through either, and
 * what is kept must not change. A reflink where the file system has them,
 * which costs nothing; else a copy, never read into memory: the disk then
 * holds both. What is kept is what is hashed, so an id says the bytes that
 * were kept; it has its id only once whole, and a file that cannot be kept
 * throws, for the caller not to change it.
 *
 * Returns null when there is nothing to snapshot, which is the normal case for
 * a file being created for the first time.
 */
export async function recordRevision(places, absPath, reason = "edit") {
  const { levelDir, key: relPath } = places[0];
  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; // New file — no prior version exists.
    throw error;
  }
  if (!stat.isFile()) return null;

  const store = await storeFor(levelDir, relPath, { make: true });

  const copy = temporaryFor(path.join(store, "keeping"));
  try {
    await fs.copyFile(absPath, copy, fs.constants.COPYFILE_FICLONE);
    const revision = await revisionOfFile(copy);
    const id = makeId(stat.mtime, revision);
    const meta = {
      id,
      createdAt: stat.mtime.toISOString(),
      size: (await fs.stat(copy)).size,
      revision,
      contentAvailable: true,
      reason,
    };

    // One of this id there already holds the same bytes, or is damaged and is mended.
    await fs.rename(copy, path.join(store, id));
    // Its record is made where nothing is, a link to nothing among them: never written through one.
    await fs.writeFile(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2), { flag: "wx" }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    return meta;
  } finally {
    await fs.rm(copy, { force: true }).catch(() => undefined);
  }
}

/**
 * Keep a content a caller has already copied and hashed (a turn's baseline,
 * turn-files.mjs), or holds (`copy` its bytes), as `recordRevision` keeps a
 * file's: bytes of its own. `kept` says what it is.
 */
export async function recordCopy(places, copy, { mtimeMs, size, revision }, reason) {
  const { levelDir, key: relPath } = places[0];
  const store = await storeFor(levelDir, relPath, { make: true });
  const id = makeId(new Date(mtimeMs), revision);
  const meta = { id, createdAt: new Date(mtimeMs).toISOString(), size, revision, contentAvailable: true, reason };
  const temporary = temporaryFor(path.join(store, "keeping"));
  try {
    if (typeof copy === "string") await fs.copyFile(copy, temporary, fs.constants.COPYFILE_FICLONE);
    else await fs.writeFile(temporary, copy);
    await fs.rename(temporary, path.join(store, id));
    await fs.writeFile(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2), { flag: "wx" }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    return meta;
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Remove the copies that changes of a file left half made in its store when
 * they were stopped: `gone` is asked before the first is. Under the file's
 * lock, where any there is was left.
 */
export async function removeHalfKept(places, gone) {
  const store = await storeFor(places[0].levelDir, places[0].key);
  if (!store) return;
  const left = (await fs.readdir(store).catch(() => [])).filter(isWriteTemporary);
  if (left.length > 0) await gone();
  for (const name of left) await fs.rm(path.join(store, name), { force: true });
}

/**
 * Every snapshot of a file, from every place it was kept, newest first; one
 * kept in two places once. One whose bytes are no longer kept is listed too,
 * `contentAvailable: false`, with `droppedAt` when a person freed its space.
 */
export async function listRevisions(places) {
  const all = new Map();
  for (const place of places) {
    for (const meta of await listRevisionsAt(place.levelDir, place.key)) if (!all.get(meta.id)?.contentAvailable) all.set(meta.id, meta);
  }
  return [...all.values()].sort((a, b) => b.id.localeCompare(a.id));
}

async function listRevisionsAt(
  levelDir,
  relPath,
) {
  const store = await storeFor(levelDir, relPath);
  if (!store) return [];
  const entries = new Set((await fs.readdir(store, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map((entry) => entry.name));

  const metas = [];
  for (const entry of entries) {
    if (!entry.endsWith(META)) continue;
    try {
      const { dropped, ...meta } = JSON.parse(await fs.readFile(path.join(store, entry), "utf-8"));
      const contentAvailable = entries.has(entry.slice(0, -META.length));
      metas.push({ ...meta, contentAvailable, ...(!contentAvailable && dropped ? { droppedAt: dropped.at } : {}) });
    } catch { /* skip unreadable snapshot */ }
  }

  return metas.sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Of the contents of a file whose bytes are kept, the id of each by its
 * revision; of one kept at several times, the latest. Told by the names in
 * its store alone: one reading of a folder, however many there are.
 */
export async function keptIdsOf(places) {
  const ids = new Map();
  for (const { levelDir, key } of places) {
    const store = await storeFor(levelDir, key);
    if (!store) continue;
    for (const entry of await fs.readdir(store, { withFileTypes: true }).catch(() => [])) {
      const revision = entry.isFile() ? ID.exec(entry.name)?.[5] : undefined;
      if (revision !== undefined && !(ids.get(revision) > entry.name)) ids.set(revision, entry.name);
    }
  }
  return ids;
}

/**
 * Where one snapshot's bytes are, with their size; null when there is no such
 * snapshot, or only its record was kept (a file over 8 MiB, before ADR-0084).
 * For a reader that streams them rather than holding them (#234).
 */
export async function revisionFile(
  places,
  id,
) {
  // `id` comes from a caller; keep it to a single path segment.
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  for (const { levelDir, key } of places) {
    const store = await storeFor(levelDir, key);
    if (!store) continue;
    const file = path.join(store, id);
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isFile()) return { file, size: stat.size };
  }
  return null;
}

/**
 * The revision a kept content's id says, when its bytes are not those any
 * more: null when they are. Asked before they are put back.
 */
export async function damagedRevision(file, id) {
  const said = /__([0-9a-f]{16})$/.exec(id)?.[1];
  if (said === undefined) return null; // an id that says none
  return (await revisionOfFile(file)) === said ? null : said;
}

/**
 * What there is of a snapshot whose bytes are not kept any more: `{ droppedAt }`,
 * when a person freed its space, or null when its record does not say (only
 * the record was ever kept, or its bytes were removed by hand). Null when its
 * bytes are there, or there is no record of it.
 */
export async function noLongerKept(places, id) {
  if (await revisionFile(places, id)) return null;
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  for (const { levelDir, key } of places) {
    const store = await storeFor(levelDir, key);
    const meta = store && await readRecord(path.join(store, `${id}${META}`));
    if (meta) return { droppedAt: typeof meta.dropped?.at === "string" ? meta.dropped.at : null };
  }
  return null;
}

/** A snapshot's record; null when it is not there, is a link, or cannot be read. */
async function readRecord(file) {
  try {
    return (await fs.lstat(file)).isFile() ? JSON.parse(await fs.readFile(file, "utf-8")) : null;
  } catch {
    return null;
  }
}

// ── The versions of a store, to say what they take and to drop them ─────────

/** The id of a snapshot (`makeId`): the time of the content, and its revision. What is called otherwise in a store is no version. */
const ID = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z__([0-9a-f]{16})$/;

/** Whether a name is a snapshot's, whose bytes the file of that name in a store holds. */
export const isRevisionId = (name) => ID.test(name);

/** A snapshot's record: of one whose bytes are kept, were, or never were (`size-`, before ADR-0084). */
const RECORD = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z__(?:[0-9a-f]{16}|size-\d+)\.meta\.json$/;

/**
 * The files a level's store holds a version of, by their paths in the level;
 * with `under`, only those in that folder of it; and in `strays` whatever is
 * there that the engine did not name, by its path in the store. Only read. No
 * link in the store is followed, and a store that is one is refused
 * (EngineFolderRefused): what it leads to is not the level's.
 */
export async function storedFiles(levelDir, under = "") {
  const start = under.split("/").filter(Boolean);
  const store = await engineFolder(levelDir, REVISIONS_DIR, ...start);
  const files = [], strays = [];
  const walk = async (dir, names) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
    if (names.length > 0 && entries.some((entry) => entry.isFile() && ID.test(entry.name))) files.push(names.join("/"));
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), [...names, entry.name]);
      else if (!entry.isFile() || !(names.length > 0 && (ID.test(entry.name) || RECORD.test(entry.name)) || isWriteTemporary(entry.name))) strays.push([...names, entry.name].join("/"));
    }
  };
  if (store) await walk(store, start);
  return { files, strays: strays.sort() };
}

/**
 * The versions of a file whose bytes are kept, from every place, the last
 * replaced first: each with its bytes and `keptAt`, when it was kept, that is
 * when the file stopped holding it. (Its id says when it was *written*, which
 * can be long before.) A copy is given its name when its content is kept, and
 * that is the time of its last change of any kind (its ctime): its mtime can
 * be the content's own, where a copy is a clone (macOS). A library copied
 * elsewhere reads as kept on that day: later than it was, never earlier.
 */
export async function keptOf(places) {
  const all = new Map();
  for (const { levelDir, key } of places) {
    const store = await storeFor(levelDir, key);
    if (!store) continue;
    for (const entry of await fs.readdir(store, { withFileTypes: true })) {
      const [, hour, minute, second, milli, revision] = ID.exec(entry.name) ?? [];
      if (!entry.isFile() || revision === undefined) continue;
      const file = path.join(store, entry.name);
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const written = Date.parse(`${hour}:${minute}:${second}.${milli}Z`);
      const one = all.get(entry.name) ?? { id: entry.name, revision, keptAt: 0, bytes: 0, size: stat.size, files: [] };
      one.keptAt = Math.max(one.keptAt, stat.mtimeMs, stat.ctimeMs, Number.isNaN(written) ? 0 : written);
      one.bytes += stat.size;
      one.files.push(file);
      all.set(entry.name, one);
    }
  }
  return [...all.values()].sort((a, b) => b.keptAt - a.keptAt || b.id.localeCompare(a.id));
}

/**
 * Drop a version (one of `keptOf`): its record first says that it was dropped
 * and by which run, then its bytes go. Stopped between the two, the bytes are
 * there and it is a kept version still, since only they say so. Under the
 * file's lock.
 */
export async function dropVersion(version, { at, run }) {
  for (const file of version.files) {
    const record = `${file}${META}`;
    const meta = await readRecord(record) ?? {
      id: version.id, createdAt: new Date(version.keptAt).toISOString(), size: version.size, revision: version.revision, reason: "edit",
    };
    const temporary = temporaryFor(path.join(path.dirname(file), "dropping"));
    try {
      await fs.writeFile(temporary, JSON.stringify({ ...meta, contentAvailable: false, dropped: { at, run } }, null, 2), { flag: "wx" });
      await fs.rename(temporary, record);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
    await fs.rm(file, { force: true });
  }
}

/** The versions of a level's stored files that `run` dropped: how many, of how many files, and their bytes. For a run that was cut short, to be said. */
export async function droppedBy(levelDir, run, under = "") {
  const start = under.split("/").filter(Boolean);
  const store = await engineFolder(levelDir, REVISIONS_DIR, ...start);
  const found = [];
  const walk = async (dir, names) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const there = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), [...names, entry.name]);
      else if (entry.isFile() && entry.name.endsWith(META) && !there.has(entry.name.slice(0, -META.length))) {
        const meta = await readRecord(path.join(dir, entry.name));
        if (meta?.dropped?.run === run) found.push({ path: names.join("/"), id: entry.name.slice(0, -META.length), bytes: Number.isSafeInteger(meta.size) ? meta.size : 0 });
      }
    }
  };
  if (store) await walk(store, start);
  return found;
}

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
// snapshots too: nothing in here ever destroys a version.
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

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { REVISIONS_DIR } from "./engine-records.mjs";
import { isWriteTemporary, temporaryFor } from "./write-temporary.mjs";

/** The revision of a file's bytes: the first 16 hex digits of their SHA-256. Streamed: a file can be a render. */
export async function revisionOfFile(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex").slice(0, 16);
}

/**
 * Directory holding one file's snapshots.
 *
 * `relPath` is the file's path relative to the level, already resolved (the
 * routes pass `storeKey`). One that would leave the store is refused rather
 * than joined: a `..` in it put a file's history among the level's own files
 * (#241).
 */
function storeFor(levelDir, relPath) {
  const store = path.resolve(levelDir, REVISIONS_DIR);
  const dir = path.resolve(store, relPath);
  if (!dir.startsWith(store + path.sep)) throw new RangeError(`Not a file's path inside the level: ${relPath}`);
  return dir;
}

/** A filename-safe, chronologically sortable revision id. */
function makeId(when, revision) {
  return `${when.toISOString().replace(/[:.]/g, "-")}__${revision}`;
}

/**
 * Snapshot a file's current content before it is overwritten or deleted,
 * whatever its size and type (ADR-0084).
 *
 * Copied on disk, never read into memory: a reflink where the file system
 * has one, which costs no space until one of the two changes, and a streamed
 * copy where it does not. The copy is what is hashed, so an id says the bytes
 * that were kept; it has its id only once whole, and a copy that fails
 * throws, for the caller not to change a file it could not keep.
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

  const store = storeFor(levelDir, relPath);
  await fs.mkdir(store, { recursive: true });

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

    // An identical snapshot already present means the file has not changed.
    const known = await Promise.all([id, `${id}.meta.json`].map((name) => fs.access(path.join(store, name)).then(() => true, () => false)));
    if (known.every(Boolean)) return meta;

    await fs.rename(copy, path.join(store, id));
    await fs.writeFile(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2));
    return meta;
  } finally {
    await fs.rm(copy, { force: true }).catch(() => undefined);
  }
}

/**
 * Keep a content a caller has already copied and hashed (a turn's baseline,
 * turn-files.mjs), as `recordRevision` keeps a file's: by a second name of the
 * copy where the file system has them, else a copy. `kept` says what it is.
 */
export async function recordCopy(places, copy, { mtimeMs, size, revision }, reason) {
  const { levelDir, key: relPath } = places[0];
  const store = storeFor(levelDir, relPath);
  await fs.mkdir(store, { recursive: true });
  const id = makeId(new Date(mtimeMs), revision);
  const meta = { id, createdAt: new Date(mtimeMs).toISOString(), size, revision, contentAvailable: true, reason };
  const there = await fs.stat(path.join(store, id)).catch(() => null);
  if (!there) {
    const temporary = temporaryFor(path.join(store, "keeping"));
    try {
      await fs.link(copy, temporary).catch(() => fs.copyFile(copy, temporary));
      await fs.rename(temporary, path.join(store, id));
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }
  await fs.writeFile(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2));
  return meta;
}

/**
 * Remove the copies that changes of a file left half made in its store when
 * they were stopped: `gone` is asked before the first is. Under the file's
 * lock, where any there is was left.
 */
export async function removeHalfKept(places, gone) {
  const store = storeFor(places[0].levelDir, places[0].key);
  const left = (await fs.readdir(store).catch(() => [])).filter(isWriteTemporary);
  if (left.length > 0) await gone();
  for (const name of left) await fs.rm(path.join(store, name), { force: true });
}

/** Every snapshot of a file, from every place it was kept, newest first; one kept in two places once. */
export async function listRevisions(places) {
  const all = new Map();
  for (const place of places) {
    for (const meta of await listRevisionsAt(place.levelDir, place.key)) if (!all.has(meta.id)) all.set(meta.id, meta);
  }
  return [...all.values()].sort((a, b) => b.id.localeCompare(a.id));
}

async function listRevisionsAt(
  levelDir,
  relPath,
) {
  const store = storeFor(levelDir, relPath);
  let entries;
  try {
    entries = await fs.readdir(store);
  } catch {
    return [];
  }

  const metas = [];
  for (const entry of entries) {
    if (!entry.endsWith(".meta.json")) continue;
    try {
      metas.push(JSON.parse(await fs.readFile(path.join(store, entry), "utf-8")));
    } catch { /* skip unreadable snapshot */ }
  }

  return metas.sort((a, b) => b.id.localeCompare(a.id));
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
    const file = path.join(storeFor(levelDir, key), id);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return { file, size: stat.size };
  }
  return null;
}

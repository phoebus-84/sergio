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
 * Kept without being copied where it can be (`keep`), and never read into
 * memory. What is kept is what is hashed, so an id says the bytes that were
 * kept; it has its id only once whole, and a file that cannot be kept throws,
 * for the caller not to change it.
 *
 * Only for a file about to be replaced or taken away, by a rename: until it
 * is, what is kept may be the file itself under a second name.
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
    await keep(absPath, copy, stat, store);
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
 * Give what is at `file` a second place, `to`, for the least it costs: a
 * reflink, where the file system has them; else a hard link, since a change
 * replaces a file by a rename and so leaves the old one, whole, to its other
 * name; else a copy (another file system, or one with no hard links).
 *
 * A file that has another name already is copied: whoever has the other name
 * can write through it, and what is kept must not change. One such name can
 * be a store's own, left by a change that kept the file and was stopped
 * before it replaced it; the file may have been written in place since, and
 * then the store's name says bytes that are nowhere: it goes.
 */
async function keep(file, to, stat, store) {
  if (await fs.copyFile(file, to, fs.constants.COPYFILE_FICLONE_FORCE).then(() => true, () => false)) return;
  await fs.rm(to, { force: true });
  if (stat.nlink === 1 && (await fs.link(file, to).then(() => true, () => false))) return;
  await fs.copyFile(file, to);
  if (stat.nlink > 1) await dropChanged(store, stat);
}

/** Take from a store the names that are `stat`'s file itself and no longer hold what they say. */
async function dropChanged(store, stat) {
  for (const name of await fs.readdir(store)) {
    if (!/__[0-9a-f]{16}$/.test(name)) continue;
    const at = path.join(store, name);
    const kept = await fs.lstat(at).catch(() => null);
    if (kept?.ino !== stat.ino || kept.dev !== stat.dev || name.endsWith(`__${await revisionOfFile(at)}`)) continue;
    await fs.rm(at, { force: true });
    await fs.rm(`${at}.meta.json`, { force: true });
  }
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

// ── What the kept contents take ─────────────────────────────────────────────

const META = ".meta.json";

/**
 * How much a level's store holds: per file, how many earlier contents, their
 * bytes, and the dates of the oldest and the newest; and all of them. Only
 * read: nothing here removes any (ADR-0088). The dates are the contents' own
 * (when each was written, as its id says), not when each was replaced. Bytes
 * are the contents' sizes: a file system that shares blocks between copies
 * may have less on disk. A content whose record alone was kept is not counted.
 */
export async function keptVersions(levelDir) {
  const store = path.join(path.resolve(levelDir), REVISIONS_DIR);
  const files = [];
  const walk = async (dir, names) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
    const kept = [];
    const there = new Set(entries.map((entry) => entry.name));
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), [...names, entry.name]);
      else if (entry.isFile() && there.has(`${entry.name}${META}`)) {
        const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
        const meta = await fs.readFile(path.join(dir, `${entry.name}${META}`), "utf-8").then(JSON.parse).catch(() => null);
        if (stat && typeof meta?.createdAt === "string") kept.push({ bytes: stat.size, at: meta.createdAt });
      }
    }
    if (kept.length === 0) return;
    const dates = kept.map((one) => one.at).sort();
    files.push({ path: names.join("/"), count: kept.length, bytes: kept.reduce((sum, one) => sum + one.bytes, 0), oldest: dates[0], newest: dates.at(-1) });
  };
  await walk(store, []);
  files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return { count: files.reduce((sum, one) => sum + one.count, 0), bytes: files.reduce((sum, one) => sum + one.bytes, 0), files };
}

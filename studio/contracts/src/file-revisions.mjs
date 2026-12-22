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
import { REVISIONS_DIR } from "./engine-records.mjs";

/** Files larger than this are recorded as metadata only, never copied: the gateway's one limit of a text. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

function hashOf(content) {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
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
 * Snapshot a file's current content before it is overwritten or deleted.
 *
 * Returns null when there is nothing to snapshot, which is the normal case for
 * a file being created for the first time.
 */
export async function recordRevision(
  places,
  absPath,
  reason = "edit",
) {
  const { levelDir, key: relPath } = places[0];
  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    return null; // New file — no prior version exists.
  }
  if (!stat.isFile()) return null;

  const store = storeFor(levelDir, relPath);
  await fs.mkdir(store, { recursive: true });

  const tooLarge = stat.size > MAX_SNAPSHOT_BYTES;
  const content = tooLarge ? Buffer.alloc(0) : await fs.readFile(absPath);
  const revision = tooLarge ? `size-${stat.size}` : hashOf(content);
  const id = makeId(stat.mtime, revision);

  const meta = {
    id,
    createdAt: stat.mtime.toISOString(),
    size: stat.size,
    revision,
    contentAvailable: !tooLarge,
    reason,
  };

  // An identical snapshot already present means the file has not changed.
  try {
    await fs.access(path.join(store, `${id}.meta.json`));
    return meta;
  } catch { /* new snapshot */ }

  if (!tooLarge) await fs.writeFile(path.join(store, id), content);
  await fs.writeFile(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2));

  return meta;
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
 * snapshot, or it was too large to keep. For a reader that streams them
 * rather than holding them (#234).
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

/** The bytes of one snapshot, or null when it was too large to keep. */
export async function readRevision(places, id) {
  const found = await revisionFile(places, id);
  return found && fs.readFile(found.file).catch(() => null);
}

/**
 * Restore a snapshot over the live file.
 *
 * The current content is snapshotted first, so restoring is undoable and no
 * version is ever lost.
 */
export async function restoreRevision(
  places,
  absPath,
  id,
) {
  const content = await readRevision(places, id);
  if (content === null) return null;

  const previous = await recordRevision(places, absPath, "restore");
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, content);

  const all = await listRevisions(places);
  return { restored: all.find((r) => r.id === id) ?? null, previous };
}

// ---------------------------------------------------------------------------
// What still points at a kept version (ADR-0094)
// ---------------------------------------------------------------------------
// A record that names a file by the hash of its bytes stands on those bytes:
// put back, an approval holds again, a take's sound can be aligned again, a
// release is what was released. Where the file moved on, a kept version is
// the only copy. So before any is dropped every record of the project (the
// channel's, or the film's) is read for the hashes it says, and a version
// that has one of them stays.
//
// No list of the records is kept here: any SHA-256 in any JSON or YAML file
// of the project counts, so a record added to the engine is heard without a
// line in this file. That spares a few versions more than are needed, never
// one less. Told apart by hand are only:
//
// - a unit's journal, where most lines are past: the last approval of each
//   stage, and its last review unless it is a rejection; the take a person
//   selected last. A completed take names files kept in attempts/, so it
//   points at versions of those alone. `file-changed` lines name every kept
//   version there is (`previous`), and a `tool-run` line none: neither holds
//   one, or nothing could ever be freed.
// - a character's release, which says one hash for its whole folder: every
//   version of a file in that folder stays.
//
// The engine's own folders are not read: what is in `.revisions` is past,
// and the caches are made again.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { LOCKS_DIR, REVISIONS_DIR, STAGING_DIR } from "./engine-records.mjs";
import { ATTEMPTS_DIR } from "./takes.mjs";
import { JOURNAL_RELATIVE_PATH } from "./journal.mjs";

const NOT_READ = new Set([REVISIONS_DIR, LOCKS_DIR, STAGING_DIR, ".cache", ".cut", ".git", "node_modules"]);
const RECORD = /\.(json|jsonl|ya?ml)$/i;
const SHA256 = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const CHARACTER = "character.yaml";

/** A hash as a kept version's id says it. */
const revisionIn = (sha) => sha.slice(0, 16).toLowerCase();

/** Every SHA-256 a file says, read a piece at a time. */
async function hashesIn(file, found) {
  let left = "";
  for await (const piece of createReadStream(file, { encoding: "utf-8" })) {
    const text = left + piece;
    // A hash the piece cuts is read whole with the next one, with the character before it.
    const end = text.length - 66;
    for (const match of text.matchAll(SHA256)) if (match.index <= end) found(match[0]);
    left = text.slice(Math.max(0, end));
  }
  for (const [hash] of left.matchAll(SHA256)) found(hash);
}

/** The files a stage's reviews, or a selection, bind: their hashes. */
const boundBy = (data) => [...(data?.binding?.outputs ?? data?.outputs ?? []), ...(data?.binding?.inputs ?? data?.inputs ?? [])]
  .flatMap((one) => (typeof one?.sha256 === "string" ? [one.sha256] : []));

async function journalPointers(file, say, attempt) {
  const reviewed = new Map(), approved = new Map(), selected = new Map();
  for await (const line of createInterface({ input: createReadStream(file, { encoding: "utf-8" }), crlfDelay: Infinity })) {
    if (!/"(approval-|take-selected|stage-completed)/.test(line)) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue; // no event: every reader of the journal passes it by
    }
    const stage = event?.data?.stageId;
    if (event?.type === "approval-granted") approved.set(stage, event.data);
    if (["approval-granted", "approval-requested", "approval-rejected"].includes(event?.type)) reviewed.set(stage, event);
    if (event?.type === "take-selected") selected.set(stage, event.data);
    if (event?.type === "stage-completed") for (const one of event.data?.digests ?? []) if (typeof one?.sha256 === "string") attempt(one.sha256);
  }
  for (const data of approved.values()) for (const sha of boundBy(data)) say(sha, "approval");
  for (const { type, data } of reviewed.values()) if (type !== "approval-rejected") for (const sha of boundBy(data)) say(sha, "approval");
  for (const data of selected.values()) for (const sha of boundBy(data)) say(sha, "take");
}

/** The folders a character's releases are, as its manifest says them. */
async function releasesOf(file) {
  const text = await fs.readFile(file, "utf-8");
  return [...text.matchAll(/^\s*(?:-\s+)?["']?path["']?:\s*(["']?)(.+?)\1\s*(?:#.*)?$/gm)].map(([, , at]) => path.resolve(path.dirname(file), at));
}

/**
 * What points at kept versions, in the project whose folder is `projectDir`:
 * a function that says why the version of `revision` of the file at `real`
 * must stay (`approval`, `take`, `release` or `record`), or null. Throws when
 * a record is there and cannot be read: what it points at is not known.
 */
export async function keptPointers(projectDir, signal) {
  const why = new Map();
  const attempts = new Set();
  const releases = [];
  // The most telling reason is the one said.
  const RANK = { approval: 0, take: 1, record: 2 };
  const say = (sha, reason) => {
    const revision = revisionIn(sha);
    const now = why.get(revision);
    if (now === undefined || RANK[reason] < RANK[now]) why.set(revision, reason);
  };
  const gone = (error) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; // gone since it was listed: it says nothing
  };
  const walk = async (dir) => {
    signal?.throwIfAborted();
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch((error) => gone(error) ?? [])) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!NOT_READ.has(entry.name)) await walk(at);
      } else if (entry.isFile() && at.endsWith(path.sep + JOURNAL_RELATIVE_PATH)) {
        await journalPointers(at, say, (sha) => attempts.add(revisionIn(sha))).catch(gone);
      } else if (entry.isFile() && RECORD.test(entry.name)) {
        await hashesIn(at, (sha) => say(sha, "record")).catch(gone);
        if (entry.name.toLowerCase() === CHARACTER) releases.push(...(await releasesOf(at).catch((error) => gone(error) ?? [])));
      }
    }
  };
  await walk(projectDir);
  return (revision, real) => {
    if (releases.some((folder) => real.startsWith(folder + path.sep))) return "release";
    const reason = why.get(revision);
    if (reason) return reason;
    return attempts.has(revision) && real.split(path.sep).includes(ATTEMPTS_DIR) ? "take" : null;
  };
}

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
//   version of a file in that folder stays, and of what a link in it leads
//   to, which that hash is of too (@studio/cast, hashTree).
//
// Links are followed, since every reader of a record follows them. A level's
// folder (a series, an episode, a scene, a shot) can be anywhere, as it can
// for the engine. Any other link is held by the engine's one guard of a path
// (path-guard.mjs) to the library, or to the level it is in: where it leads
// out, or to nothing, what it points at is not known, and nothing may go.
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
import { CONTAINERS, projectKind } from "./layout.mjs";
import { isWithin, realPathOf } from "./path-guard.mjs";

const NOT_READ = new Set([REVISIONS_DIR, LOCKS_DIR, STAGING_DIR, ".cache", ".cut", ".git", "node_modules"]);
const RECORD = /\.(json|jsonl|ya?ml)$/i;
const SHA256 = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const CHARACTER = "character.yaml";
/** A name that says a file of some kind: no folder is called so, and a link of such a name that is no record is none, wherever it leads. */
const SOME_FILE = /\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,5}$/i;

/** A record is there, or may be, and cannot be read: what it points at is not known, so nothing may be dropped. */
export class RecordUnreadable extends Error {
  /** `record` is its path in the channel's or the film's folder. */
  constructor(record, why, cause) {
    super(`${record} ${why}: what it points at is not known, so nothing can be freed`, cause ? { cause } : undefined);
    this.name = "RecordUnreadable";
    this.code = "RECORD_UNREADABLE";
    this.record = record;
  }
}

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
async function releasesOf(file, parseYaml) {
  const doc = parseYaml(await fs.readFile(file, "utf-8"));
  const list = (value) => (Array.isArray(value) ? value : []);
  return list(doc?.forms).flatMap((form) => list(form?.releases)).flatMap((release) => (typeof release?.path === "string" ? [path.resolve(path.dirname(file), release.path)] : []));
}

/** The real folders a release's hash is of, and the real files a link in it leads to: what hashTree follows. */
async function heldByRelease(folder, dirs, files) {
  const real = await realPathOf(folder);
  if (dirs.has(real)) return;
  dirs.add(real);
  for (const entry of await fs.readdir(real, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return []; // the release's folder is gone: its files' versions are held all the same
    throw error;
  })) {
    const at = path.join(real, entry.name);
    if (entry.isDirectory()) await heldByRelease(at, dirs, files);
    if (!entry.isSymbolicLink()) continue;
    if (await fs.stat(at).then((stat) => stat.isDirectory(), () => false)) await heldByRelease(at, dirs, files);
    else files.add(await realPathOf(at));
  }
}

/**
 * What points at kept versions, in the channel or the film `project` of the
 * library at `root`: a function that says why the version of `revision` of
 * the file at `real` must stay (`approval`, `take`, `release` or `record`), or
 * null. Throws RecordUnreadable when a record is there, or may be, and cannot
 * be read. `parseYaml` is the engine's YAML parser, which this package has none of.
 */
export async function keptPointers(root, project, { parseYaml, signal }) {
  const why = new Map();
  const attempts = new Set();
  const releases = { dirs: new Set(), files: new Set() };
  // The most telling reason is the one said.
  const RANK = { approval: 0, take: 1, record: 2 };
  const say = (sha, reason) => {
    const revision = revisionIn(sha);
    const now = why.get(revision);
    if (now === undefined || RANK[reason] < RANK[now]) why.set(revision, reason);
  };

  const top = path.join(root, project);
  const library = await realPathOf(path.resolve(root));
  const [outer, inner] = CONTAINERS[projectKind(root, project)];
  /** Whether a path of the project is a level's folder, or the one that holds a level's. */
  const isLevel = (names) => names[0] === outer && (names.length < 3 || names[2] === inner) && names.length <= 4;
  const read = async (names, work) => {
    try {
      return await work();
    } catch (error) {
      if (error.name === "AbortError" || error instanceof RecordUnreadable) throw error;
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined; // gone since it was listed: it says nothing
      throw new RecordUnreadable(names.join("/"), "cannot be read", error);
    }
  };

  const seen = new Set();
  /** `names`: where it is, as the engine's readers name it; `real`: where that is; `bounds`: the folders a link in it may lead into. */
  const walk = async (names, real, bounds) => {
    if (seen.has(real)) return; // by another link, or round in a loop
    seen.add(real);
    for (const entry of await read(names, () => fs.readdir(real, { withFileTypes: true })) ?? []) {
      signal?.throwIfAborted();
      if (NOT_READ.has(entry.name)) continue;
      const named = [...names, entry.name];
      const at = path.join(real, entry.name);
      if (!entry.isSymbolicLink()) {
        if (entry.isDirectory()) await walk(named, at, bounds);
        else if (entry.isFile()) await file(named, at);
        continue;
      }
      if (SOME_FILE.test(entry.name) && !RECORD.test(entry.name)) continue;
      const to = await realPathOf(at);
      const level = isLevel(named);
      if (!level && !bounds.some((folder) => isWithin(folder, to))) throw new RecordUnreadable(named.join("/"), "is a link that leads out of the library");
      const stat = await fs.stat(to).catch((error) => {
        throw new RecordUnreadable(named.join("/"), "is a link to what is not there", error);
      });
      if (stat.isFile()) await file(named, to);
      else if (stat.isDirectory() && !NOT_READ.has(path.basename(to))) await walk(named, to, level ? [...bounds, to] : bounds);
    }
  };
  const file = async (names, at) => {
    if (names.slice(-2).join(path.sep) === JOURNAL_RELATIVE_PATH) {
      await read(names, () => journalPointers(at, say, (sha) => attempts.add(revisionIn(sha))));
    } else if (RECORD.test(names.at(-1))) {
      await read(names, () => hashesIn(at, (sha) => say(sha, "record")));
      if (names.at(-1).toLowerCase() !== CHARACTER) return;
      await read(names, async () => {
        for (const folder of await releasesOf(at, parseYaml)) await heldByRelease(folder, releases.dirs, releases.files);
      });
    }
  };
  const real = await realPathOf(top);
  await walk([], real, [library, real]);
  return (revision, at) => {
    if (releases.files.has(at)) return "release";
    for (let dir = path.dirname(at); ; dir = path.dirname(dir)) {
      if (releases.dirs.has(dir)) return "release";
      if (path.dirname(dir) === dir) break;
    }
    const reason = why.get(revision);
    if (reason) return reason;
    return attempts.has(revision) && at.split(path.sep).includes(ATTEMPTS_DIR) ? "take" : null;
  };
}

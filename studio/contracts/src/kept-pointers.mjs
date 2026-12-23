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
// Links are followed, since every reader of a record follows them, and what
// one is is told by what is there, never by its name. A level's folder (a
// series, an episode, a scene, a shot) can be anywhere, as it can for the
// engine. Any other link out of the library, or of the level it is in
// (path-guard.mjs), is to someone's own folder: media on another disk, with
// their records beside them. It is read, up to MOST_OUTSIDE entries. One that
// leads to more, to a folder the library is in, or to nothing, says that what
// it points at is not known, and nothing may go. Reading is all: whatever is
// dropped is found from the units' own folders (unit-space.mjs), not here.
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
/** How many files and folders are looked at behind one link out of the library: a disk of media has fewer, a system's more. */
export const MOST_OUTSIDE = 100_000;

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

/**
 * The folders a character's releases are, as its manifest says them: in the
 * character's own folder, where @studio/cast has them (forms.ts), also when the
 * manifest there is a link. One that climbs out of it is no release, and is
 * refused, as `releaseForm` refuses it.
 */
async function releasesOf(file, character, parseYaml) {
  const doc = parseYaml(await fs.readFile(file, "utf-8"));
  const list = (value) => (Array.isArray(value) ? value : []);
  const folders = new Set();
  for (const form of list(doc?.forms)) {
    for (const release of list(form?.releases)) {
      if (typeof release?.path !== "string") continue;
      const parts = release.path.split(/[\\/]/);
      if (parts.includes("..") || path.isAbsolute(release.path) || path.win32.isAbsolute(release.path)) throw new Error(`the release path ${release.path} leads out of the character's folder`);
      folders.add(path.join(character, ...parts));
    }
  }
  return folders;
}

/**
 * What points at kept versions, in the channel or the film `project` of the
 * library at `root`: a function that says why the version of `revision` of
 * the file at `real` must stay (`approval`, `take`, `release` or `record`), or
 * null. Throws RecordUnreadable when a record is there, or may be, and cannot
 * be read. `parseYaml` is the engine's YAML parser, which this package has none of;
 * one that refuses a document whose aliases multiply. `most` is for a test.
 */
export async function keptPointers(root, project, { parseYaml, signal, most = MOST_OUTSIDE }) {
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

  /**
   * Where the link at `at` leads: `{ to, isFile, outside }`. `outside` is what
   * is left to look at behind the link out of the library it is behind, or is
   * itself; null in the library, and in a level's folder.
   */
  const follow = async (names, at, bounds, outside, level = false) => {
    const to = await realPathOf(at);
    const stat = await fs.stat(to).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new RecordUnreadable(names.join("/"), "is a link to what is not there", error);
      throw new RecordUnreadable(names.join("/"), "cannot be read", error);
    });
    if (!stat.isDirectory()) return { to, isFile: stat.isFile(), outside };
    if (to !== library && isWithin(to, library)) throw new RecordUnreadable(names.join("/"), "is a link to a folder the library is in");
    if (level || bounds.some((folder) => isWithin(folder, to))) return { to, isFile: false, outside: null };
    return { to, isFile: false, outside: outside ?? { left: most, names } };
  };
  /** One more file or folder looked at. */
  const looked = (outside) => {
    signal?.throwIfAborted();
    if (outside && (outside.left -= 1) < 0) throw new RecordUnreadable(outside.names.join("/"), `is a link out of the library to more than ${most} files and folders`);
  };

  const seen = new Set();
  /** `names`: where it is, as the engine's readers name it; `at`: where that really is; `bounds`: the folders that are the library's, for a link in it. */
  const walk = async (names, at, bounds, outside) => {
    if (seen.has(at)) return; // by another link, or round in a loop
    seen.add(at);
    for (const entry of await read(names, () => fs.readdir(at, { withFileTypes: true })) ?? []) {
      looked(outside);
      const named = [...names, entry.name];
      const level = isLevel(named);
      if (NOT_READ.has(entry.name) && !level) continue;
      let one = { to: path.join(at, entry.name), isFile: entry.isFile(), outside };
      if (entry.isSymbolicLink()) one = await follow(named, one.to, bounds, outside, level);
      else if (!entry.isFile() && !entry.isDirectory()) continue; // a socket, a device: no record
      if (one.isFile) await file(named, one.to, at, { bounds, outside: one.outside });
      else if (entry.isDirectory() || entry.isSymbolicLink()) await walk(named, one.to, level ? [...bounds, one.to] : bounds, one.outside);
    }
  };
  const file = async (names, at, folder, within) => {
    if (names.slice(-2).join(path.sep) === JOURNAL_RELATIVE_PATH) {
      await read(names, () => journalPointers(at, say, (sha) => attempts.add(revisionIn(sha))));
    } else if (RECORD.test(names.at(-1)) || RECORD.test(at)) {
      await read(names, () => hashesIn(at, (sha) => say(sha, "record")));
      if (names.at(-1).toLowerCase() !== CHARACTER) return;
      await read(names, async () => {
        for (const release of await releasesOf(at, folder, parseYaml)) await hold(names, release, within);
      });
    }
  };
  /** Hold the real folders a release's hash is of, and the real files a link in it leads to: what @studio/cast's hashTree follows. */
  const hold = async (names, folder, { bounds, outside }) => {
    const there = await fs.lstat(folder).catch(() => null);
    const one = there ? await follow(names, folder, bounds, outside) : { to: await realPathOf(folder), outside };
    if (releases.dirs.has(one.to)) return;
    releases.dirs.add(one.to);
    const entries = await fs.readdir(one.to, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return []; // the release's folder is gone: its files' versions are held all the same
      throw error;
    });
    for (const entry of entries) {
      looked(one.outside);
      const at = path.join(one.to, entry.name);
      if (entry.isDirectory()) await hold(names, at, { bounds, outside: one.outside });
      else if (entry.isSymbolicLink()) {
        const { to, isFile } = await follow(names, at, bounds, one.outside);
        if (isFile) releases.files.add(to);
        else await hold(names, at, { bounds, outside: one.outside });
      }
    }
  };
  const real = await realPathOf(top);
  await walk([], real, [library, real], null);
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

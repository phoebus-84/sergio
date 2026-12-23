// ---------------------------------------------------------------------------
// What still points at a kept version (ADR-0094)
// ---------------------------------------------------------------------------
// A record that names a file by the hash of its bytes stands on those bytes:
// put back, an approval holds again, a take's sound can be aligned again, a
// release is what was released. Where the file moved on, a kept version is
// the only copy. So before any is dropped every record of the channel or the
// film that really holds the unit is read for the hashes it says, with those
// of every other that has a link into it (`projectsAbout`), and a version that
// has one of them stays.
//
// No list of the records is kept here: any SHA-256 in any JSON or YAML file
// of them counts, so a record added to the engine is heard without a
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
// Two records are held by their own names, not by a hash: their kept versions
// are read as the history of what they say (`isHistoryRecord`, ADR-0095), so
// none of them ever goes.
//
// The engine's own folders are not read: what is in `.revisions` is past,
// and the caches are made again.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import { createReadStream, readdirSync } from "node:fs";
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
/** The longest record read out of the library. The engine's largest are some megabytes. */
export const MOST_OUTSIDE_BYTES = 64 * 1024 * 1024;
/** How many paths a message names; the error has every one. */
const NAMED = 20;

/** A record is there, or may be, and cannot be read: what it points at is not known, so nothing may be dropped. */
export class RecordUnreadable extends Error {
  /** `record` is its path in the library; `records`, when several are so for one reason, every one. */
  constructor(record, why, { cause, records = [record] } = {}) {
    const more = records.length > NAMED ? ` (and ${records.length - NAMED} more)` : "";
    super(`${records.slice(0, NAMED).join(", ")}${more} ${why}: what is there is not known, so nothing can be freed`, cause ? { cause } : undefined);
    this.name = "RecordUnreadable";
    this.code = "RECORD_UNREADABLE";
    this.record = record;
    this.records = records;
  }
}

/** The folders of a level whose records are read by their history (ADR-0095), and what one is called there. */
const HISTORIES = [
  { folder: "references", record: /^[^/]+\.reference\.json$/i },
  { folder: "research/sources", record: /^[^/]+\.json$/i },
];

/**
 * Whether a file, by its path in its level, is a record whose history another
 * guarantee reads (ADR-0095): a reference picture's, `references/<id>.reference.json`,
 * or a research source's, `research/sources/<id>.json`, directly in that folder
 * of a level.
 */
export const isHistoryRecord = (at) => HISTORIES.some(({ folder, record }) => at.startsWith(`${folder}/`) && record.test(at.slice(folder.length + 1)));

/** A path from the library's top, from the nearest level it is in: `[scenes, a, shots, b, references]` of a film is a shot's `references`. */
function inLevel([, ...names], outer, inner) {
  const depth = names[0] !== outer || names.length < 2 ? 0 : names[2] !== inner || names.length < 4 ? 2 : 4;
  return names.slice(depth).join("/");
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

/** How long folders are listed before the thread is given back, in milliseconds. */
const LOOK_MS = 8;

const gone = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";

/** Which folder at the library's top a real path is in; null for one outside, and for the library itself. */
export const topOf = (library, real) => (real !== library && isWithin(library, real) ? path.relative(library, real).split(path.sep)[0] : null);

/**
 * The channels and films whose records can name a file of those in `about`
 * (names at the library's top): themselves, and each that has a link, of any
 * kind and at any depth, into one of these, or into one that has. Every other
 * one is looked through for links alone, and nothing of it is read.
 *
 * Of one that is not read, a link out of the library is looked behind for links
 * alone too, as far as a read goes, and no further is it followed: one that
 * comes back in to any of these, or may, throws LinkComesBack.
 *
 * A folder is listed at once, not waited for: a library has tens of thousands,
 * and each wait costs ten times the listing. The thread is given back every
 * LOOK_MS.
 */
export async function projectsAbout(root, about, signal) {
  const library = await realPathOf(path.resolve(root));
  const into = new Map();
  const outside = new Map();
  let from = performance.now();
  for (const project of await fs.readdir(library)) {
    if (project.startsWith(".")) continue;
    const tops = new Set();
    const outs = [];
    const [outer, inner] = CONTAINERS[projectKind(root, project)];
    const walk = async (top) => {
      const left = [{ names: [project], at: top }];
      while (left.length > 0) {
        const { names, at } = left.pop();
        if (performance.now() - from > LOOK_MS) {
          await new Promise((resolve) => setImmediate(resolve));
          signal?.throwIfAborted();
          from = performance.now();
        }
        let entries;
        try {
          entries = readdirSync(at, { withFileTypes: true });
        } catch (error) {
          if (gone(error)) continue;
          throw new RecordUnreadable(names.join("/"), "cannot be read", { cause: error });
        }
        for (const entry of entries) {
          const isFolder = entry.isDirectory();
          if (!isFolder && !entry.isSymbolicLink()) continue;
          const named = [...names, entry.name];
          if (NOT_READ.has(entry.name) && !isLevel(named, outer, inner)) continue;
          const to = path.join(at, entry.name);
          if (isFolder) left.push({ names: named, at: to });
          else {
            const led = await realPathOf(to);
            if (isWithin(library, led)) tops.add(led === library ? ALL : topOf(library, led));
            else if (!isWithin(top, led)) outs.push({ link: named.join("/"), to: led });
          }
        }
      }
    };
    const at = path.join(library, project);
    const real = await realPathOf(at);
    if (real !== at && isWithin(library, real)) tops.add(real === library ? ALL : topOf(library, real));
    await walk(real);
    into.set(project, tops);
    outside.set(project, outs);
  }
  const all = new Set(about);
  for (let size = -1; size !== all.size;) {
    size = all.size;
    for (const [project, tops] of into) if (reaches(tops, all)) all.add(project);
  }
  const looked = new Map();
  for (const [project, outs] of outside) {
    if (all.has(project)) continue;
    for (const { link, to } of outs) {
      if (!looked.has(to)) looked.set(to, await comesBack(library, to, signal));
      if (reaches(looked.get(to), all)) throw new LinkComesBack(link);
    }
  }
  return [...all].sort();
}

/** Every folder at the library's top: what a link to the library itself, or to a folder it is in, leads to. */
const ALL = Symbol("the whole library");
const reaches = (tops, all) => tops.has(ALL) || [...tops].some((top) => all.has(top));

/** A link of a channel that is not read leaves the library, and comes back in to what is being freed, or may: what its records name is not known. */
export class LinkComesBack extends Error {
  constructor(link) {
    super(`${link} is a link out of the library that leads back into it`);
    this.name = "LinkComesBack";
    this.link = link;
  }
}

/**
 * The folders at the library's top that links in the folder `from`, which is
 * out of it, lead back into; all of them where that cannot be told. Nothing
 * there, a disk that is off, leads nowhere. Waited for, a folder at a time: the
 * disk is anyone's.
 */
async function comesBack(library, from, signal) {
  const tops = new Set();
  if (isWithin(from, library)) return tops.add(ALL);
  const seen = new Set([from]);
  const left = [from];
  let entries = MOST_OUTSIDE;
  while (left.length > 0) {
    signal?.throwIfAborted();
    const at = left.pop();
    const listed = await fs.readdir(at, { withFileTypes: true }).catch((error) => (gone(error) ? [] : null)); // a file is no folder
    if (listed === null || (entries -= listed.length) < 0) return tops.add(ALL);
    for (const entry of listed) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const to = entry.isDirectory() ? path.join(at, entry.name) : await realPathOf(path.join(at, entry.name));
      if (isWithin(to, library)) return tops.add(ALL);
      if (isWithin(library, to)) tops.add(topOf(library, to));
      else if (!seen.has(to)) {
        seen.add(to);
        left.push(to);
      }
    }
  }
  return tops;
}

/** Whether a path, from the library's top, is a level's folder below a project, or the one that holds a level's. */
const isLevel = ([, ...names], outer, inner) => names[0] === outer && (names.length < 3 || names[2] === inner) && names.length <= 4;

/**
 * What points at kept versions, in the channels and films `projects` of the
 * library at `root`: a function that says why the version of `revision` of
 * the file at `real` must stay (`history`, `approval`, `take`, `release` or `record`), or
 * null. Throws RecordUnreadable when a record is there, or may be, and cannot
 * be read. `parseYaml` is the engine's YAML parser, which this package has none of;
 * one that refuses a document whose aliases multiply. `most` and `mostBytes` are for a test.
 */
export async function keptPointers(root, projects, { parseYaml, signal, most = MOST_OUTSIDE, mostBytes = MOST_OUTSIDE_BYTES }) {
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

  const library = await realPathOf(path.resolve(root));
  // Named together, for a person to mend them at once.
  const missing = [];
  const read = async (names, work) => {
    try {
      return await work();
    } catch (error) {
      if (error.name === "AbortError" || error instanceof RecordUnreadable) throw error;
      if (gone(error)) return undefined; // gone since it was listed: it says nothing
      throw new RecordUnreadable(names.join("/"), "cannot be read", { cause: error });
    }
  };

  /**
   * Where the link at `at` leads: `{ to, isFile, outside, far }`; null when
   * nothing is there, which is noted. `outside` is what is left to look at
   * behind the link out of the library it is behind, or is itself; null in the
   * library, and in a level's folder. `far`: a file there is no library's.
   */
  const follow = async (names, at, bounds, outside, level = false) => {
    const to = await realPathOf(at);
    const stat = await fs.stat(to).catch((error) => {
      if (gone(error)) return null;
      throw new RecordUnreadable(names.join("/"), "cannot be read", { cause: error });
    });
    if (!stat) {
      missing.push(names.join("/"));
      return null;
    }
    const within = bounds.some((folder) => isWithin(folder, to));
    if (!stat.isDirectory()) return { to, isFile: stat.isFile(), outside, far: !within };
    if (to !== library && isWithin(to, library)) throw new RecordUnreadable(names.join("/"), "is a link to a folder the library is in");
    if (level || within) return { to, isFile: false, outside: null };
    return { to, isFile: false, outside: outside ?? { left: most, names } };
  };
  /** One more file or folder looked at. */
  const looked = (outside) => {
    signal?.throwIfAborted();
    if (outside && (outside.left -= 1) < 0) throw new RecordUnreadable(outside.names.join("/"), `is a link out of the library to more than ${most} files and folders`);
  };

  const seen = new Set();
  /** The real folders of the records read by their history, where a link has them elsewhere, and what one is called there. */
  const histories = new Map();
  /** `names`: where it is, as the engine's readers name it; `at`: where that really is; `bounds`: the folders that are the library's, for a link in it. */
  const walk = async (names, at, bounds, outside, [outer, inner]) => {
    const own = inLevel(names, outer, inner);
    for (const { folder, record } of HISTORIES) {
      if (own === folder) histories.set(at, record);
      else if (own && folder.startsWith(`${own}/`)) histories.set(path.join(at, folder.slice(own.length + 1)), record);
    }
    if (seen.has(at)) return; // by another link, or round in a loop
    seen.add(at);
    for (const entry of await read(names, () => fs.readdir(at, { withFileTypes: true })) ?? []) {
      looked(outside);
      const named = [...names, entry.name];
      const level = isLevel(named, outer, inner);
      if (NOT_READ.has(entry.name) && !level) continue;
      let one = { to: path.join(at, entry.name), isFile: entry.isFile(), outside, far: outside !== null };
      if (entry.isSymbolicLink()) one = await follow(named, one.to, bounds, outside, level);
      else if (!entry.isFile() && !entry.isDirectory()) continue; // a socket, a device: no record
      if (!one) continue;
      if (one.isFile) await file(named, one.to, at, { bounds, outside: one.outside }, one.far);
      else if (entry.isDirectory() || entry.isSymbolicLink()) await walk(named, one.to, level ? [...bounds, one.to] : bounds, one.outside, [outer, inner]);
    }
  };
  const file = async (names, at, folder, within, far) => {
    const isJournal = names.slice(-2).join(path.sep) === JOURNAL_RELATIVE_PATH;
    if (!isJournal && !RECORD.test(names.at(-1)) && !RECORD.test(at)) return;
    if (far && ((await read(names, () => fs.stat(at)))?.size ?? 0) > mostBytes) throw new RecordUnreadable(names.join("/"), `is out of the library, and more than ${mostBytes} bytes`);
    if (isJournal) {
      await read(names, () => journalPointers(at, say, (sha) => attempts.add(revisionIn(sha))));
    } else {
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
    if (!one) return;
    if (releases.dirs.has(one.to)) return;
    releases.dirs.add(one.to);
    const entries = await fs.readdir(one.to, { withFileTypes: true }).catch((error) => {
      if (gone(error)) return []; // the release's folder is gone: its files' versions are held all the same
      throw error;
    });
    for (const entry of entries) {
      looked(one.outside);
      const at = path.join(one.to, entry.name);
      if (entry.isDirectory()) await hold(names, at, { bounds, outside: one.outside });
      else if (entry.isSymbolicLink()) {
        const led = await follow(names, at, bounds, one.outside);
        if (led?.isFile) releases.files.add(led.to);
        else await hold(names, at, { bounds, outside: one.outside });
      }
    }
  };
  for (const project of projects) {
    const real = await realPathOf(path.join(root, project));
    await walk([project], real, [library, real], null, CONTAINERS[projectKind(root, project)]);
  }
  if (missing.length > 0) throw new RecordUnreadable(missing[0], missing.length === 1 ? "is a link to what is not there" : "are links to what is not there", { records: missing });
  return (revision, at) => {
    if (histories.get(path.dirname(at))?.test(path.basename(at))) return "history";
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

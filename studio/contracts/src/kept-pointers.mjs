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

import * as path from "node:path";
import { createInterface } from "node:readline";
import { AT_ONCE } from "./disk-gate.mjs";
import * as fs from "./disk.mjs";
import { LOCKS_DIR, REQUESTS_DIR, REVISIONS_DIR, STAGING_DIR } from "./engine-records.mjs";
import { ATTEMPTS_DIR } from "./takes.mjs";
import { JOURNAL_RELATIVE_PATH, isAsideName } from "./journal.mjs";
import { CONTAINERS } from "./layout.mjs";
import { projectKindOf } from "./file-place.mjs";
import { isWithin, realPathOf } from "./path-guard.mjs";

const NOT_READ = new Set([REVISIONS_DIR, LOCKS_DIR, STAGING_DIR, REQUESTS_DIR, ".cache", ".cut", ".git", "node_modules"]);
const RECORD = /\.(json|jsonl|ya?ml)$/i;
const SHA256 = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const CHARACTER = "character.yaml";
/** How many folders are looked at behind one link out of the library, and records read: a disk of media has fewer, a system's more. Its other files come with their folder's listing and cost nothing. */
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
  for await (const piece of fs.createReadStream(file, { encoding: "utf-8" })) {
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
  for await (const line of createInterface({ input: fs.createReadStream(file, { encoding: "utf-8" }), crlfDelay: Infinity })) {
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

const gone = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";

/** Which folder at the library's top a real path is in; null for one outside, and for the library itself. */
export const topOf = (library, real) => (real !== library && isWithin(library, real) ? path.relative(library, real).split(path.sep)[0] : null);

/**
 * List the folders of `left` (each with its real place, `at`), some at once and
 * none held. `each` is handed what one holds, and answers the folders to look in after, or a promise of them; `untold` is
 * told of one that cannot be listed, and why. The first that throws ends it.
 *
 * By the call that answers to a callback: a library has tens of thousands of
 * folders, and a promise for each costs more than its listing.
 */
async function lookIn(left, { each, untold }) {
  let busy = 0, failed = false;
  await new Promise((resolve, reject) => {
    const fail = (error) => {
      failed = true;
      reject(error);
    };
    const goOn = (more) => {
      busy -= 1;
      for (const one of more) left.push(one);
      next();
    };
    const look = (folder) => fs.list(folder.at, (error, entries) => {
      if (failed) return;
      if (fs.failed()) return fail(fs.failed());
      if (error) {
        whyNotListed(folder.at, error).then((why) => goOn(why === null ? [] : untold(folder, why, error) ?? [])).catch(fail);
        return;
      }
      try {
        const more = each(folder, entries);
        if (Array.isArray(more)) goOn(more);
        else more.then(goOn).catch(fail);
      } catch (thrown) {
        fail(thrown);
      }
    });
    const next = () => {
      if (failed) return;
      if (left.length === 0 && busy === 0) return resolve();
      while (!failed && busy < AT_ONCE && left.length > 0) {
        busy += 1;
        look(left.pop());
      }
    };
    next();
  });
}

/**
 * What a folder that cannot be listed says of what is behind it. Nothing
 * (null), when it cannot be entered either: no name in it leads anywhere. Nor
 * when its own name begins with a dot, as a system's do on a disk
 * (`.Trashes`): no level and no unit is called so, so none is addressed
 * through it. Else that it can be entered: by a name it is not seen to have,
 * something behind it can be reached.
 */
async function whyNotListed(at, error) {
  if (gone(error)) return null;
  if (error.code !== "EACCES" && error.code !== "EPERM") return "cannot be read";
  if (path.basename(at).startsWith(".")) return null;
  return fs.access(at, fs.constants.X_OK).then(() => "can be entered but not listed", () => null);
}

/**
 * The channels and films whose records can name a file of those in `about`
 * (names at the library's top): themselves, and each that has a link, of any
 * kind and at any depth, into one of these, or into one that has. Every other
 * one is looked through for links alone, and nothing of it is read.
 *
 * Of one that is not read, a link out of the library is looked behind for links
 * alone too, up to `most` folders, and no further is it followed: one that comes
 * back in to any of these throws LinkComesBack, and one of which that could not
 * be told, LinkNotTold. A folder that does not answer throws NotAnswering
 * (disk-gate.mjs).
 */
export const projectsAbout = (root, about, { signal, answerMs, most = MOST_OUTSIDE } = {}) =>
  fs.reading({ signal, answerMs, names: [[path.resolve(root), ""]] }, () => projectsInto(root, about, most));

async function projectsInto(root, about, most) {
  const library = await realPathOf(path.resolve(root));
  fs.called(library, "");
  const into = new Map();
  const outside = new Map();
  const left = [];
  for (const project of await fs.readdir(library)) {
    if (project.startsWith(".")) continue;
    const [outer, inner] = CONTAINERS[await projectKindOf(root, project)];
    const at = path.join(library, project);
    const top = await realPathOf(at);
    if (!isWithin(library, top)) fs.called(top, project);
    const tops = new Set(), outs = [];
    if (top !== at && isWithin(library, top)) tops.add(top === library ? ALL : topOf(library, top));
    into.set(project, tops);
    outside.set(project, outs);
    left.push({ names: [project], at: top, top, tops, outs, outer, inner });
  }
  const each = (folder, entries) => {
    const { names, at, top, tops, outs, outer, inner } = folder;
    const more = [], links = [];
    for (const entry of entries) {
      const isFolder = entry.isDirectory();
      if (!isFolder && !entry.isSymbolicLink()) continue;
      const named = [...names, entry.name];
      if (NOT_READ.has(entry.name) && !isLevel(named, outer, inner)) continue;
      const to = path.join(at, entry.name);
      if (isFolder) more.push({ names: named, at: to, top, tops, outs, outer, inner });
      else links.push({ named, to });
    }
    if (links.length === 0) return more;
    return (async () => {
      for (const { named, to } of links) {
        const led = await realPathOf(to);
        if (isWithin(library, led)) tops.add(led === library ? ALL : topOf(library, led));
        else if (!isWithin(top, led)) outs.push({ link: named.join("/"), to: led });
      }
      return more;
    })();
  };
  await lookIn(left, {
    each,
    untold: ({ names }, why, cause) => { throw new RecordUnreadable(names.join("/"), why, { cause }); },
  });
  const all = new Set(about);
  for (let size = -1; size !== all.size;) {
    size = all.size;
    for (const [project, tops] of into) if (reaches(tops, all)) all.add(project);
  }
  const looked = new Map();
  for (const [project, outs] of outside) {
    if (all.has(project)) continue;
    for (const { link, to } of outs) {
      if (!looked.has(to)) {
        fs.called(to, link);
        looked.set(to, await comesBack(library, to, most));
      }
      const { tops, untold } = looked.get(to);
      if (reaches(tops, all)) throw new LinkComesBack(link);
      if (untold) throw new LinkNotTold(link, untold);
    }
  }
  return [...all].sort();
}

/** Every folder at the library's top: what a link to the library itself, or to a folder it is in, leads to. */
const ALL = Symbol("the whole library");
const reaches = (tops, all) => tops.has(ALL) || [...tops].some((top) => all.has(top));

/** A link of a channel that is not read leaves the library, and comes back in to what is being freed: what its records name is not known. */
export class LinkComesBack extends Error {
  constructor(link) {
    super(`${link} is a link out of the library that leads back into it`);
    this.name = "LinkComesBack";
    this.link = link;
  }
}

/** It could not be told whether a link of a channel that is not read comes back in: `why`. */
export class LinkNotTold extends Error {
  constructor(link, why) {
    super(`it could not be told whether ${link} leads back into the library: ${why}`);
    this.name = "LinkNotTold";
    this.link = link;
  }
}

/**
 * What the folder `from`, which is out of the library, leads back to by links in
 * it: `tops`, the folders at the library's top; and, when it could not all be
 * looked at, `untold`, why. Nothing there, a disk that is off, leads nowhere.
 */
async function comesBack(library, from, most) {
  const found = { tops: new Set(), untold: null };
  if (isWithin(from, library)) {
    found.tops.add(ALL);
    return found;
  }
  const seen = new Set([from]);
  let folders = 0;
  await lookIn([{ at: from }], {
    untold: ({ at }, why) => {
      found.untold ??= at === from ? `it ${why}` : `${path.relative(from, at).split(path.sep).join("/")} in it ${why}`;
    },
    each: async ({ at }, entries) => {
      const more = [];
      if ((folders += 1) > most) {
        found.untold = `it holds more than ${most} folders`;
        return more;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const to = entry.isDirectory() ? path.join(at, entry.name) : await realPathOf(path.join(at, entry.name));
        if (isWithin(to, library)) found.tops.add(ALL);
        else if (isWithin(library, to)) found.tops.add(topOf(library, to));
        else if (!seen.has(to) && folders <= most) {
          seen.add(to);
          more.push({ at: to });
        }
      }
      return more;
    },
  });
  return found;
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
export const keptPointers = (root, projects, { signal, answerMs, ...options }) =>
  fs.reading({ signal, answerMs, names: [[path.resolve(root), ""]] }, () => readPointers(root, projects, options));

async function readPointers(root, projects, { parseYaml, most = MOST_OUTSIDE, mostBytes = MOST_OUTSIDE_BYTES }) {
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
  fs.called(library, "");
  // Named together, for a person to mend them at once.
  const missing = [];
  const read = async (names, work) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof RecordUnreadable) throw error;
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
    if (!isWithin(library, to)) fs.called(to, names.join("/"));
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
  /** One more folder looked at, or record read. */
  const looked = (outside) => {
    if (outside && (outside.left -= 1) < 0) throw new RecordUnreadable(outside.names.join("/"), `is a link out of the library to more than ${most} folders and records`);
  };

  /** What a folder holds. One out of the library that cannot be listed may be no one's here to read (`whyNotListed`); in the library, it is a record's. */
  const listed = async (names, at, outside) => {
    return fs.readdir(at, { withFileTypes: true }).catch(async (error) => {
      const why = outside ? await whyNotListed(at, error) : gone(error) ? null : "cannot be read";
      if (why === null) return [];
      throw new RecordUnreadable(names.join("/"), why, { cause: error });
    });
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
    looked(outside);
    for (const entry of await listed(names, at, outside)) {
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
    // One that was set aside holds what it held: the copies of older takes, and what was approved then (ADR-0142).
    const isJournal = names.slice(-2).join(path.sep) === JOURNAL_RELATIVE_PATH || (names.at(-2) === path.dirname(JOURNAL_RELATIVE_PATH) && isAsideName(names.at(-1)));
    if (!isJournal && !RECORD.test(names.at(-1)) && !RECORD.test(at)) return;
    looked(within.outside);
    if (far && ((await read(names, () => fs.stat(at)))?.size ?? 0) > mostBytes) throw new RecordUnreadable(names.join("/"), `is out of the library, and more than ${mostBytes} bytes`);
    if (isJournal) {
      await read(names, () => journalPointers(at, say, (sha) => attempts.add(revisionIn(sha))));
    } else {
      await read(names, () => hashesIn(at, (sha) => say(sha, "record")));
      if (names.at(-1).toLowerCase() !== CHARACTER) return;
      for (const release of await read(names, () => releasesOf(at, folder, parseYaml)) ?? []) await hold(names, release, within);
    }
  };
  /** Hold the real folders a release's hash is of, and the real files a link in it leads to: what @studio/cast's hashTree follows. */
  const hold = async (names, folder, { bounds, outside }) => {
    const there = await fs.lstat(folder).catch(() => null);
    const one = there ? await follow(names, folder, bounds, outside) : { to: await realPathOf(folder), outside };
    if (!one) return;
    if (releases.dirs.has(one.to)) return;
    releases.dirs.add(one.to);
    looked(one.outside);
    for (const entry of await listed(names, one.to, one.outside)) { // gone, it holds its files' versions all the same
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
    const at = path.join(root, project);
    const real = await realPathOf(at);
    if (!isWithin(library, real)) fs.called(real, project);
    await walk([project], real, [library, real], null, CONTAINERS[await projectKindOf(root, project)]);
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

// ---------------------------------------------------------------------------
// What a unit takes on disk beside its files, and freeing it (ADR-0094)
// ---------------------------------------------------------------------------
// The engine keeps every content a change replaces, the frames an editor was
// shown, an index of what the media show and the records of the agent's
// turns, and removes none by itself. `unitSpace` says what each takes, for a
// unit and every unit below it. `freeSpace` drops, for a person and never by
// itself, the kept versions past a rule, and the two that can be made again.
// The dry run is the same code with nothing dropped.
//
// Nothing here is undone, so:
//
// - whether a version is kept is told by its bytes being there, never by a
//   record: stopped anywhere, what is read is true (file-revisions.mjs);
// - a file's versions are looked at, chosen and dropped under the file's own
//   lock: a change of it, or a restore, comes before or after, whole. One
//   held by another is left as it is, and said;
// - the run is noted in the library's `.locks/space/<run>.json` before the
//   first is dropped, and that goes only once the journal has its line. So a
//   run that was killed is said all the same, by the gateway's next start or
//   by the next run (`sayLeftFreeing`), from what the dropped versions'
//   records say: each names the run that dropped it.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as path from "node:path";
import { NotAnswering } from "./disk-gate.mjs";
import * as fs from "./disk.mjs";
import { EngineFolderRefused, engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { citedInCut } from "./cited-by-cut.mjs";
import { CUT_TIMELINE_PATH } from "./cut-timeline.mjs";
import { CUT_HISTORY_DIR, CUT_PIECES_DIR, EARLIER_PIECES_DIR, LOCKS_DIR, MEDIA_COPIES_DIR, REVISIONS_DIR, SECTIONS_DIR, SECTION_RECORDS_DIR, SECTIONS_HELD, sectionsHold } from "./engine-records.mjs";
import { FilesBusyError, isNameHeld, withLibraryLocks, withNameHeld } from "./file-locks.mjs";
import { placeAt, projectKindOf, realPathOf } from "./file-place.mjs";
import { dropVersion, droppedBy, keptOf, revisionOfFile, storedFiles } from "./file-revisions.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, ulid } from "./journal.mjs";
import { LinkComesBack, LinkNotTold, isHistoryRecord, keptPointers, projectsAbout, topOf } from "./kept-pointers.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SELF, SERIES_CONTAINER, SHOTS_CONTAINER, episodePathAs, historyPathAs, isLevelItself, sourcePath, unitLevelAs } from "./layout.mjs";
import { appendLevelEvent, levelJournal } from "./level-journal.mjs";
import { isWithin } from "./path-guard.mjs";
import { recoveredFiles } from "./recovered.mjs";
import { versionsNamed } from "./step-record.mjs";
import { isCacheMarked } from "./cache-mark.mjs";
import { isWriteTemporary } from "./write-temporary.mjs";

/** What a person who names no rule asks: versions replaced over this many days ago, but the last few of each file. */
export const FREE_SPACE_DEFAULTS = Object.freeze({ olderThanDays: 30, keepLast: 5 });

/** Said on the line and the answer of what was freed. */
export const FREED_FOR_GOOD = "What was freed is gone: no undo brings it back, and one that leads to a dropped version answers that it is no longer kept";

const DAY_MS = 24 * 60 * 60 * 1000;
const PREVIEWS = [".cache", "previews"];
const MEANING = [".cache", "media-index"];
/** Where a project keeps what is measured of its files, and their proxies among it (ADR-0081, ADR-0111). */
const MEASURED = MEDIA_COPIES_DIR.split("/");
/** Where a unit keeps the cuts its cut replaced (@studio/film's cut-history.ts, ADR-0112). */
const CUTS = CUT_HISTORY_DIR.split("/");
/** Where the pieces a cut was rendered from are kept (@studio/film's cut-render.ts). */
const PIECES = [CUT_PIECES_DIR, EARLIER_PIECES_DIR].map((dir) => dir.split("/"));
/** Where an episode keeps the files of its sections, and the records of what each was made from (@studio/episode's sections.ts, ADR-0117). */
const SECTIONS = SECTIONS_DIR.split("/");
const SECTION_RECORDS = SECTION_RECORDS_DIR.split("/");
const MARKS = [LOCKS_DIR, "space"];
/** How long the media index waits for a writer at work before it says it is busy (@av/media-index). */
const INDEX_WAIT_MS = 30_000;
/** How long a file held by another change is waited for: a moment, then it is left. */
const WAIT_MS = 250;

/** Whether each can be made again from what stays, how, and what that costs. */
const AGAIN = Object.freeze({
  keptVersions: { possible: false, how: "Nothing makes an earlier version again: once dropped it cannot be put back" },
  previews: { possible: true, how: "The editor draws a frame again when it is looked at: no money, and about a second a frame on this machine" },
  proxies: { possible: true, how: "A proxy is made again the next time it is asked for, when a cut is played or a file opened to scrub: no money and no provider, about a third of the film's length on this machine. Until then the original is played, which may scrub slowly" },
  mediaMeasures: { possible: true, how: "What a file is, its poster, its contact sheet and the drawing of its sound are made again the next time it is shown: no money and no provider, about half a second a file on this machine and two at once, so a grid of many fills slowly the first time" },
  sections: { possible: true, how: "A section is made again by rendering it (pva_render_sections): no money, and on this machine the time its render takes, which is about its share of the episode's, or seconds while the episode's render cache holds it. Until then a cut that cites one has no picture for it. It is made as the episode is now: one that is stale is not made again as it was, nor one of a section the episode has no more" },
  cutHistory: { possible: false, how: "Each is a cut as it was before an edit, and nothing makes one again: without them no edit of these cuts can be undone. They are never freed here; the oldest go by themselves after 200 steps" },
  mediaIndex: { possible: true, how: "pva_index_media_meaning reads every picture and clip of the channel or the film again: no money, minutes of this machine's processor for some hundreds of clips and hours for thousands. Until then nothing is found by what it shows; the search by words works" },
  turnRecords: { possible: false, how: "Each is the only whole list of the files a turn of the agent touched and could not record, and a line of the journal points at it: they are small, and never freed" },
  recovered: { possible: false, how: "Tools made these and could not put them in place, some of them paid for: put back what is wanted from .cache/recovered/ and clear the rest by hand" },
});

/**
 * What an answer's total leaves out, so that nobody shows it as all there is:
 * the pieces of a cut are a film's, or an episode's that has rendered one, and
 * only a channel has files in no unit.
 */
const NOT_MEASURED = Object.freeze({
  cutPieces: { what: "cutPieces", why: "The pieces a cut was rendered from (.cache/media/cut-pieces/ in its unit, and .cut/pieces/ from before, which the next render of the unit takes away): a render without them draws them again. They can be large, and are taken away on the disk. .cut/history/ is what an undo puts back, and is counted as cutHistory" },
  levelFiles: { what: "levelFiles", why: "The earlier versions of the channel's and the series' own files, which are in no unit" },
  otherCaches: { what: "otherCaches", why: "The rest of .cache/, what a tool at work is making (.making/), the keys of the requests that started work here (.requests/), some hundreds of bytes each beside its answer, and what each section of an episode was made from (.cut/sections/), some kilobytes each" },
});
/** Whether any of these units has some. */
async function hasPieces(units) {
  for (const { dir } of units) {
    for (const names of PIECES) {
      if (await engineFolder(dir, ...names).catch((error) => {
        if (error instanceof EngineFolderRefused) return null;
        throw error;
      })) return true;
    }
  }
  return false;
}
const isOwnLevel = (level) => level === "channel" || level === "series";
const notMeasured = (level, pieces) => [
  ...(["film", "scene", "shot"].includes(level) || pieces ? [NOT_MEASURED.cutPieces] : []),
  ...(level === "episode" || level === "source" ? [NOT_MEASURED.levelFiles] : []), // a channel's and a series' own are what was asked about
  NOT_MEASURED.otherCaches,
];

// ── The units asked about ───────────────────────────────────────────────────

/** The units in a container, as @studio/film lists them: a folder, or a link to one. */
async function foldersIn(dir) {
  const names = (await fs.readdir(dir).catch(() => [])).filter((name) => !/^[._]/.test(name)).sort();
  const are = await Promise.all(names.map((name) => fs.stat(path.join(dir, name)).then((stat) => stat.isDirectory(), () => false)));
  return names.filter((_, i) => are[i]);
}

/** What a reference names, a channel and a series themselves among them. */
const levelOf = (kind, ref) => (isLevelItself(kind, ref) ? (ref.series === SELF ? "channel" : "series") : unitLevelAs(kind, ref));

/** The unit and every one below it, itself first, each by its key and its real folder, one reached by two names once; null when it is not in the library. `as`: a `unit` alone, as its address names one (a channel has none called `_`), or a `level` itself, a channel or a series; else either. */
async function scopeOf(root, ref, as) {
  const kind = await projectKindOf(root, ref.channel);
  if (as === "level" && kind === "film") return null;
  if (as === "unit" && isLevelItself(kind, ref)) episodePathAs(kind, root, ref.channel, ref.series, ref.episode); // refuses the name
  if (kind === "film" && ref.series === SELF && ref.episode !== SELF) return null; // a shot in no scene
  const pathOf = (series, episode) => historyPathAs(kind, root, { channel: ref.channel, series, episode });
  const dir = pathOf(ref.series, ref.episode);
  if (!(await fs.stat(dir).then((stat) => stat.isDirectory(), () => false))) return null;
  const level = levelOf(kind, ref);
  const address = (at) => path.relative(path.resolve(root), path.resolve(at)).split(path.sep).join("/");
  const library = await realPathOf(path.resolve(root));
  fs.called(library, "");
  const units = [];
  const add = async (series, episode) => {
    const at = pathOf(series, episode);
    const real = await realPathOf(at);
    if (!isWithin(library, real)) fs.called(real, address(at));
    if (!units.some((unit) => unit.dir === real)) units.push({ key: `${ref.channel}/${series}/${episode}`, dir: real, at: address(at) });
  };
  await add(ref.series, ref.episode);
  if (level === "film" || level === "scene") {
    for (const scene of level === "scene" ? [ref.series] : await foldersIn(path.join(dir, SCENES_CONTAINER))) {
      if (level === "film") await add(scene, SELF);
      for (const shot of await foldersIn(path.join(pathOf(scene, SELF), SHOTS_CONTAINER))) await add(scene, shot);
    }
  }
  if (isOwnLevel(level)) {
    for (const series of level === "series" ? [ref.series] : await foldersIn(path.join(dir, SERIES_CONTAINER))) {
      if (level === "channel") await add(series, SELF);
      for (const episode of await foldersIn(path.join(pathOf(series, SELF), EPISODES_CONTAINER))) await add(series, episode);
    }
  }
  // What a channel's sources kept in their own folders, before their files had the channel's one store.
  const sources = level === "channel" ? await Promise.all((await foldersIn(path.join(dir, "sources"))).map((source) => realPathOf(path.join(dir, "sources", source)))) : [];
  return placed(root, { key: units[0].key, level, dir: units[0].dir, project: await realPathOf(path.join(root, ref.channel)), units, sources: sources.filter((source) => isWithin(units[0].dir, source)) });
}

/**
 * Say where each unit really is: `top`, the channel or the film that holds it,
 * null when no folder of this library does; and `folder`, its path in the
 * library when that is not its address, null when it is outside.
 */
async function placed(root, scope) {
  const library = await realPathOf(path.resolve(root));
  const units = scope.units.map((unit) => {
    const top = topOf(library, unit.dir);
    const folder = top === null ? null : path.relative(library, unit.dir).split(path.sep).join("/");
    return { ...unit, top, ...(folder === unit.at ? {} : { folder }) };
  });
  return { ...scope, library, units };
}

/** The scope without the units that are in no folder of this library: `left`, by their keys. */
function freeable(scope) {
  return { ...scope, units: scope.units.filter((unit) => unit.top !== null), left: scope.units.filter((unit) => unit.top === null).map((unit) => unit.key) };
}

// ── The kept versions of a scope ────────────────────────────────────────────

/**
 * The stores that hold versions of the scope's files: its units' own, and the
 * part about them of those of the levels around it, where what was changed
 * through those levels' routes was kept before a file had one store (ADR-0077).
 */
function storesOf(scope) {
  // A source's own first: of a file kept in both, it is the one that knows of the channel's.
  const sources = scope.units.some((unit) => unit.dir === scope.dir) ? scope.sources ?? [] : [];
  const stores = [...sources, ...scope.units.map(({ dir }) => dir)].map((dir) => ({ dir, under: "" }));
  for (const [i, unit] of scope.units.entries()) {
    // Of a unit in the first one's folder, what is around it is around that one, or is its own unit.
    if (unit.top === null || (i > 0 && unit.dir.startsWith(scope.dir + path.sep))) continue;
    const names = path.relative(scope.library, unit.dir).split(path.sep);
    for (let depth = names.length - 2; depth > 0; depth -= 2) stores.push({ dir: path.join(scope.library, ...names.slice(0, depth)), under: names.slice(depth).join("/") });
  }
  return stores;
}

/** The files of the scope with a kept version, each once, by its one key: `{ unit, path, place }`; and what is in their stores that is not the engine's. */
async function filesOf(root, scope) {
  const files = new Map();
  const strays = [];
  for (const { dir, under } of storesOf(scope)) {
    const stored = await storedFiles(dir, under);
    const holder = scope.units.find((one) => one.dir === dir)?.key ?? path.relative(scope.library, dir).split(path.sep).join("/");
    for (const at of stored.strays) strays.push({ what: "keptVersions", of: holder, path: `${REVISIONS_DIR}/${at}` });
    for (const key of stored.files) {
      // Not followed: what a file that is a link now held before is the link's own path's.
      const place = await placeAt(root, dir, path.join(dir, ...key.split("/")));
      if (!place || files.has(place.lock)) continue;
      const [own] = place.store;
      const unit = scope.units.find((one) => one.dir === own.levelDir);
      files.set(place.lock, { unit: (unit ?? scope).key, path: own.key, place, ...(unit && "folder" in unit ? { folder: unit.folder } : {}) });
    }
  }
  return { files: [...files.values()].sort((a, b) => a.unit.localeCompare(b.unit) || a.path.localeCompare(b.path)), strays };
}

const iso = (ms) => new Date(ms).toISOString();
const sum = (items, of) => items.reduce((total, item) => total + of(item), 0);
const oldestOf = (dates) => dates.reduce((least, one) => (least === null || one < least ? one : least), null);

/** Some versions of one file, as an answer says them. */
const asFile = ({ unit, path: name, folder }, versions) => ({
  unit, path: name, ...(folder === undefined ? {} : { folder }), count: versions.length, bytes: sum(versions, (one) => one.bytes),
  oldest: iso(Math.min(...versions.map((one) => one.keptAt))), newest: iso(Math.max(...versions.map((one) => one.keptAt))),
});
const bySize = (a, b) => b.bytes - a.bytes || a.unit.localeCompare(b.unit) || a.path.localeCompare(b.path);
const asVersions = (files) => ({ count: sum(files, (file) => file.count), bytes: sum(files, (file) => file.bytes), files: files.sort(bySize) });

// ── The folders the engine made ─────────────────────────────────────────────

/** The regular files in one of the engine's folders, at any depth; none followed through a link. */
async function filesUnder(dir, ...names) {
  const folder = await engineFolder(dir, ...names);
  const found = [];
  const walk = async (at) => {
    for (const entry of await fs.readdir(at, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) await walk(file);
      const stat = entry.isFile() ? await fs.lstat(file).catch(() => null) : null;
      if (stat) found.push({ file, bytes: stat.size, at: stat.mtimeMs });
    }
  };
  if (folder) await walk(folder);
  return found;
}
const measured = (files) => ({ files: files.length, bytes: sum(files, (one) => one.bytes) });

/** The units' records of turns. `journal/` may be a link, as the journal's writer follows one; `turns/` in it is the engine's own folder. */
async function turnsOf({ units }) {
  const all = [];
  for (const { dir } of units) all.push(...await filesUnder(await realPathOf(path.join(dir, "journal")), "turns"));
  return all;
}

/** What the engine calls a file there, by its path in the folder (@studio/film's renderUnitFrame; @av/media-index and the agent's media-meaning.ts). */
const OURS = {
  previews: /^frame-\d{6,}-r\d+\.jpg$/,
  mediaIndex: /^(?:index\.json(?:\.\d+\.part)?|rows\.\d+\.jsonl|vectors\.\d+\.f32|stills\/[0-9a-f]{64}\.jpg)$/,
  // The proxy of a file, by the file's hash (the gateway's media-proxies.ts).
  proxies: /^[0-9a-f]{64}\/proxy\.mp4$/,
  // What is measured of a file, and what it is drawn small by (the gateway's media-measures.ts).
  mediaMeasures: /^[0-9a-f]{64}\/(?:measure\.json|poster\.jpg|peaks\.json|sheet\.jpg)$/,
  cutHistory: /^(?:index|\d+)\.json$/,
  // What a section's file was made from, by its hash, and what is said of its last render (@studio/episode's sections.ts).
  sections: /^[^/~]+~(?:[0-9a-f]{16}|attempt)\.json$/,
};
/** What is being made there, or a gateway that was killed left half-made (media-proxies.ts, which removes it at the next start). */
const HALF_MADE = {
  proxies: /^\.[0-9a-f]{64}\.\d+\.\d+(?:\.[0-9a-f]{32})?\.proxy\.partial\.mp4$/,
  // Of a measure, a folder with what is made of it so far; of a sheet, a file in its file's folder (media-measures.ts).
  mediaMeasures: /^(?:\.[0-9a-f]{64}\.\d+\.\d+(?:\.[0-9a-f]{32})?\.partial\/.+|[0-9a-f]{64}\/\.sheet\.jpg\.\d+\.\d+(?:\.[0-9a-f]{32})?\.partial\.jpg)$/,
};
/** What a writer at work has there for a moment: neither counted, nor dropped, nor anyone else's. */
const AT_WORK = {
  previews: /^$/, mediaIndex: /^(?:writer\.lock.*|stills\/[0-9a-f-]{36}\.part\.jpg)$/,
  // The folder is the measures': what else is in it is theirs, and a proxy being made is its maker's.
  proxies: /^/, mediaMeasures: /^/,
  cutHistory: /^$/, sections: /^$/,
};

/** The engine's files in one of its folders, and the rest, which are left. `of` says whose folder it is. */
async function split(what, of, dir, names) {
  const folder = path.join(dir, ...names);
  const files = [], strays = [];
  for (const one of await filesUnder(dir, ...names)) {
    const at = path.relative(folder, one.file).split(path.sep).join("/");
    if (OURS[what].test(at)) files.push(one);
    else if (!AT_WORK[what].test(at) && !isWriteTemporary(one.file)) strays.push({ what, of, path: [...names, at].join("/") });
  }
  return { files, strays: strays.sort((a, b) => a.path.localeCompare(b.path)) };
}
/** The same of a folder that each unit has. */
async function ofUnits(what, { units }, names) {
  const all = { files: [], strays: [] };
  for (const { key, dir } of units) {
    const { files, strays } = await split(what, key, dir, names);
    all.files.push(...files);
    all.strays.push(...strays);
  }
  return all;
}
const previewsOf = (scope) => ofUnits("previews", scope, PREVIEWS);
const cutsOf = (scope) => ofUnits("cutHistory", scope, CUTS);
/** The scope's episodes: what has sections, and a cut that may cite them. A film's units have none. */
const episodesOf = ({ level, units }) => (level === "episode" ? units : isOwnLevel(level) ? units.filter(({ key }) => !key.endsWith(`/${SELF}`)) : []);
/**
 * What the episodes' cuts say of their sections' files (ADR-0116, ADR-0117).
 * `stays`: `cited`, by a clip of its episode's cut; `unread`, where that cut is
 * there and cannot be read, so that each file is taken as cited; null for one no
 * cut has. A cut is read again when its file is another than the one read: one
 * edited while space is freed is held to what it says then.
 */
function citing(scope) {
  const episodes = new Map(episodesOf(scope).map(({ dir, key }) => [dir, key]));
  const read = new Map();
  const isCitedIn = async (dir) => {
    const stamp = await fs.stat(path.join(dir, CUT_TIMELINE_PATH)).then((is) => [is.dev, is.ino, is.size, is.mtimeMs, is.ctimeMs].join(":"), (error) => {
      if (fs.failed()) throw error;
      return error.code;
    });
    if (read.get(dir)?.stamp !== stamp) read.set(dir, { stamp, isCited: await citedInCut(dir) });
    return read.get(dir).isCited;
  };
  return {
    stays: async ({ dir, path: file }) => {
      if (!episodes.has(dir)) return null;
      const isCited = await isCitedIn(dir);
      return isCited === null ? "unread" : (await isCited(file)) ? "cited" : null;
    },
    /** The episodes whose cut cannot be read, whatever files they have. */
    unread: async () => {
      const keys = [];
      for (const [dir, key] of episodes) if ((await isCitedIn(dir)) === null) keys.push(key);
      return keys.sort();
    },
  };
}
const inOrder = (files) => files.sort((a, b) => a.unit.localeCompare(b.unit) || a.path.localeCompare(b.path));
/** Which of the sections' files the episodes' cuts cite. */
async function citedOf(scope, files) {
  const cuts = citing(scope);
  const cited = [];
  for (const one of files) if ((await cuts.stays(one)) === "cited") cited.push({ unit: one.unit, path: one.path });
  const unread = await cuts.unread();
  return { citedByCut: unread.length > 0 ? null : cited.length, cited: inOrder(cited), unread };
}
/** What a file is, for one looked at to be the one that goes: another of its name, or one written over, is not. */
const identityOf = async (file) => {
  const at = await fs.lstat(file).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return at?.isFile() ? [at.dev, at.ino, at.size, at.mtimeMs, at.ctimeMs].join(":") : null;
};
/**
 * Whether one of `records` is of the section `id`, and of these very bytes. A
 * file of a size none says is not read. What cannot be read names nothing: a
 * disk that does not answer ends the whole of it all the same (disk.mjs).
 */
async function isRendered({ file, bytes }, id, records) {
  const named = new Set();
  for (const record of records.filter((one) => path.basename(one.file).startsWith(`${id}~`))) {
    const said = await fs.readFile(record.file, "utf-8").then(JSON.parse).catch(() => null);
    if (said?.kind === "SectionRender" && said.section === id && said.file?.bytes === bytes) named.add(said.file.hash);
  }
  if (named.size === 0) return false;
  // A piece at a time: a section of an hour is larger than what is read at once.
  const hash = createHash("sha256");
  try {
    for await (const piece of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(piece);
  } catch {
    return false;
  }
  return named.has(`sha256:${hash.digest("hex")}`);
}
const strayOf = (unit, file) => ({ what: "sections", of: unit.key, path: path.relative(unit.dir, file).split(path.sep).join("/") });
/**
 * The files the episodes' sections were rendered to: those whose bytes a
 * record names. Any other there, one written over since it was rendered
 * included, is someone's: it is left, and named. A folder that is a link is
 * none the engine writes in: nothing in it is counted, or goes. Nor is a
 * record believed that this engine may not have written (cache-mark.mjs). The records
 * stay: by them a file that was freed is said to have been.
 */
const sectionsOf = async (scope) => {
  const all = { files: [], strays: [] };
  for (const unit of scope.units) {
    const records = await split("sections", unit.key, unit.dir, SECTION_RECORDS);
    const own = records.files.length > 0 && await isCacheMarked(unit.dir);
    const there = await filesUnder(unit.dir, ...SECTIONS).catch((error) => {
      if (error instanceof EngineFolderRefused) return [];
      throw error;
    });
    all.strays.push(...records.strays);
    for (const one of there.filter(({ file }) => !isWriteTemporary(file))) {
      const id = path.basename(one.file, ".mp4");
      const isOne = path.dirname(one.file) === path.join(unit.dir, ...SECTIONS) && one.file.endsWith(".mp4");
      const identity = isOne ? await identityOf(one.file) : null;
      if (identity !== null && own && await isRendered(one, id, records.files)) all.files.push({ ...one, unit: unit.key, dir: unit.dir, path: strayOf(unit, one.file).path, identity });
      else all.strays.push(strayOf(unit, one.file));
    }
  }
  return all;
};
const indexOf = ({ key, project }) => split("mediaIndex", key.split("/")[0], project, MEANING);
/** The proxies of the channel's or the film's files: kept by a file's bytes, so one for every unit that holds them. */
const proxiesOf = ({ key, project }) => split("proxies", key.split("/")[0], project, MEASURED);
/** What is measured of the same files: kept the same way, beside their proxies. */
const measuresOf = ({ key, project }) => split("mediaMeasures", key.split("/")[0], project, MEASURED);
/** What goes of a project's `.cache/media/` when asked, by the rule's name. */
const COPIES = { proxies: proxiesOf, mediaMeasures: measuresOf };
const halfMadeOf = async (what, { project }) => measured((await filesUnder(project, ...MEASURED))
  .filter(({ file }) => HALF_MADE[what].test(path.relative(path.join(project, ...MEASURED), file).split(path.sep).join("/"))));

// ── What there is ───────────────────────────────────────────────────────────

async function measure(root, scope) {
  const kept = [];
  const stored = await filesOf(root, scope);
  const previews = await previewsOf(scope);
  const index = await indexOf(scope);
  const proxies = await proxiesOf(scope);
  const halfMade = await halfMadeOf("proxies", scope);
  const measures = await measuresOf(scope);
  const cuts = await cutsOf(scope);
  const sections = await sectionsOf(scope);
  for (const file of stored.files) {
    const versions = await keptOf(file.place.store);
    if (versions.length > 0) kept.push({ ...asFile(file, versions), ...(isHistoryRecord(file.path) ? { why: "history" } : {}) });
  }
  const turns = await turnsOf(scope);
  const recovered = { files: 0, bytes: 0, oldest: null };
  for (const { dir } of scope.units) {
    const one = await recoveredFiles(dir);
    recovered.files += one.count;
    recovered.bytes += one.bytes;
    recovered.oldest = oldestOf([recovered.oldest, one.oldest].filter((date) => date !== null));
  }
  const answer = {
    unit: scope.key, level: scope.level,
    keptVersions: { ...asVersions(kept), oldest: oldestOf(kept.map((file) => file.oldest)), again: AGAIN.keptVersions },
    previews: { ...measured(previews.files), again: AGAIN.previews },
    mediaIndex: { of: scope.key.split("/")[0], ...measured(index.files), again: AGAIN.mediaIndex },
    proxies: { of: scope.key.split("/")[0], ...measured(proxies.files), halfMade, again: AGAIN.proxies },
    mediaMeasures: { of: scope.key.split("/")[0], ...measured(measures.files), halfMade: await halfMadeOf("mediaMeasures", scope), again: AGAIN.mediaMeasures },
    cutHistory: { ...measured(cuts.files), again: AGAIN.cutHistory },
    sections: { ...measured(sections.files), ...(await citedOf(scope, sections.files)), again: AGAIN.sections },
    turnRecords: { ...measured(turns), oldest: turns.length > 0 ? iso(Math.min(...turns.map((one) => one.at))) : null, again: AGAIN.turnRecords },
    recovered: { ...recovered, again: AGAIN.recovered },
  };
  return { ...answer, bytes: sum([answer.keptVersions, answer.previews, answer.mediaIndex, answer.proxies, answer.proxies.halfMade, answer.mediaMeasures, answer.mediaMeasures.halfMade, answer.cutHistory, answer.sections, answer.turnRecords, answer.recovered], (one) => one.bytes), strays: [...stored.strays, ...previews.strays, ...index.strays, ...cuts.strays, ...sections.strays], notMeasured: notMeasured(scope.level, await hasPieces(scope.units)) };
}

/**
 * What a unit and every unit below it take on disk beside their files, and
 * whether each can be made again: UnitSpace of unit-space.schema.json. Null
 * when the unit is not in the library. Reads only.
 */
export async function unitSpace(root, ref, { as } = {}) {
  const scope = await scopeOf(root, ref, as);
  return scope && measure(root, scope);
}

/** The same of a channel's source, which is worked in by the same tools and is no unit. */
export async function sourceSpace(root, channel, source) {
  const dir = await realPathOf(sourcePath(root, channel, source));
  const key = `${channel}/sources/${source}`;
  return measure(root, await placed(root, { key, level: "source", dir, project: await realPathOf(path.join(root, channel)), units: [{ key, dir, at: key }] }));
}

// ── Which versions go ───────────────────────────────────────────────────────

/** `pointers` once they are needed: reading every record of a project for nothing to drop is waste. */
const once = (work) => {
  let made;
  return () => (made ??= work());
};

/**
 * Which versions of a file go by the rule, and why each of the others stays:
 * among the last of the file (`last`), replaced since (`recent`), of a record
 * whose history is read (`history`), named by a step left undone (`step`), the bytes
 * the file holds now (`held`), or pointed at (kept-pointers.mjs).
 */
async function choose({ path: name, place }, { cutoff, keepLast, pointers }) {
  const goes = [];
  const stays = [];
  let held, named;
  for (const [i, version] of (await keptOf(place.store)).entries()) {
    const why = await (async () => {
      if (i < keepLast) return "last";
      if (version.keptAt > cutoff) return "recent";
      if (isHistoryRecord(name)) return "history";
      // Asked under the file's lock, of the steps as they are: one left since the records were read is known (ADR-0106).
      if ((named ??= await versionsNamed(place.store[0].levelDir, place.store[0].key)).has(version.id)) return "step";
      const revision = version.revision;
      const now = await fs.lstat(place.real).catch(() => null);
      if (now?.isFile() && now.size === version.size && (held ??= await revisionOfFile(place.real)) === revision) return "held";
      return (await pointers())(revision, place.real);
    })();
    if (why === null) goes.push(version);
    else stays.push({ why, bytes: version.bytes });
  }
  return { goes, stays };
}

const WHYS = ["last", "recent", "history", "step", "held", "approval", "take", "release", "record"];
const spared = (stays) => WHYS.flatMap((why) => {
  const some = stays.filter((one) => one.why === why);
  return some.length === 0 ? [] : [{ why, count: some.length, bytes: sum(some, (one) => one.bytes) }];
});

// ── The run ─────────────────────────────────────────────────────────────────

const isWhole = (value, least) => Number.isSafeInteger(value) && value >= least;

/**
 * Hold, against every process, each channel and film a run drops files of,
 * and the one asked. By where they really are, so that two names of one are
 * one; in one order; and refused at once when another has any, so that no
 * run waits for one that waits for it.
 */
function withHeld(root, scope, work) {
  const names = [...new Set([scope.project, ...scope.units.flatMap((unit) => (unit.top === null ? [] : [path.join(scope.library, unit.top)]))])].sort();
  const hold = (i) => (i === names.length ? work() : withNameHeld(root, `free space of ${names[i]}`, () => hold(i + 1), () => new FreeingUnderWay()));
  return hold(0);
}

/**
 * Where a link leads could not be told, or a disk did not answer, and why: what
 * is named there is not known. `after`: what had gone when a drop was ended so
 * (`count` of versions and `others`), and `removing`, what was asked to go and
 * is not known to have.
 */
export class LinkUntold extends Error {
  constructor(unit, { message, link, remedy = "Link to the folder that holds what is used rather than to more, make it listable, or remove the link, and ask again" }, after) {
    super(after
      ? `Freeing the space of ${unit} was ended: ${message}. ${after.count} kept versions${after.others > 0 ? ` and ${after.others} files that can be made again` : ""} went before, and ${after.journaled ? "its journal says so" : "its journal will say so once it can be written"}${after.removing ? `. ${after.removing} was asked to go and is not confirmed: it may still go when the disk answers` : ""}. ${remedy}`
      : `The space of ${unit} is not freed: ${message}. ${remedy}`);
    this.name = "LinkUntold";
    this.code = "LINK_NOT_TOLD";
    this.unit = unit;
    this.link = link;
    if (after) this.after = after;
  }
}

/** The unit is a link to a folder of no channel or film of this library: another's, whose locks are not held here, or none's. */
export class UnitElsewhere extends Error {
  constructor(unit, link) {
    super(link === undefined
      ? `${unit} is a link to a folder out of this library: what is at work there, and what else points at its versions, is not known here, so its space is not freed`
      : `${link} is a link that leaves this library and leads back into it, to what holds ${unit}: what names its versions by that way is not known here, so its space is not freed`);
    this.name = "UnitElsewhere";
    this.code = "UNIT_ELSEWHERE";
    this.unit = unit;
    if (link !== undefined) this.link = link;
  }
}

const BACK = "Bring the disk it is on back, or remove the link, and ask again (the gateway may have to be started again to let go of a disk that never answers)";

/** What could not be told of the disks as the space of `unit` was asked about, as its refusal. */
const untoldOf = (unit) => (error) => {
  if (error instanceof LinkNotTold) throw new LinkUntold(unit, error);
  if (error instanceof NotAnswering) throw new LinkUntold(unit, { message: error.message, link: error.link, remedy: BACK });
  throw error instanceof LinkComesBack ? new UnitElsewhere(unit, error.link) : error;
};

/** Another run is freeing space of the same channel or film. */
export class FreeingUnderWay extends FilesBusyError {
  constructor() {
    super("Space of this channel or film is being freed already: nothing was dropped, try again when it has ended");
    this.name = "FreeingUnderWay";
  }
}

/**
 * Free space of a unit and every unit below it: SpaceFreed of
 * unit-space.schema.json. With `dryRun`, what the same request would drop,
 * and nothing changes. Null when the unit is not in the library.
 *
 * Only a person drops: a run whose `origin` is not `human` throws. `signal`
 * stops it after the file it is at; what was dropped until then is said. It
 * ends a dry run with its reason. A disk that does not answer in `answerMs`
 * ends either before anything is dropped (LinkUntold).
 * `parseYaml` reads the records written in YAML, as the engine does.
 * `removeMediaIndex` removes the index in a folder under the index's own lock
 * (@av/media-index, which this package does not know).
 */
export async function freeSpace(root, ref, {
  dryRun, olderThanDays = FREE_SPACE_DEFAULTS.olderThanDays, keepLast = FREE_SPACE_DEFAULTS.keepLast,
  keptVersions = true, previews = false, mediaIndex = false, proxies = false, mediaMeasures = false, sections = false, citedSections = false,
}, { as, origin, correlationId, parseYaml, removeMediaIndex, signal, answerMs, warn, now = Date.now } = {}) {
  if (typeof dryRun !== "boolean") throw new TypeError("say whether it is a dry run");
  if (!isWhole(olderThanDays, 1) || !isWhole(keepLast, 1)) throw new RangeError("olderThanDays and keepLast are whole numbers from 1");
  if (citedSections && !sections) throw new TypeError("the sections a cut cites go with the sections: ask for those");
  if (!dryRun && origin !== "human") throw new Error("Only a person frees space: nothing was dropped");
  if (keptVersions && !parseYaml) throw new TypeError("no way to read the YAML records was given");
  if (!dryRun && mediaIndex && !removeMediaIndex) throw new TypeError("no way to remove the media index was given");
  const names = [[path.resolve(root), ""]];
  const work = async (free) => {
    const found = await scopeOf(root, ref, as);
    if (!found) return null;
    if (found.units[0].top === null) throw new UnitElsewhere(found.key);
    const scope = freeable(found);
    const at = now();
    return free({
      root, ref, scope, rule: { olderThanDays, keepLast, keptVersions, previews, mediaIndex, proxies, mediaMeasures, sections, citedSections }, at, origin, correlationId, parseYaml, removeMediaIndex, signal, answerMs, warn,
      cutoff: at - olderThanDays * DAY_MS,
    });
  };
  const untold = untoldOf(`${ref.channel}/${ref.series}/${ref.episode}`);
  if (dryRun) return fs.reading({ signal, answerMs, names }, () => work(async (run) => answerOf(run, await drop(run, null)))).catch(untold);
  await sayLeftFreeing(root, { warn, answerMs }).catch(untold);
  // Not stopped by `signal` in the middle of a file; a disk that does not answer ends it, whatever was made of that on the way.
  return fs.within({ answerMs, names }, () => work((run) => withHeld(root, run.scope, () => dropAndSay(run))).catch((error) => {
    untold(error instanceof LinkUntold ? error : fs.failed() ?? error);
  }));
}

/** Drop what the rule says, or, with no `id`, say what it would. Ended by a disk that does not answer (`fs.failed()`), what went until then. */
async function drop(run, id) {
  const { scope } = run;
  const result = { files: [], stays: [], skipped: scope.left.map((unit) => ({ what: "unit", unit, why: "elsewhere" })), strays: [], previews: null, mediaIndex: null, proxies: null, mediaMeasures: null, sections: null, stopped: false };
  try {
    await dropInto(result, run, id);
  } catch (error) {
    if (!id || !fs.failed()) throw error;
  }
  return result;
}

async function dropInto(result, { root, scope, rule, at, cutoff, parseYaml, removeMediaIndex, signal, answerMs, warn }, id) {
  const pointers = once(async () => {
    const projects = await projectsAbout(root, [scope.key.split("/")[0], ...scope.units.map((unit) => unit.top)], { signal, answerMs });
    return keptPointers(root, projects, { parseYaml, signal, answerMs });
  });
  const stopped = () => id !== null && signal?.aborted === true && (result.stopped = true);
  const leave = (what, why, error) => {
    result.skipped.push({ ...what, why });
    if (error) warn?.(`${what.path ?? what.what} was left as it is, its space not freed: ${error.message}`);
  };

  const stored = rule.keptVersions ? await filesOf(root, scope) : { files: [], strays: [] };
  result.strays.push(...stored.strays);
  for (const file of stored.files) {
    if (stopped()) break;
    const by = { cutoff, keepLast: rule.keepLast, pointers };
    let chosen;
    try {
      chosen = await choose(file, by);
      if (id && chosen.goes.length > 0) {
        const gone = [];
        try {
          chosen = await withLibraryLocks(root, [file.place.lock], async (held) => {
            const again = await choose(file, by);
            for (const version of again.goes) {
              await held.check();
              await dropVersion(version, { at: iso(at), run: id });
              gone.push(version);
            }
            return again;
          }, { waitMs: WAIT_MS });
        } finally {
          chosen = { ...chosen, goes: gone };
        }
      }
    } catch (error) {
      if (error.name === "AbortError") {
        if (!id) throw error;
        stopped();
        break;
      }
      // Records that cannot be read, or a store that is a link: nothing may be chosen. A file's own trouble is that file's.
      if (!id || !chosen) throw error;
      const busy = error instanceof FilesBusyError;
      if (!fs.failed()) leave({ what: "keptVersions", unit: file.unit, path: file.path }, busy ? "busy" : "failed", busy ? null : error);
    }
    if (chosen.goes.length > 0) result.files.push(asFile(file, chosen.goes));
    if (fs.failed()) throw fs.failed();
    result.stays.push(...chosen.stays);
  }

  if (rule.previews && !stopped()) {
    result.previews = { files: 0, bytes: 0 };
    const previews = await previewsOf(scope);
    result.strays.push(...previews.strays);
    for (const one of previews.files) {
      if (id) await fs.rm(one.file, { force: true });
      result.previews.files += 1;
      result.previews.bytes += one.bytes;
    }
  }

  if (rule.sections && !stopped()) {
    const sections = await sectionsOf(scope);
    const kept = { files: 0, bytes: 0, each: [] };
    result.sections = { files: 0, bytes: 0, kept, citedByCut: 0, cited: [], unread: [] };
    const cuts = citing(scope);
    let isKnown = true;
    result.strays.push(...sections.strays);
    const busy = new Map();
    for (const one of sections.files) {
      if (stopped()) break;
      // What a cut has stays, unless a person asked for it too: asked of the cut as it is now.
      const why = await cuts.stays(one);
      if (why !== null && !rule.citedSections) {
        kept.files += 1;
        kept.bytes += one.bytes;
        kept.each.push({ unit: one.unit, path: one.path, why });
        continue;
      }
      // One being made is not taken from under who makes it: the episode's are left, and said.
      if (id && !busy.has(one.dir)) {
        busy.set(one.dir, await isNameHeld(root, sectionsHold(one.dir), Date.now, SECTIONS_HELD));
        if (busy.get(one.dir)) leave({ what: "sections", unit: one.unit }, "busy");
      }
      if (busy.get(one.dir)) continue;
      if (id) {
        // Written over since its bytes were read: it is someone's now.
        const is = await identityOf(one.file);
        if (is !== one.identity) {
          if (is !== null) result.strays.push(strayOf(scope.units.find((unit) => unit.dir === one.dir), one.file));
          continue;
        }
        await fs.rm(one.file, { force: true });
      }
      result.sections.files += 1;
      result.sections.bytes += one.bytes;
      if (why === "cited") result.sections.cited.push({ unit: one.unit, path: one.path });
      if (why === "unread") isKnown = false;
    }
    inOrder(kept.each);
    result.sections.citedByCut = isKnown ? inOrder(result.sections.cited).length : null;
    result.sections.unread = await cuts.unread();
  }

  for (const [what, of] of Object.entries(COPIES)) {
    if (!rule[what]) continue;
    if (topOf(scope.library, scope.project) === null) {
      // The channel's or the film's folder is out of the library: so are these, and nothing there goes.
      result[what] = { files: 0, bytes: 0 };
      result.skipped.push({ what, why: "elsewhere" });
      continue;
    }
    if (stopped()) break;
    // Each is a file of its own, made again when it is asked for: one being made is not among them yet.
    result[what] = { files: 0, bytes: 0 };
    for (const one of (await of(scope)).files) {
      if (stopped()) break;
      if (id) {
        await fs.rm(one.file, { force: true });
        // What said which file the proxy was goes with it, and the folder once nothing is in it.
        if (what === "proxies") await fs.rm(path.join(path.dirname(one.file), "proxy.json"), { force: true });
        await fs.rmdir(path.dirname(one.file)).catch(() => undefined);
      }
      result[what].files += 1;
      result[what].bytes += one.bytes;
    }
  }

  if (rule.mediaIndex && topOf(scope.library, scope.project) === null) {
    // The channel's or the film's folder is out of the library: so is its index, and nothing there goes.
    result.mediaIndex = { files: 0, bytes: 0 };
    result.skipped.push({ what: "mediaIndex", why: "elsewhere" });
  } else if (rule.mediaIndex && !stopped()) {
    const index = await indexOf(scope);
    const before = measured(index.files);
    result.strays.push(...index.strays);
    if (id && before.files > 0) {
      try {
        const at = path.join(scope.project, ...MEANING);
        await fs.removeApart(at, () => removeMediaIndex(at), INDEX_WAIT_MS, signal);
        for (const { file } of (await indexOf(scope)).files) if (path.basename(path.dirname(file)) === "stills") await fs.rm(file, { force: true });
      } catch (error) {
        if (fs.failed()) {
          fs.failed().removing ??= path.join(scope.project, ...MEANING); // how much of it went is not known
          throw error;
        }
        const busy = error?.code === "busy";
        if (signal?.aborted && error === signal.reason) { // the gateway stops: not waited for, and it may go all the same
          result.stopped = true;
          result.unconfirmed = path.join(scope.project, ...MEANING);
        } else leave({ what: "mediaIndex" }, busy ? "busy" : "failed", busy ? null : error);
      }
    }
    result.mediaIndex = id ? lessNow(before, measured((await indexOf(scope)).files)) : before;
  }
  return result;
}

const lessNow = (before, now) => ({ files: Math.max(0, before.files - now.files), bytes: Math.max(0, before.bytes - now.bytes) });

function answerOf({ scope, rule }, result, said) {
  const kept = asVersions(result.files);
  const again = (what, key) => what && { ...what, again: AGAIN[key] };
  return {
    unit: scope.key, level: scope.level, dryRun: said === undefined, rule,
    bytes: kept.bytes + (result.previews?.bytes ?? 0) + (result.mediaIndex?.bytes ?? 0) + (result.proxies?.bytes ?? 0) + (result.mediaMeasures?.bytes ?? 0) + (result.sections?.bytes ?? 0),
    keptVersions: { ...kept, again: AGAIN.keptVersions }, spared: spared(result.stays), skipped: result.skipped, strays: result.strays,
    previews: again(result.previews, "previews"), mediaIndex: again(result.mediaIndex, "mediaIndex"), proxies: again(result.proxies, "proxies"), mediaMeasures: again(result.mediaMeasures, "mediaMeasures"), sections: again(result.sections, "sections"),
    note: FREED_FOR_GOOD,
    ...(said === undefined ? {} : { run: said.run, stopped: result.stopped, journaled: said.journaled }),
  };
}

// ── The line, whatever becomes of the run ───────────────────────────────────

const markOf = async (root, run) => path.join(await makeEngineFolder(await fs.realpath(root), ...MARKS), `${run}.json`);

/** Write the line of what a run dropped, unless it dropped nothing. Whether nothing is left to say. */
async function sayFreed(root, { dir, level }, ref, { run, origin, correlationId, rule, partial, kept, previews, mediaIndex, proxies, mediaMeasures, sections, unconfirmed }, warn) {
  const bytes = kept.bytes + (previews?.bytes ?? 0) + (mediaIndex?.bytes ?? 0) + (proxies?.bytes ?? 0) + (mediaMeasures?.bytes ?? 0) + (sections?.bytes ?? 0);
  if (kept.count === 0 && !previews?.files && !mediaIndex?.files && !proxies?.files && !mediaMeasures?.files && !sections?.files && !unconfirmed) return { said: true, journaled: false };
  const what = `the space-freed line of ${ref.channel}/${ref.series}/${ref.episode}`;
  let written = false;
  try {
    // A unit that went took its journal with it: none is made for it.
    const event = {
      type: "space-freed", actor: "human", episode: { channel: ref.channel, series: ref.series, episode: ref.episode }, correlationId,
      data: {
        origin, run, bytes, note: FREED_FOR_GOOD,
        ...(rule.keptVersions ? { rule: { olderThanDays: rule.olderThanDays, keepLast: rule.keepLast }, keptVersions: kept } : {}),
        ...(previews ? { previews } : {}), ...(mediaIndex ? { mediaIndex } : {}), ...(proxies ? { proxies } : {}), ...(mediaMeasures ? { mediaMeasures } : {}), ...(sections ? { sections: { files: sections.files, bytes: sections.bytes } } : {}), ...(partial ? { partial } : {}), ...(unconfirmed ? { unconfirmed } : {}),
      },
    };
    if ((await fs.stat(dir)).isDirectory()) written = (await (isOwnLevel(level) ? appendLevelEvent(root, event.episode, event) : appendJournalEvent(dir, event))) !== null;
    if (!written) warn?.(`${what} could not be appended to its journal: what was freed is gone, and the journal does not say it yet`);
  } catch (error) {
    warn?.(`${what} was not written: ${error.message}`);
  }
  return { said: written, journaled: written };
}

async function dropAndSay(work) {
  const { root, ref, scope, rule, origin, correlationId, at, warn } = work;
  const run = `space_${ulid()}`;
  const mark = await markOf(root, run);
  const temporary = path.join(path.dirname(mark), `.${run}.part`);
  const noted = {
    run, unit: { channel: ref.channel, series: ref.series, episode: ref.episode }, at: iso(at), origin, rule, ...(correlationId ? { correlationId } : {}),
    // What the two that no record names took before, to tell what went of them.
    ...(rule.previews ? { previews: measured((await previewsOf(scope)).files) } : {}),
    ...(rule.mediaIndex ? { mediaIndex: measured((await indexOf(scope)).files) } : {}),
    ...(rule.proxies ? { proxies: measured((await proxiesOf(scope)).files) } : {}),
    ...(rule.mediaMeasures ? { mediaMeasures: measured((await measuresOf(scope)).files) } : {}),
    ...(rule.sections ? { sections: measured((await sectionsOf(scope)).files) } : {}),
  };
  await fs.writeFile(temporary, JSON.stringify(noted));
  await fs.rename(temporary, mark);
  let result;
  try {
    result = await drop(work, run);
  } catch (error) {
    // What went before it broke is said, now or by the next to look.
    if (await sayLeft(root, noted, warn).catch(() => false)) await fs.rm(mark, { force: true });
    throw error;
  }
  const { count, bytes } = asVersions(result.files);
  const ended = fs.failed();
  const removing = ended ? ended.removing : result.unconfirmed;
  const unconfirmed = removing && !isWriteTemporary(removing) ? path.relative(scope.library, removing).split(path.sep).join("/") : undefined;
  const say = async () => {
    const { said, journaled } = await sayFreed(root, scope, ref, {
      run, origin, correlationId, rule, kept: { count, files: result.files.length, bytes }, previews: result.previews, mediaIndex: result.mediaIndex, proxies: result.proxies, mediaMeasures: result.mediaMeasures, sections: result.sections, unconfirmed,
      ...(ended ? { partial: "interrupted" } : result.stopped ? { partial: "stopped" } : {}),
    }, warn);
    if (said) await fs.rm(mark, { force: true });
    return journaled;
  };
  // The run asks nothing more; its line is asked for anew, and waited for no longer than anything.
  const journaled = ended ? await fs.within({ answerMs: work.answerMs }, () => say().catch(() => false)) : await say();
  if (ended) {
    const others = (result.previews?.files ?? 0) + (result.mediaIndex?.files ?? 0) + (result.proxies?.files ?? 0) + (result.mediaMeasures?.files ?? 0) + (result.sections?.files ?? 0);
    const after = count + others > 0 || unconfirmed ? { count, others, journaled, ...(unconfirmed ? { removing: unconfirmed } : {}) } : undefined;
    throw new LinkUntold(scope.key, { message: ended.message, link: ended.link, remedy: BACK }, after);
  }
  return answerOf(work, result, { run, journaled });
}

/**
 * Say in their journals what runs that were killed had dropped, or whose line
 * could not be written: from the records of the versions they dropped. One
 * still at work is left. Answers how many are left.
 */
export const sayLeftFreeing = (root, { warn, answerMs } = {}) => fs.within({ answerMs, names: [[path.resolve(root), ""]] }, () => sayAllLeft(root, warn));

async function sayAllLeft(root, warn) {
  const folder = await engineFolder(await fs.realpath(root), ...MARKS);
  if (!folder) return 0;
  let left = 0;
  const marks = (await fs.readdir(folder)).filter((name) => /^space_[0-9A-Z]{26}\.json$/.test(name));
  for (const [i, name] of marks.entries()) {
    const before = left;
    const mark = path.join(folder, name);
    try {
      const said = await fs.readFile(mark, "utf-8").then(JSON.parse);
      const scope = await scopeOf(root, said.unit).then((all) => all && freeable(all), () => null);
      await withHeld(root, scope ?? { project: path.join(root, said.unit.channel), units: [] }, async () => {
        if (await fs.lstat(mark).then(() => false, () => true)) return; // said meanwhile by its own run
        if (await sayLeft(root, said, warn)) await fs.rm(mark, { force: true });
        else left += 1;
      });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      left += 1;
      if (!(error instanceof FreeingUnderWay)) warn?.(`what a run that freed space dropped could not be said (${name}): ${error.message}`);
    }
    if (fs.failed()) return before + marks.length - i; // a disk did not answer: this one and those after are for the next to look
  }
  return left;
}

async function sayLeft(root, { run, unit, origin, rule, correlationId, previews, mediaIndex, proxies, mediaMeasures, sections }, warn) {
  const scope = await scopeOf(root, unit).then((all) => all && freeable(all), () => null);
  if (!scope) return true; // the unit went, and its journal with it
  // What is no journal of a level's own is not read, and takes no line: the note stays until it does.
  const journal = await (isOwnLevel(scope.level) ? levelJournal(scope.dir) : Promise.resolve()).then(() => fs.readFile(path.join(scope.dir, JOURNAL_RELATIVE_PATH), "utf-8")).catch(() => "");
  if (journal.includes(`"${run}"`)) return true;
  const dropped = new Map();
  for (const { dir, under } of storesOf(scope)) {
    for (const one of await droppedBy(dir, run, under)) {
      const file = path.join(dir, one.path);
      dropped.set(file, [...(dropped.get(file) ?? []), one]);
    }
  }
  const all = [...dropped].flatMap(([file, versions]) => versions.map((one) => ({ key: `${file}\0${one.id}`, bytes: one.bytes })));
  const { said } = await sayFreed(root, scope, unit, {
    run, origin, correlationId, rule, partial: "interrupted",
    kept: { count: new Set(all.map((one) => one.key)).size, files: dropped.size, bytes: sum(all, (one) => one.bytes) },
    previews: previews && lessNow(previews, measured((await previewsOf(scope)).files)),
    mediaIndex: mediaIndex && lessNow(mediaIndex, measured((await indexOf(scope)).files)),
    proxies: proxies && lessNow(proxies, measured((await proxiesOf(scope)).files)),
    mediaMeasures: mediaMeasures && lessNow(mediaMeasures, measured((await measuresOf(scope)).files)),
    sections: sections && lessNow(sections, measured((await sectionsOf(scope)).files)),
  }, warn);
  return said;
}

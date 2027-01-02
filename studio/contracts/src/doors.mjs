// ---------------------------------------------------------------------------
// Whether a file may be written where it would be, asked wherever one is
// ---------------------------------------------------------------------------
// The file routes ask two doors before they change a file: the engine's, for
// the records it alone writes, and a person's, for the files the agent may
// not change (ADR-0073). Other code writes in the library too: a style, a
// film's documents, a review, a take put in place. It asks here, by the same
// look at the library (guarded-names.mjs).
//
// Who is asking, and the look, are carried by the asynchronous context of what
// is being served, as the ledger of ADR-0090 is: a request of the gateway, a
// call of a tool. The look is taken once, before the work (`atTheDoors`), since
// much of what writes cannot wait for one. A write for the agent that finds no
// look is refused, and names what was to take it: nothing is written unasked.
//
// guarded-write.mjs writes; this only says whether it may.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import * as path from "node:path";
import { CONTAINERS, FILM_MANIFEST, SCENE_MANIFEST, SHOT_MANIFEST, WORKSPACE_DIR } from "./layout.mjs";
import { PRICE_FILES, RENDER_DIR, engineRecordAt, guardedName, isPeoplePlace, personsRecordOn } from "./engine-records.mjs";
import { realPathOf, rendersNamedIn } from "./file-place.mjs";
import { FilesBusyError } from "./file-locks.mjs";
import { NO_SETTINGS, isNoSettings, settingsNow, textHeld } from "./budget-said.mjs";
import { settingsChange } from "./settings-said.mjs";
import { takesKeptCut } from "./cut-kept.mjs";
import { UNCOUNTED, isCounted, movesRead, whichLibrary, OVERTAKEN } from "./library-moves.mjs";
import { movedAt, movesOf, movingIn, whichFolder } from "./move-at-once.mjs";
import { isReadForIt, mayDecide, neverRead, whoDecidesChange } from "./who-decides.mjs";
import { madeAtOnce, madeSoFar } from "./one-at-a-time.mjs";
import { carryTouched, hasLedger } from "./older-spend.mjs";
import { guardedAt, guardedNames, isInCacheWay, isPersons, keptThroughLinks, madeAt, refuseWhileUnknown } from "./guarded-names.mjs";

/** One for the process, however many copies of this module are loaded in it (built packages, and a test's own). */
const shared = (globalThis[Symbol.for("@studio/contracts/doors")] ??= { here: new AsyncLocalStorage(), by: undefined, said: new Set() });

/** A write refused by one of the doors: `operator` for a person's file, `ENGINE_RECORD` for the engine's. Nothing was written. */
export class DoorRefused extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "DoorRefused";
    this.code = code;
    this.details = details;
  }
}

/** Something of the library was moved since it was looked at: looked at again, the same may pass. */
export class MovedMeanwhile extends FilesBusyError {
  constructor() {
    super("Something was moved in the library while this request was served: nothing more was changed, try again");
    this.name = "MovedMeanwhile";
  }
}

const GONE = "The library is not where it was when this was asked: its folder is gone, or another has its name. Nothing more was changed, and it is not made again: put it back, or connect the disk it is on";

/** The library was there as what is served looked at it, and is not there, or is another folder, as it would write: nothing makes it again. */
export class LibraryGone extends FilesBusyError {
  constructor() {
    super(GONE);
    this.name = "LibraryGone";
    this.why = GONE;
  }
}

/** Refuse where the library at `root` was the folder `was`, and is not now; `was` null, it was not there yet, and what is made first in it makes it. */
export function refuseWhereGone(root, was) {
  if (was !== null && was !== undefined && whichFolder(root) !== was) throw new LibraryGone();
}

/** Whether an error is the doors' answer: a refusal, or what says to ask again (FILE_BUSY). It is said as it is, whatever was being made. */
export const isRefusal = (error) => error instanceof DoorRefused || error instanceof FilesBusyError;

const NOTHING = /\s*[:.,;]\s*nothing (?:more )?was [^.]*(?:\.\s*|$)/i;
const AGAIN = /[\s.,;]*(?:and )?(?:try again\b|ask again\b|the same can be asked again\b).*$/is;

/** Why, of a refusal said about something that was made all the same: its message without that nothing was changed, and without to try again. */
export const reasonOf = (message) => message.replace(NOTHING, ". ").replace(AGAIN, "").trim().replace(/\.+$/, "");

/** Say that this process is the agent's own: what writes in it with no context is the agent's. */
export function agentsProcess() {
  shared.by = "agent";
}

/** Run `work` as asked by `by`, through `entry` (a route, a tool), of the places `touches`, when they are known, or those of what it is part of; what writes finds the look that `atTheDoors` took. */
export function askedThrough({ by, entry, touches = shared.here.getStore()?.touches, step, writer }, work) {
  // Nobody is held to nothing: only the engine's own work is nobody's, and it is held to its store (`enginesOwn`).
  if (by !== "human" && by !== "agent") throw new Error(`who asked for ${entry} was not said, a person or the agent: nothing was done. It is a fault of the engine's, to be reported`);
  return shared.here.run({ by, entry, touches, step, writer, look: null, store: shared.here.getStore()?.store }, work);
}

/** Who asked for what is being served, the step it is, and who writes its lines when a person did not ask: for what is written in one go and said in the history after. */
export function whoAsks() {
  const here = shared.here.getStore();
  return { origin: here?.by ?? shared.by ?? "agent", step: here?.step, writer: here?.writer };
}

/** The library that what is being served has looked at; undefined where it has not. */
export const lookedAt = () => shared.here.getStore()?.look?.root;

/**
 * Take a look at the library and do `work` with it: what `work` writes, at
 * once or later, is asked for by it, but for what comes here again.
 */
export async function atTheDoors(root, work) {
  const here = shared.here.getStore();
  const by = here?.by ?? shared.by;
  // Counted before: what is moved while it is taken is not in it for sure.
  const real = await realPathOf(path.resolve(root));
  // Once it was there, it is that one for all that is served: a look taken again does not go by another in its place.
  const folder = here?.look?.root === real && here.folder ? here.folder : await whichLibrary(real);
  const [seen, moves] = [madeSoFar(real).alone, by === "agent" ? await movesRead(real, path.resolve(root)) : "a person's"];
  const look = await guardedNames(root, null, null, { touches: by === "agent" ? undefined : here?.touches });
  // What is served goes on with it too.
  if (here) Object.assign(here, { look, seen, moves, folder });
  return shared.here.run({ by, entry: here?.entry, touches: here?.touches, step: here?.step, writer: here?.writer, look, seen, moves, folder, store: here?.store, outer: here }, work);
}

/** How often the library is looked at for a work done in one go; a test may give its own. */
export const looks = { most: 20 };

/**
 * Do `work` in one go, by a look taken for it: it writes at once, and is done
 * when it returns. Where something was moved while the library was looked at,
 * and nothing is written yet, it is looked at again, `looks.most` times at
 * most: after that others move faster than it is looked at, and it is refused
 * (MovedMeanwhile). Of several files, what is asked for once the first is
 * written goes by the same look: a work asks for all its places first
 * (guarded-write.mjs `placeAsked`), and none is left out for a move beside it.
 */
export async function inOneGo(root, work) {
  for (let taken = 1; ; taken += 1) {
    let wrote = false;
    try {
      return await atTheDoors(root, () => {
        const here = shared.here.getStore();
        here.oneGo = { begun: false };
        try {
          const done = work();
          if (typeof done?.then === "function") throw new Error("what is done in one go waited for something. It is a fault of the engine's, to be reported");
          return done;
        } finally {
          wrote = here.oneGo.begun;
          here.oneGo = undefined;
        }
      });
    } catch (error) {
      if (!(error instanceof MovedMeanwhile) || wrote || taken >= looks.most) throw error;
    }
  }
}

/**
 * Ask, by a look taken for it, for what is to be written beside something that
 * takes a while, and then do that: `ask` asks at once, with `placeAsked`, and
 * where something was moved meanwhile it asks again by another look, as
 * `inOneGo` does. What `work` writes after goes by the same look.
 */
export async function askedFirst(root, ask, work) {
  for (let taken = 1; ; taken += 1) {
    let asked = false;
    try {
      return await atTheDoors(root, () => {
        const here = shared.here.getStore();
        here.oneGo = { begun: false };
        ask();
        asked = true;
        here.oneGo = { begun: true };
        return work();
      });
    } catch (error) {
      if (!(error instanceof MovedMeanwhile) || asked || taken >= looks.most) throw error;
    }
  }
}

/**
 * Do `work` in one go, by a look taken for it, for the engine itself: what it
 * keeps for itself, the record `own` in the folder `store`, and is nobody's
 * wish, whatever request it is part of. `store` is said by where it is on the
 * disk.
 *
 * No person's record is held from what nobody asked for, so this holds the
 * work to its store: every place it asks for, whatever asks within, is judged
 * by where it is on the disk. It is in that store, by the name it was asked by
 * with no link at it nor on the way to it, or it is refused: what stands at a
 * name is taken away or replaced, never written through. What is moved or
 * copied there comes from there. The store is a folder of the engine's own
 * record `own`: a project, a folder above it or a person's record is none, and
 * nothing is begun.
 *
 * In a process that is the agent's (`agentsProcess`) it is the agent's all the
 * same: a person's file is refused to it, by any of its names. Who calls it is
 * a list (gateway test/library-writers.test.ts).
 */
export async function enginesOwn(root, { own, store }, work) {
  const said = { own, root: path.resolve(root), at: path.resolve(store) };
  return shared.here.run({ by: undefined, entry: `the engine's own ${own}`, touches: [store], look: null, store: said }, () => inOneGo(root, () => {
    askWhichStore(shared.here.getStore().look, said);
    return work();
  }));
}

/** Where `file` is in the library as it is on the disk, by the names it is asked by: no link in it is followed. */
const inLibrary = ({ disk, root }, said, file) => (disk.holds(said.root, file) ? path.join(root, path.relative(said.root, file)) : file);
/** The engine's record a place is, by its own names. A project kept elsewhere, by a link in the library, has its store there. */
const recordOf = (look, place) => (look.disk.holds(look.root, place) ? byName(look, place) : engineRecordAt(place.split(path.sep), true));

/** Throw when what the engine does for itself (`enginesOwn`) names no store of the engine's: a folder of that record, and no person's. */
function askWhichStore(look, said) {
  const store = inLibrary(look, said, said.at);
  if (isPersons(said.own) || recordOf(look, store) !== said.own) throw outOfStore(path.relative(look.root, store).split(path.sep).join("/"), said.own);
}

/** Throw when what the engine does for itself (`enginesOwn`) would write, or take from, `real`, asked as `asked`, and not in the store it said. */
function askForStore(look, said, asked, real, named) {
  const { disk } = look;
  const [store, place] = [inLibrary(look, said, said.at), inLibrary(look, said, path.resolve(asked))];
  if (disk.key(place) === disk.key(real) && disk.holds(store, real) && !disk.holds(real, store) && recordOf(look, real) === said.own) return;
  throw outOfStore(named, said.own);
}

/**
 * Throw when what is moved or copied from `file`, which is at `real`, may not be put where it is
 * asked for: what the engine does for itself (`enginesOwn`) puts in its store
 * only what is there already. Asks nothing of any other work.
 */
export function askWhereFrom(file, real) {
  const { store, look } = shared.here.getStore() ?? {};
  if (!store) return;
  if (!look) throw outOfStore(path.basename(file), store.own);
  askForStore(look, store, file, real, path.relative(look.root, path.resolve(file)).split(path.sep).join("/"));
}
const outOfStore = (named, own) => new DoorRefused("ENGINE_RECORD", `${named} is not in the store the engine keeps there (${own}), or is a link: that store is all it writes for itself, and through no link. Nothing was written`, { path: named, record: own });

/** What a name is, to a person who reads a refusal. */
const PERSONS = {
  settings: "where a person's settings are read",
  "cut-record": "the record a cut is held to",
  "reference-picture": "the record of a reference picture, which says whether it may be used",
  prices: "where a person says what is paid",
  "review-thread": "a review thread, with what a person said in it (ADR-0080): read it, and answer them in the conversation",
  cast: "where a series or a film says who plays what (ADR-0052), which the agent changes with pva_cast alone",
  character: "the record of a character (ADR-0052), which the agent makes and changes with pva_create_character and pva_update_character alone",
  location: "the record of a place (ADR-0133), which the agent makes and changes with pva_create_place and pva_update_place alone",
  people: "where a person says whose decisions count (ADR-0127)",
};

const refusal = (record, named) => (isPersons(record)
  ? new DoorRefused("operator", `${named} is ${PERSONS[record]} (ADR-0073): it is a person's to change, not the agent's. Nothing was written`, { path: named })
  : new DoorRefused("ENGINE_RECORD", `${named} is, or leads to, a record only the engine writes (${record}): it can be read, not changed. Nothing was written`, { path: named, record }));

/** What makes a level what it is, said to the agent that would make it. */
export const MARK_REFUSED = "would make a film of a channel, where nothing in it is read as it was (ADR-0073): that is not the agent's to do. A film is made with the tool, or the page, that makes one. Nothing was written";
const LOST_REFUSED = "is where a link of the library leads, and would be a person's file there (ADR-0073): it is a person's to make, not the agent's. Nothing was written";

/** Why the agent may not make what is not there yet at `real`, beside its being a guarded name; null when it may. */
export const refusedToMake = (look, real) => whyNotMade(madeAt(look, real));
const whyNotMade = (made) => (made === null ? null : made.mark === undefined ? LOST_REFUSED : MARK_REFUSED);

/** Throw when the agent may not change the file at `real`, a person's by its own name or by one that leads to it: for the history function, whose engine's door is its own. `own`, the record its writer keeps. */
export function askForPerson(look, asked, real, own) {
  const named = path.relative(look.root, path.resolve(asked)).split(path.sep).join("/");
  const name = byName(look, real);
  if (name !== null && name !== own && isPersons(name)) throw refusal(name, named);
  for (const each of guardedAt(look, real)) if (each.record !== own && isPersons(each.record)) throw refusal(each.record, named);
  const why = refusedToMake(look, real);
  if (why !== null) throw new DoorRefused("operator", `${named} ${why}`, { path: named });
  carryFirst(look, real, named);
}

/** Throw when the agent would take away the entry at `entry`, or put another in its place, asked as `asked`, and it is a cut that the engine keeps a record or a history of, or the folder it is in (cut-kept.mjs). */
export function askForCut(asked, entry) {
  if (!takesKeptCut(entry)) return;
  throw new DoorRefused("operator", `${asked} is a cut that the engine keeps the record of, with what a person locked in it and its history (ADR-0116): it is a person's to take away, not the agent's. The agent edits it, or takes back its own steps, with the cut's tools. Nothing was changed`, { path: asked });
}

/** Take in the older spend the agent's change would touch (older-spend.mjs); refused where it cannot be told. */
function carryFirst(look, real, named, brings = true) {
  try {
    carryTouched(look, real, { brings });
  } catch (error) {
    throw new DoorRefused("operator", `${named} was not changed: ${error.message}`, { path: named });
  }
}

/**
 * Throw when the agent would move or take away the folder at `entry`, asked as
 * `asked`, and a unit is in it: with it goes what was spent on it, and what holds
 * it to a budget may change (ADR-0115). A route of files says when it may.
 */
export function askNoUnit(asked, entry) {
  const here = shared.here.getStore();
  if ((here?.by ?? shared.by) !== "agent" || !here?.look) return;
  const { look } = here;
  if (![...look.levels.values()].some((level) => hasLedger(level) && look.disk.holds(entry, level.real))) return;
  const named = path.relative(look.root, path.resolve(asked)).split(path.sep).join("/");
  throw new DoorRefused("operator", `${named} is a unit, or holds one, with what was spent on it (ADR-0115): no tool of the agent's moves or takes it away. Nothing was written`, { path: named });
}

/** Throw when the agent would have a settings.yaml of any folder of a project say another mode or budget than it does (settings-said.mjs): a level's own are a person's whole: `content`, what it would hold, null for gone, undefined when it is not known. */
export function askForBudget(look, asked, real, content) {
  const parts = path.relative(look.root, real).split(path.sep);
  if (guardedName(path.basename(real)) !== "settings.yaml" || parts.length < 2 || parts[0] === ".." || guardedName(parts[0]) === RENDER_DIR) return;
  const named = path.relative(look.root, path.resolve(asked)).split(path.sep).join("/");
  const why = isNoSettings(real) ? `${named} ${NO_SETTINGS}` : settingsChange(named, settingsNow(real), content === undefined || content === null ? content : textHeld(content),
    // In a folder that is no level it is held as it would be there again: where it says nothing, its project does.
    { above: parts.length > 2 ? [settingsNow(path.join(look.root, parts[0], "settings.yaml"))] : [] });
  if (why !== null) throw new DoorRefused("operator", why, { path: named });
}

/** Throw when the agent would have a person decide less in a film under way (who-decides.mjs, ADR-0136): `change`, the files it writes and what it takes away. */
export function askWhoDecides(look, asked, change) {
  const named = path.relative(look.root, path.resolve(asked)).split(path.sep).join("/");
  const why = whoDecidesChange(look, named, change);
  if (why !== null) throw new DoorRefused("operator", why, { path: named });
}

/** The same of several files that one write puts, or, with `op`, of a folder that is moved with all it holds, once each was asked for: what two of them come to is said by neither. Each `{ file, real, content }`. */
export function askTogether(files, { op } = {}) {
  const here = shared.here.getStore();
  if ((here?.by ?? shared.by) !== "agent" || !here?.look || (files.length < 2 && op === undefined)) return;
  askWhoDecides(here.look, op?.file ?? (files.find(({ real }) => isReadForIt(real)) ?? files[0]).file, op === undefined ? { writes: files.map(({ real, content }) => ({ real, content })) } : { op: { taken: op.taken, put: op.put } });
}

/** What `real` is by its own name in the library: a record, a person's file, or null. */
function byName(look, real) {
  const { disk, root } = look;
  if (!disk.holds(root, real) || disk.key(root) === disk.key(real)) return null;
  const parts = real.split(path.sep).slice(root.split(path.sep).length);
  const record = engineRecordAt(parts, disk.folds);
  if (record) return record;
  const names = parts.map(guardedName);
  const film = look.levels.get(path.join(root, parts[0]))?.kind === "film";
  // Of any folder of a project where a record says so, a unit's or not: one set aside is a unit again when a person brings it back (ADR-0116).
  const persons = personsRecordOn(parts, film);
  if (persons) return persons.record;
  // A level's, or the library's own: also a unit's, whose budget is a person's (ADR-0115).
  const [outer, inner] = CONTAINERS[film ? "film" : "channel"];
  if (names.at(-1) === "settings.yaml" && (parts.length === 2 || (parts[1] === outer && (parts.length === 4 || (parts.length === 6 && parts[3] === inner))))) return "settings";
  if (parts.length === 2 && names[0] === RENDER_DIR && PRICE_FILES.includes(names[1])) return "prices";
  if (isPeoplePlace(parts)) return "people";
  return null;
}

const PIPELINE = "pipeline.yaml";
/** What says what a level is, and which pipeline it runs, by the names from its folder. A channel with a film's manifest would be a film. */
const SAYS_WHAT = {
  film: [FILM_MANIFEST, PIPELINE], scene: [SCENE_MANIFEST, PIPELINE], shot: [SHOT_MANIFEST, PIPELINE],
  channel: [FILM_MANIFEST, PIPELINE], series: [PIPELINE], episode: ["episode.json", "episode.yaml", PIPELINE],
};
/** The same of any level, in folders of its own: what its workspace is, and where a person's threads were kept once. */
const OF_ANY_LEVEL = [[WORKSPACE_DIR, "contract.json"], [WORKSPACE_DIR, "metadata.json"], ["reviews", "threads.jsonl"]];
const manifestsOf = (kind) => [...SAYS_WHAT[kind].map((name) => [name]), ...OF_ANY_LEVEL];

/** What a file is of a level of this kind, by its names from the level's folder: the level's manifest, or null. */
function manifestIn(kind, below) {
  const names = below.map(guardedName);
  if (!manifestsOf(kind).some((parts) => parts.length === names.length && parts.every((part, i) => guardedName(part) === names[i]))) return null;
  return names[0] === FILM_MANIFEST ? "film-manifest" : names[0] === "reviews" ? "review-thread" : "unit-manifest";
}

/** The same by a file's names in the library: of the level its folder is by them. */
function manifestByName(parts, film) {
  const names = parts.map(guardedName);
  const [outer, inner] = CONTAINERS[film ? "film" : "channel"];
  const kinds = film ? ["film", "scene", "shot"] : ["channel", "series", "episode"];
  for (const [i, depth] of [1, 3, 5].entries()) {
    if (parts.length <= depth || (i > 0 && names[1] !== outer) || (i > 1 && names[3] !== inner)) break;
    const record = manifestIn(kinds[i], parts.slice(depth));
    if (record) return record;
  }
  return null;
}

/**
 * What says, of a file at a real place, that it is a level's manifest wherever
 * the level is kept (ADR-0097): in the level's real folder, by its name; or
 * where a link of that name leads. Links are followed in the projects that
 * `files` are in, and in no other, whose disk may not answer; of a level that
 * none of them is in, only a link that the look has listed in its own folder.
 */
async function manifestsKept(look, files) {
  const levels = [...look.levels.values()].filter(({ kind }) => kind in SAYS_WHAT);
  const folders = new Map();
  for (const level of levels) folders.set(look.disk.key(level.real), [...(folders.get(look.disk.key(level.real)) ?? []), level.kind]);
  const holdsAny = ({ real }) => files.some((file) => look.disk.holds(real, file));
  const projectOf = ({ place }) => path.relative(look.root, place).split(path.sep)[0];
  const asked = new Set(levels.filter(holdsAny).map(projectOf));
  const linked = new Map();
  for (const level of levels.filter((one) => asked.has(projectOf(one)))) {
    const { kind, real, disk } = level;
    const holds = holdsAny(level);
    const there = [...(disk.listed.get(real) ?? [])];
    for (const parts of manifestsOf(kind)) {
      const link = there.find(([name, is]) => is === "link" && guardedName(name) === guardedName(parts[0]))?.[0];
      if (!holds && link === undefined) continue;
      const at = path.join(real, link ?? parts[0], ...parts.slice(1));
      const to = await realPathOf(at);
      if (to !== at) linked.set(look.disk.key(to), manifestIn(kind, parts));
    }
  }
  return (place) => {
    const direct = linked.get(look.disk.key(place));
    if (direct) return direct;
    for (const depth of [1, 2]) {
      const names = place.split(path.sep).slice(-depth);
      for (const kind of folders.get(look.disk.key(path.join(place, ...Array(depth).fill("..")))) ?? []) {
        const record = manifestIn(kind, names);
        if (record) return record;
      }
    }
    return null;
  };
}

/**
 * What each of `files` is, whoever asks, by the same names a door goes by
 * (`byName`, `guardedAt`): the engine's record or the person's file it is, by
 * its own name or by a link that leads to it;
 * `film-manifest` for what makes a project a film, `unit-manifest` for what
 * says what a unit is or which pipeline it runs, wherever the unit is kept,
 * `reference-source` for a render that a golden reference of its series names,
 * and `kept-cut` for a cut that the engine keeps a record of (ADR-0116). Null for any other. For
 * what puts in place, or takes away, files that somebody else named: a stage's
 * takes. Nothing is refused here, and nothing written.
 */
export async function heldFiles(root, files) {
  if (files.length === 0) return [];
  const look = await guardedNames(root, null, null, { touches: files });
  const { disk } = look;
  const spelled = (name) => (disk.folds ? guardedName(name) : name);
  const renders = new Map();
  const named = async (series) => {
    if (!renders.has(series)) renders.set(series, await rendersNamedIn(series, disk.folds));
    return renders.get(series);
  };
  const placesOf = async (file) => {
    const asked = path.resolve(file);
    return [...new Set([path.join(await realPathOf(path.dirname(asked)), path.basename(asked)), await realPathOf(asked)])];
  };
  const places = [];
  for (const file of files) places.push(await placesOf(file));
  const manifestAt = await manifestsKept(look, places.flat());
  const held = async (of) => {
    for (const place of of) {
      const record = byName(look, place) ?? guardedAt(look, place)[0]?.record;
      if (record) return record;
      if (takesKeptCut(place)) return "kept-cut";
      const parts = disk.holds(look.root, place) ? place.split(path.sep).slice(look.root.split(path.sep).length) : [];
      // Of any folder of a project, as for the agent's budget (askForBudget): one set aside is a level's again when it is renamed.
      if (parts.length > 1 && guardedName(parts.at(-1)) === "settings.yaml") return "settings";
      const manifest = manifestAt(place) ?? (parts.length > 1 ? manifestByName(parts, look.levels.get(path.join(look.root, parts[0]))?.kind === "film") : null);
      if (manifest) return manifest;
      if (parts.length === 7 && spelled(parts[5]) === "output" && (await named(path.join(look.root, ...parts.slice(0, 3)))).get(spelled(parts[4]))?.includes(spelled(parts[6]))) return "reference-source";
    }
    return null;
  };
  const found = [];
  for (const of of places) found.push(await held(of));
  return found;
}

/**
 * Throw when what is being served may not change the file at `real`: a path
 * no link is on the way of, asked as `asked`. `own`, the record it is that the
 * writer keeps for the engine, at its own name; `quiet`, what it writes sets
 * nothing and nothing is there yet: a settings file made with its unit.
 * `gone`: the entry itself is taken away or replaced, so a link there counts,
 * and whatever is in it, or is reached through it. `only`: it is asked for, and
 * is not written next. `alone`: it takes the place of something, or brings a
 * link. `tells`: it is a file, or a folder, made or written at this place, and
 * nothing else; with `only`, that whoever writes it asks here again. `brings`:
 * whether it may say of older spend, where that is read (older-spend.mjs).
 * `file`: it is a file that is written, and no folder.
 * `content`: what the file will hold, where it is known, null for one that goes.
 */
export function askTheDoors(asked, real, { own, quiet = false, gone = false, only = false, alone = gone, tells = false, brings = !gone, content = gone ? null : undefined, file = false } = {}) {
  const here = shared.here.getStore();
  const by = here?.by ?? shared.by;
  if (!here?.look) {
    // What the engine does for itself has a look: something in it said another asked, and took none.
    if (here?.store) throw outOfStore(path.basename(asked), here.store.own);
    const entry = here?.entry ?? "what asked for it";
    if (by === "agent") {
      throw new DoorRefused("operator", `${path.basename(asked)} was not written: whether the agent may write it was not looked at, which ${entry} does before (atTheDoors). It is a fault of the engine's, to be reported`, { path: path.basename(asked) });
    }
    if (by !== undefined && !shared.said.has(entry)) {
      shared.said.add(entry);
      console.warn(`[doors] ${entry} writes in the library with no look at it first (atTheDoors)`);
    }
    return;
  }
  const { look } = here;
  const { disk } = look;
  refuseWhereGone(look.root, here.folder);
  const named = path.relative(look.root, path.resolve(asked)).split(path.sep).join("/");
  if (here.store) askForStore(look, here.store, asked, real, named);
  const unread = content === null || content === undefined ? null : neverRead(path.relative(look.root, real), Buffer.byteLength(content));
  if (unread !== null) throw new DoorRefused("FORBIDDEN", unread, { path: named });
  // Moved since, by a request beside this one or another process: where paths lead is not what was looked at. Asked again, it is.
  if (by === "agent") refuseWhileUnknown(look);
  if (by === "agent" && !here.oneGo?.begun) {
    if (!isCounted(here.moves)) throw new FilesBusyError(UNCOUNTED);
    if (madeSoFar(look.root).alone !== here.seen || movesOf(look.root) !== here.moves) throw new MovedMeanwhile();
  }
  if (gone && by === "agent" && own !== "cut-record") askForCut(named, real);
  const held = (record) => record !== null && record !== own && !(quiet && record === "settings") && (by === "agent" || !isPersons(record));
  const name = byName(look, real);
  if (held(name)) throw refusal(name, named);
  for (const each of guardedAt(look, real)) if (held(each.record)) throw refusal(each.record, named);
  if (file && by === "agent" && isInCacheWay(look, real)) throw refusal("render-cache", named);
  const made = madeAt(look, real);
  const why = by === "agent" ? whyNotMade(made) : null;
  if (why !== null) throw new DoorRefused("operator", `${named} ${why}`, { path: named });
  const mark = made?.mark;
  const [kept] = mark === undefined ? [] : keptThroughLinks(look, mark);
  if (kept) throw refusal(kept.record, named);
  if (gone) for (const each of look.names.values()) {
    if (each.linked && held(each.record) && each.origin !== null && [each.real, ...each.hops].some((at) => disk.holds(real, at))) throw refusal(each.record, named);
  }
  if (by === "agent") {
    askForBudget(look, asked, real, content);
    // A folder that is made says nothing: what goes in it is asked for by itself.
    if (gone) askWhoDecides(look, asked, { op: { taken: real, put: null } });
    if (content === null ? !gone : content !== undefined || file || isReadForIt(real)) askWhoDecides(look, asked, { writes: [{ real, content }] });
    carryFirst(look, real, named, brings);
    // Judging takes a while, and another process waits for nothing here: what it moved meanwhile, or wrote of who decides, was not judged by.
    if (!here.oneGo?.begun && movesOf(look.root) !== here.moves) throw new MovedMeanwhile();
  }
  here.first = !here.oneGo?.begun;
  if (here.oneGo && !only) here.oneGo.begun = true;
  // It is made at once, next: whoever was judged before it is told, and what this request makes after it is not stopped by it.
  if (!(only && tells)) madeAtOnce(look.root, { alone, places: tells ? [quiet ? { quiet: real } : real] : null });
  const [was, now] = [here.seen, madeSoFar(look.root).alone];
  // So is what it is part of, which had seen as much.
  for (let each = here; each !== undefined; each = each.outer) if (each.seen === was) each.seen = now;
}

/** Move, take away or link what was asked for (`gone`), at `file`, by `work`, at once: the library's other processes are told (move-at-once.mjs), and what this request does after it is not stopped by it. With no look taken it throws, and nothing is done. `judged`: only while nothing else was told of since it was judged, else it is asked again (MovedMeanwhile). */
export function movedHere(file, work, { judged = false } = {}) {
  const here = shared.here.getStore();
  // Nothing says which library it is in: refused there.
  if (!here?.look) return movingIn(file, work, undefined);
  const was = here.moves;
  const isJudged = judged && here.first && (here.by ?? shared.by) === "agent";
  const done = movedAt(here.look.root, was, work, (now) => {
    for (let each = here; each !== undefined; each = each.outer) if (each.moves === was) each.moves = now;
  }, { judged: isJudged });
  if (done !== OVERTAKEN) return done;
  // Nothing is written yet: it is looked at again, as where it was asked.
  if (here.oneGo) here.oneGo.begun = false;
  throw new MovedMeanwhile();
}

/** Whether what is written at `real` may change who decides in the library that was looked at: it is then told of as a move is, for what was judged before it. */
export function mayDecideHere(real) {
  const look = shared.here.getStore()?.look;
  return Boolean(look) && mayDecide(look, real);
}

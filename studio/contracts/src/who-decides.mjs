// ---------------------------------------------------------------------------
// Who may change who decides (ADR-0136), asked wherever a file is written
// ---------------------------------------------------------------------------
// How much a person decides is what the `pipeline.yaml` files of a film, or of a
// channel, declare, what the manifests of its `pipelines/` folders say, and, of an
// episode's layout sheet, the `sheet.approval` of a channel's and a series'
// settings.yaml (ADR-0140). A person changes it at any time; the agent, where nothing
// is under way, or where a person is asked as much as before.
//
// Which of the two it is turns on resolving pipelines, which contracts does not:
// the judge is @studio/runtime's (pipeline/who-decides.ts), and says itself here
// where it is loaded. Who writes for the agent asks here: the doors, the history
// function, and the gateway's file routes (operator-files.ts).
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import * as path from "node:path";
import { declaresNothing, readsSettings, settingsNow, textHeld } from "./budget-said.mjs";
import { guardedName } from "./engine-records.mjs";
import { mostOf } from "./held-files.mjs";
import { CONTAINERS, FILM_MANIFEST, SCENE_MANIFEST, SHOT_MANIFEST } from "./layout.mjs";
import { settingsChange } from "./settings-said.mjs";
import { sheetApprovalOfFiles } from "./sheet-reviews.mjs";

const DECLARES = "pipeline.yaml";
const MANIFESTS = "pipelines";
const SETTINGS = "settings.yaml";

/** One for the process, however many copies of this module are loaded in it. */
const shared = (globalThis[Symbol.for("@studio/contracts/who-decides")] ??= { judge: undefined });

/** Say the judge that the process has. With none said, no file that says who decides is the agent's to change in a library that has a film or an episode. */
export const decidesBy = (judge) => void (shared.judge = judge);

/** Whether a file so named is one whose text says who decides, by its own names: a level's declaration or settings, or what is in a folder of manifests; or goes through such a file's name, and would make a folder where it is read. */
export const saysWhoDecides = (file) => {
  const names = file.split(path.sep).map(guardedName);
  return names.includes(DECLARES) || names.includes(MANIFESTS) || names.includes(SETTINGS);
};

/**
 * Whether what is put at a place so named is to be known before it is: of those
 * only a YAML file is read. One that goes through such a file's name counts
 * too, a folder as well: it would stand where the file is read.
 */
export const isReadForIt = (file) => {
  const names = file.split(path.sep);
  return names.some((name, i) => /\.ya?ml$/i.test(guardedName(name)) && saysWhoDecides(names.slice(0, i + 1).join(path.sep)));
};

/** What a file is read as, of what says who decides: a level's settings, or, by its name or in a folder of manifests whatever its name, a pipeline's; null for no such. */
const readAs = (file) => {
  if (!isReadForIt(file)) return null;
  const names = file.split(path.sep).map(guardedName);
  return names.at(-1) === SETTINGS && !names.includes(MANIFESTS) ? "settings" : "pipeline";
};
/**
 * Why a text of `bytes` bytes is not put at `file`, a path of the library,
 * whoever asks: it would be a pipeline's file, or a level's settings, longer
 * than the engine reads one, and what it says of who decides would not be known.
 * Null for any other.
 */
export function neverRead(file, bytes) {
  const kind = readAs(file);
  if (kind === null) return null;
  const [what, says] = kind === "settings" ? ["settings", "says"] : ["a pipeline", "asks"];
  return bytes > mostOf(kind) ? `${file.split(path.sep).join("/")} would be ${what} the engine cannot read, and what it ${says} would not be known: it would be ${bytes} bytes, over the ${mostOf(kind)} that one is read to. Nothing was changed` : null;
}

/** The same of what is at `from`, a file or a folder with all it holds, that would be at `to`: of what is read so only there, and was not at `was`. */
export function neverReadMoved(from, was, to) {
  const stat = lstatSync(from, { throwIfNoEntry: false });
  if (stat?.isFile()) return readAs(was) === readAs(to) ? null : neverRead(to, stat.size);
  if (!stat?.isDirectory()) return null;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const { name } = entry;
    // Of the files, those alone that would be read there are looked at.
    if (!entry.isDirectory() && !isReadForIt(path.join(to, name))) continue;
    const why = neverReadMoved(path.join(from, name), path.join(was, name), path.join(to, name));
    if (why !== null) return why;
  }
  return null;
}

/** Whether what a file written at `real` would hold is to be known: by its name, or as a link has it read as a level's settings. */
export const isReadAt = (look, real) => isReadForIt(real) || isLinkedSettings(look, real) || asideSettings(look).some(({ way }) => look.disk.key(way.real) === look.disk.key(real));

/** The levels that others are in. */
const HOLDS_LEVELS = new Set(["library", "channel", "series", "film", "scene"]);
const throughLinks = new WeakMap();
/**
 * Whether a file of any name may be one that says who decides: a level of the
 * library, or the library, has its declaration or its manifests through a link,
 * or one set aside has these or its settings, or a level's settings are read by no
 * plain way. The first is told of what the look itself listed, so it holds as long
 * as the look does, and is told once of it. The others are of what no look holds: a
 * look is used again whatever is changed there, so they are asked of the disk each time.
 */
const anyKeptThroughLink = (look) => {
  if (!throughLinks.has(look)) throughLinks.set(look, isAnyLinked(look));
  return throughLinks.get(look) || goesRoundabout(look) || isAsideLinked(look);
};
const isAnyLinked = (look) => [{ real: look.root, disk: look.disk }, ...look.levels.values()].some(({ real, disk }) =>
  [...(disk?.listed?.get(real) ?? [])].some(([name, is]) => is === "link" && [DECLARES, MANIFESTS].includes(guardedName(name))));

/** What is in a folder, by kind; nothing where it cannot be listed: what is there is then not read either. */
const listed = (folder) => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};
/**
 * Whether a level's settings are read through a link whose way is no plain one: it
 * comes back from what it goes through, or asks for a folder. What is on that
 * way then counts too, a file as well, and the looks at the library do not say it.
 */
const goesRoundabout = (look) => [...look.names.values()].some(({ record, linked, hops }) => record === "settings" && linked && (hops ?? []).some((hop) => {
  try {
    const names = readlinkSync(hop).split(path.sep === "\\" ? /[\\/]/ : "/");
    while (names[0] === ".." || names[0] === ".") names.shift();
    return names.length > 1 && (names.at(-1) === "" || names.includes("..") || names.includes("."));
  } catch {
    return true;
  }
}));
const CONTAINER_NAMES = [...new Set(Object.values(CONTAINERS).flat())];
/**
 * Whether what is set aside where levels are (a name that begins with `_` or a
 * dot), which is no level of a look at the library and is judged as the unit it
 * was, has through a link what says who decides; what is under it is looked at too.
 */
const isAsideLinked = (look) => !asideLinks(look).next().done;
/** Those links: each one's folder, and its name there. */
function* asideLinks(look) {
  const aside = (folder) => listed(folder).filter((entry) => /^[._]/.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())).map((entry) => path.join(folder, entry.name));
  // By its name, whatever else is beside it: a disk that folds case finds it by any spelling.
  const inLevel = (folder) => CONTAINER_NAMES.map((name) => path.join(folder, name));
  const linksIn = function* (folder) {
    for (const entry of listed(folder)) if (entry.isSymbolicLink() && [DECLARES, MANIFESTS, SETTINGS].includes(guardedName(entry.name))) yield { folder, name: entry.name };
    for (const container of inLevel(folder)) for (const entry of listed(container)) if (!entry.isFile()) yield* linksIn(path.join(container, entry.name));
  };
  for (const { kind, real } of look.levels.values()) {
    if (HOLDS_LEVELS.has(kind)) for (const container of kind === "library" ? [real] : inLevel(real)) for (const folder of aside(container)) yield* linksIn(folder);
  }
}

const MOST_LINKS = 40;
/** Where a path leads, and the links it goes by, each with no link on its own way; also to where nothing is. */
function wayOf(file) {
  const hops = [];
  let at = path.parse(file).root;
  const left = file.slice(at.length).split(path.sep).filter(Boolean);
  while (left.length > 0) {
    const name = left.shift();
    if (name === ".") continue;
    if (name === "..") {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, name);
    let to;
    try {
      to = lstatSync(next).isSymbolicLink() ? readlinkSync(next) : null;
    } catch {
      to = null;
    }
    if (to === null || hops.length === MOST_LINKS) {
      at = next;
      continue;
    }
    hops.push(next);
    if (path.isAbsolute(to)) at = path.parse(to).root;
    left.unshift(...(path.isAbsolute(to) ? to.slice(at.length) : to).split(path.sep === "\\" ? /[\\/]/ : "/").filter(Boolean));
  }
  return { real: at, hops };
}
/** The settings of what is set aside that are read through a link, and where each leads. */
const asideSettings = (look) => [...asideLinks(look)].filter(({ name }) => guardedName(name) === SETTINGS).map(({ folder, name }) => ({ folder, way: wayOf(path.join(folder, name)) }));

/**
 * Why the agent may not make a change, for what is set aside with settings read
 * through a link: a person who brings it back has it held by what the file says
 * then, so it says of the mode and the budget what it did; and it is kept where
 * that is seen. Null when it may.
 */
function asideChange(look, named, { writes, op }) {
  const { disk } = look;
  const is = (a, b) => disk.key(a) === disk.key(b);
  for (const { folder, way: { real, hops } } of asideSettings(look)) {
    const where = path.relative(look.root, folder).split(path.sep).join("/");
    const change = (now) => {
      const own = [path.join(look.root, path.relative(look.root, folder).split(path.sep)[0], SETTINGS)];
      // One longer than is read would say nothing that can be told.
      const said = typeof now === "string" && Buffer.byteLength(now) > mostOf("settings") ? ": unreadable: [" : now;
      const why = settingsChange(named, settingsNow(real), said, { above: own.map(settingsNow) });
      return why === null ? null : `${why}. The settings of ${where}, set aside, are read from there (ADR-0140)`;
    };
    for (const one of writes) {
      const why = is(one.real, real) ? change(one.content === null || one.content === undefined ? one.content : textHeld(one.content)) : null;
      if (why !== null) return why;
    }
    if (op === undefined) continue;
    const { taken, put } = op;
    if (disk.holds(taken, folder)) {
      // It goes with it. Renamed in its place, it is looked at as before, and its link leads where it did.
      const stays = put !== null && is(path.dirname(put), path.dirname(taken)) && !disk.holds(taken, real) && !CONTAINER_NAMES.includes(guardedName(path.basename(taken)))
        && (!is(taken, folder) || /^[._]/.test(path.basename(put)));
      if (put === null || stays) continue;
      return `${named} holds ${where}, set aside with settings that are read through a link (ADR-0140): a person moves it. Nothing was changed`;
    }
    const why = [real, ...hops].some((at) => disk.holds(taken, at)) ? change(null)
      : put !== null && disk.holds(put, real) ? change(settingsNow(path.join(taken, path.relative(put, real)))) : null;
    if (why !== null) return why;
  }
  return null;
}
/** Whether a level's settings are read at `place`, or in it, through a link: those are known one by one. */
const isLinkedSettings = (look, place) => [...look.names.values()].some(({ record, linked, real, hops }) =>
  record === "settings" && linked && [real, ...(hops ?? [])].some((at) => look.disk.holds(place, at)));

/** Whether a folder or a link is at `entry`, with what a unit reads, or a unit, it may hold or lead to. */
const mayHoldMore = (entry) => {
  try {
    return !lstatSync(entry).isFile();
  } catch {
    // Nothing that can be asked about is there: nothing is taken.
    return false;
  }
};

const RECORDS = new Set(["episode.yaml", "episode.json", FILM_MANIFEST, SCENE_MANIFEST, SHOT_MANIFEST]);
/** Whether a file so named says of the folder it is in that it is a unit. */
export const isUnitRecord = (file) => RECORDS.has(guardedName(path.basename(file)));

/** What runs a pipeline: a film's levels, and an episode. */
const UNITS = new Set(["film", "scene", "shot", "episode"]);

/** Whether a file written at `real` may change who decides, in the library as `look` has it: by its name, or as a link has it read. */
export const mayDecide = (look, real) => saysWhoDecides(path.relative(look.root, real)) || isLinkedSettings(look, real) || anyKeptThroughLink(look);

/** What the text of a settings.yaml (null: there is none) says of who reviews a layout sheet, as one value; undefined where nothing here reads it. */
const sheetSaid = (text) => {
  if (text === null || declaresNothing(text)) return "nothing";
  const parse = readsSettings();
  if (!parse) return undefined;
  const { approval, from, why } = sheetApprovalOfFiles([0], parse, () => text);
  return from === null ? "nothing" : `${approval} ${why}`;
};
/** Whether a file written is a settings.yaml that says of it what the one there does: the rest of it decides nothing. */
const saysAsBefore = (look, { real, content }) => {
  const names = path.relative(look.root, real).split(path.sep).map(guardedName);
  const isSettings = names.at(-1) === SETTINGS ? !saysWhoDecides(names.slice(0, -1).join(path.sep)) : !saysWhoDecides(names.join(path.sep));
  if (content === undefined || !isSettings) return false;
  const would = sheetSaid(content === null ? null : textHeld(content));
  return would !== undefined && would === sheetSaid(settingsNow(real));
};

/**
 * Why the agent may not make a change, asked as `named`: it would have a person
 * asked less on work under way, or it cannot be shown not to; or it moves or
 * takes away a unit under way that asks a person (ADR-0141). Null when it may.
 * `writes`: the files it writes, each at its real place with what it would hold
 * (null for gone, undefined for not known); `op`: the entry it takes away, or
 * moves to `put`, their folders' links followed.
 */
export function whoDecidesChange(look, named, { writes = [], op }) {
  const touches = (file) => saysWhoDecides(path.relative(look.root, file)) || isLinkedSettings(look, file);
  const asked = writes.some((one) => touches(one.real) && !saysAsBefore(look, one)) || (op !== undefined && (touches(op.taken) || (op.put !== null && touches(op.put)) || isUnitRecord(op.taken) || mayHoldMore(op.taken)))
    || (writes.length > 0 || op !== undefined) && anyKeptThroughLink(look);
  if (!asked) return null;
  const aside = asideChange(look, named, { writes, op });
  if (aside !== null) return aside;
  const ask = "To ask a person less on work already under way is a person's to choose, in the studio: propose it, and they make the change. Nothing was changed";
  if (!shared.judge && ![...look.levels.values()].some(({ kind }) => UNITS.has(kind))) return null;
  if (!shared.judge) return `${named} was not changed: whether it has a person asked less could not be told, as the engine was given nothing here to tell it by (a fault of the engine's, to be reported). ${ask}`;
  const less = shared.judge(look.root, (file) => look.disk.key(file), {
    writes: writes.map(({ real, content }) => ({ real, content: content === null || content === undefined ? content : textHeld(content) })), op,
  });
  if (less === null) return null;
  const { unit, why, aside: kept, held } = less;
  if (held) {
    const [what, done] = [held.record ? "is the record of" : "holds", op.put === null ? "deleted" : "moved"];
    const begun = held.unread ? "whose journal cannot be read, so that work counts as under way there, and a person is asked" : "where work is under way and a person is asked";
    return `${named} was not ${done}: it ${what} ${unit}, ${begun} (ADR-0141). A person does this, with the operator's key. Nothing was changed`;
  }
  const where = !kept ? `${unit}, where work is under way` : kept.unread
    ? `${unit}, the name that ${kept.unit}, set aside, may have had, since its journal cannot be read; and as far as can be told that is where work is under way`
    : `${unit}, the name that ${kept.unit}, set aside, had, where work is under way`;
  return `${named} would change who decides in ${where}: ${why} (ADR-0136). ${ask}`;
}

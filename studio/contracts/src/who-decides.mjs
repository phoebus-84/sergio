// ---------------------------------------------------------------------------
// Who may change who decides in a film (ADR-0136), asked wherever a file is written
// ---------------------------------------------------------------------------
// How much a person decides is what the `pipeline.yaml` files of a film declare
// and what the manifests of its `pipelines/` folders say. A person changes it at
// any time; the agent, where nothing is under way, or where a person is asked as
// much as before.
//
// Which of the two it is turns on resolving pipelines, which contracts does not:
// the judge is @studio/runtime's (pipeline/who-decides.ts), and says itself here
// where it is loaded. Who writes for the agent asks here: the doors, the history
// function, and the gateway's file routes (operator-files.ts).
// ---------------------------------------------------------------------------

import { lstatSync } from "node:fs";
import * as path from "node:path";
import { textHeld } from "./budget-said.mjs";
import { guardedName } from "./engine-records.mjs";

const DECLARES = "pipeline.yaml";
const MANIFESTS = "pipelines";

/** One for the process, however many copies of this module are loaded in it. */
const shared = (globalThis[Symbol.for("@studio/contracts/who-decides")] ??= { judge: undefined });

/** Say the judge that the process has. With none said, no file that says who decides is the agent's to change in a library that has a film. */
export const decidesBy = (judge) => void (shared.judge = judge);

/** Whether a file so named is one whose text says who decides, by its own names: a level's declaration, or what is in a folder of manifests; or goes through a declaration's name, and would make a folder where it is read. */
export const saysWhoDecides = (file) => {
  const names = file.split(path.sep).map(guardedName);
  return names.includes(DECLARES) || names.includes(MANIFESTS);
};

/** Whether what a file so named would hold is to be known before it is written there: only a YAML file of those is read. */
export const isReadForIt = (file) => /\.ya?ml$/i.test(guardedName(path.basename(file))) && saysWhoDecides(file);

const throughLinks = new WeakMap();
/** Whether a level of the library, or the library, has its declaration or its manifests through a link: a file of any name may then be one. Told once of a look. */
const anyKeptThroughLink = (look) => {
  if (!throughLinks.has(look)) throughLinks.set(look, isAnyLinked(look));
  return throughLinks.get(look);
};
const isAnyLinked = (look) => [{ real: look.root, disk: look.disk }, ...look.levels.values()].some(({ real, disk }) =>
  [...(disk?.listed?.get(real) ?? [])].some(([name, is]) => is === "link" && [DECLARES, MANIFESTS].includes(guardedName(name))));

/** Whether a folder or a link is at `entry`, with what of a film it may hold or lead to. */
const mayHoldMore = (entry) => {
  try {
    return !lstatSync(entry).isFile();
  } catch {
    // Nothing that can be asked about is there: nothing is taken.
    return false;
  }
};

const FILMS = new Set(["film", "scene", "shot"]);
/** Whether a place is in no film for sure: in a channel. One set aside, or not there yet, may be a film's. */
const isInChannel = (look, place) => look.levels.get(path.join(look.root, path.relative(look.root, place).split(path.sep)[0]))?.kind === "channel";
/** Whether a folder or a link that goes from `taken` to `put` may change what a film's unit reads: it is of a film, or a film or one of its units is kept in it. */
const movesOfFilm = (look, { taken, put }) => mayHoldMore(taken) && (!isInChannel(look, taken) || (put !== null && !isInChannel(look, put))
  || [...look.levels.values()].some(({ kind, real }) => FILMS.has(kind) && look.disk.holds(taken, real)));

/**
 * Why the agent may not make a change, asked as `named`: it would have a person
 * asked less on work under way, or it cannot be shown not to. Null when it may.
 * `writes`: the files it writes, each at its real place with what it would hold
 * (null for gone, undefined for not known); `op`: the entry it takes away, or
 * moves to `put`, their folders' links followed.
 */
export function whoDecidesChange(look, named, { writes = [], op }) {
  const touches = (file) => saysWhoDecides(path.relative(look.root, file));
  const asked = writes.some(({ real }) => touches(real)) || (op !== undefined && (touches(op.taken) || (op.put !== null && touches(op.put)) || movesOfFilm(look, op)))
    || (writes.length > 0 || op !== undefined) && anyKeptThroughLink(look);
  if (!asked) return null;
  const ask = "To ask a person less on work already under way is a person's to choose, in the studio's Who decides: propose it, and they make the change. Nothing was changed";
  if (!shared.judge && ![...look.levels.values()].some(({ kind }) => kind === "film")) return null;
  if (!shared.judge) return `${named} was not changed: whether it has a person asked less could not be told, as the engine was given nothing here to tell it by (a fault of the engine's, to be reported). ${ask}`;
  const less = shared.judge(look.root, (file) => look.disk.key(file), {
    writes: writes.map(({ real, content }) => ({ real, content: content === null || content === undefined ? content : textHeld(content) })), op,
  });
  return less === null ? null : `${named} would change who decides in ${less.unit}, where work is under way: ${less.why} (ADR-0136). ${ask}`;
}

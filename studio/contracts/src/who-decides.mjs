// ---------------------------------------------------------------------------
// Who may change who decides (ADR-0136), asked wherever a file is written
// ---------------------------------------------------------------------------
// How much a person decides is what the `pipeline.yaml` files of a film, or of a
// channel, declare and what the manifests of its `pipelines/` folders say. A person changes it at
// any time; the agent, where nothing is under way, or where a person is asked as
// much as before.
//
// Which of the two it is turns on resolving pipelines, which contracts does not:
// the judge is @studio/runtime's (pipeline/who-decides.ts), and says itself here
// where it is loaded. Who writes for the agent asks here: the doors, the history
// function, and the gateway's file routes (operator-files.ts).
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { textHeld } from "./budget-said.mjs";
import { guardedName } from "./engine-records.mjs";
import { mostOf } from "./held-files.mjs";

const DECLARES = "pipeline.yaml";
const MANIFESTS = "pipelines";

/** One for the process, however many copies of this module are loaded in it. */
const shared = (globalThis[Symbol.for("@studio/contracts/who-decides")] ??= { judge: undefined });

/** Say the judge that the process has. With none said, no file that says who decides is the agent's to change in a library that has a film or an episode. */
export const decidesBy = (judge) => void (shared.judge = judge);

/** Whether a file so named is one whose text says who decides, by its own names: a level's declaration, or what is in a folder of manifests; or goes through a declaration's name, and would make a folder where it is read. */
export const saysWhoDecides = (file) => {
  const names = file.split(path.sep).map(guardedName);
  return names.includes(DECLARES) || names.includes(MANIFESTS);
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

/**
 * Why a text of `bytes` bytes is not put at `file`, a path of the library,
 * whoever asks: it would be a pipeline's file longer than the engine reads
 * one, and what it asks would not be known. Null for any other.
 */
export const neverRead = (file, bytes) => (isReadForIt(file) && bytes > mostOf("pipeline")
  ? `${file.split(path.sep).join("/")} would be a pipeline the engine cannot read, and what it asks would not be known: it would be ${bytes} bytes, over the ${mostOf("pipeline")} that one is read to. Nothing was changed` : null);

/** The same of what is at `from`, a file or a folder with all it holds, that would be at `to`: of what is a pipeline's only there, and was not at `was`. */
export function neverReadMoved(from, was, to) {
  const stat = lstatSync(from, { throwIfNoEntry: false });
  if (stat?.isFile()) return isReadForIt(was) ? null : neverRead(to, stat.size);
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

const throughLinks = new WeakMap();
/** Whether a level of the library, or the library, has its declaration or its manifests through a link: a file of any name may then be one. Told once of a look. */
const anyKeptThroughLink = (look) => {
  if (!throughLinks.has(look)) throughLinks.set(look, isAnyLinked(look));
  return throughLinks.get(look);
};
const isAnyLinked = (look) => [{ real: look.root, disk: look.disk }, ...look.levels.values()].some(({ real, disk }) =>
  [...(disk?.listed?.get(real) ?? [])].some(([name, is]) => is === "link" && [DECLARES, MANIFESTS].includes(guardedName(name))));

/** Whether a folder or a link is at `entry`, with what a unit reads, or a unit, it may hold or lead to. */
const mayHoldMore = (entry) => {
  try {
    return !lstatSync(entry).isFile();
  } catch {
    // Nothing that can be asked about is there: nothing is taken.
    return false;
  }
};

/** What runs a pipeline: a film's levels, and an episode. */
const UNITS = new Set(["film", "scene", "shot", "episode"]);

/** Whether a file written at `real` may change who decides, in the library as `look` has it: by its name, or as a link has it read. */
export const mayDecide = (look, real) => saysWhoDecides(path.relative(look.root, real)) || anyKeptThroughLink(look);

/**
 * Why the agent may not make a change, asked as `named`: it would have a person
 * asked less on work under way, or it cannot be shown not to. Null when it may.
 * `writes`: the files it writes, each at its real place with what it would hold
 * (null for gone, undefined for not known); `op`: the entry it takes away, or
 * moves to `put`, their folders' links followed.
 */
export function whoDecidesChange(look, named, { writes = [], op }) {
  const touches = (file) => saysWhoDecides(path.relative(look.root, file));
  const asked = writes.some(({ real }) => touches(real)) || (op !== undefined && (touches(op.taken) || (op.put !== null && touches(op.put)) || mayHoldMore(op.taken)))
    || (writes.length > 0 || op !== undefined) && anyKeptThroughLink(look);
  if (!asked) return null;
  const ask = "To ask a person less on work already under way is a person's to choose, in the studio: propose it, and they make the change. Nothing was changed";
  if (!shared.judge && ![...look.levels.values()].some(({ kind }) => UNITS.has(kind))) return null;
  if (!shared.judge) return `${named} was not changed: whether it has a person asked less could not be told, as the engine was given nothing here to tell it by (a fault of the engine's, to be reported). ${ask}`;
  const less = shared.judge(look.root, (file) => look.disk.key(file), {
    writes: writes.map(({ real, content }) => ({ real, content: content === null || content === undefined ? content : textHeld(content) })), op,
  });
  return less === null ? null : `${named} would change who decides in ${less.unit}, where work is under way: ${less.why} (ADR-0136). ${ask}`;
}

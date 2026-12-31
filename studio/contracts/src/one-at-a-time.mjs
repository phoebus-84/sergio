// ---------------------------------------------------------------------------
// Changes of one library, judged as if one were made after the other
// ---------------------------------------------------------------------------
// A change of a file is judged by the whole library as it is (guarded-names.mjs),
// and is made a moment after. Two changes of different files have no lock in
// common (file-locks.mjs), and yet one may be what makes the other refused: a
// link moved to where a unit is read, and a file written where it leads.
//
// So what is judged stands only while nothing it was judged by has changed. A
// move or a delete, which changes what paths lead to, is made alone; the
// writes of files go side by side, since none changes what another is judged
// by, but those of the files that say who decides (`madeDeciding`). Each says it was made; and one that was judged before another that counts
// for it was made is judged again, at its place in the line, before it is made.
//
// It is taken last, after the locks of the files, and held for as little as the
// change takes: a name given to what was made ready before it. Nothing is
// waited for inside but the disk, and never another turn of the same library:
// one asked inside a turn would wait for the one it is in, so it is a fault,
// and thrown as one. It is waited for `mostMs` at most: a change on a disk that does not
// answer keeps its turn, and what comes after is told to ask again (`TurnBusy`),
// never left waiting. It is of this process: what another process changes, or a
// hand, is seen by the look, not waited for.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import { FilesBusyError } from "./file-locks.mjs";

/** How long a turn is waited for. A test gives its own. */
export const waits = { mostMs: 10_000 };

/** A turn did not come: another change of the library is not done. */
export class TurnBusy extends FilesBusyError {
  constructor() {
    super("Another change of the library, made in its turn, is not done: nothing was changed, try again");
    this.name = "TurnBusy";
    this.why = this.message;
  }
}

/** One for the process, however many copies of this module are loaded in it. */
const { libraries, inside } = (globalThis[Symbol.for("@studio/contracts/one-at-a-time")] ??= { libraries: new Map(), inside: new AsyncLocalStorage() });

/** What was changed in the library at `root` until now, for a judgement to say what it was made by. */
export function madeSoFar(root) {
  const { alone, beside, deciding } = libraries.get(root) ?? { alone: 0, beside: 0, deciding: 0 };
  return { alone, beside, deciding };
}

/**
 * Say that a file that says who decides was written in the library at `root`
 * (who-decides.mjs), in the same go as it was: another such change, judged
 * before, is judged again. Two of them may ask as much each, and not together.
 */
export function madeDeciding(root) {
  of(root).deciding += 1;
}

/** How many of the last writes are told by their places: more than are made while a large library is looked at. */
const MOST_TOLD = 50_000;

/** The places of the files and folders written in the library since `beside` of its writes were; null when they are not all told. */
export function madeSince(root, beside) {
  const library = of(root);
  const n = library.beside - beside;
  const places = n > library.made.length ? [null] : library.made.slice(library.made.length - n).flat();
  return places.includes(null) ? null : places;
}

/** `places`, or null when they are not told. */
function isWritten(library, places) {
  library.beside += 1;
  library.made.push(places);
  if (library.made.length > MOST_TOLD) library.made.splice(0, MOST_TOLD / 2);
}

/** Say that a change of the library at `root` is made at once, by what does not make it here; `alone`, one that moves or takes something away; `places`, where it writes, when that is all it does. */
export function madeAtOnce(root, { alone = false, places = null } = {}) {
  if (alone) of(root).alone += 1;
  else isWritten(of(root), places);
}

function of(root) {
  if (!libraries.has(root)) libraries.set(root, { alone: 0, beside: 0, deciding: 0, made: [], at: 0, line: [] });
  return libraries.get(root);
}

/** Let in whoever is first in the line, and with one that is not `alone` those next to it that are not. */
function letIn(library) {
  while (library.line.length > 0) {
    const [{ alone, enter }] = library.line;
    if (alone ? library.at !== 0 : library.at < 0) return;
    library.line.shift();
    library.at = alone ? -1 : library.at + 1;
    enter();
  }
}

/**
 * Make a change of the library at `root` (its real path): `work`, which does it
 * and may judge it first. `alone`: nothing else is made meanwhile. Throws
 * TurnBusy, with nothing done, when the turn does not come in time. `work`
 * answers false when it made nothing. `places`, the files and folders a write
 * is of (`madeSince`); null when what they say is what others are judged by.
 */
export async function madeInTurn(root, { alone = false, places = null }, work) {
  if (inside.getStore()?.has(root)) throw new Error("a change of the library was asked inside the turn of another: it would wait for itself. It is a fault of the engine's, to be reported");
  const library = of(root);
  await new Promise((enter, giveUp) => {
    const one = { alone, enter: () => (clearTimeout(clock), enter()) };
    const clock = setTimeout(() => {
      library.line.splice(library.line.indexOf(one), 1);
      // Those behind it may go beside what is being made now.
      letIn(library);
      giveUp(new TurnBusy());
    }, waits.mostMs);
    library.line.push(one);
    letIn(library);
  });
  // One that fails may have made some of it.
  let made = true;
  try {
    const done = await inside.run(new Set([...(inside.getStore() ?? []), root]), work);
    made = done !== false;
    return done;
  } finally {
    if (made && alone) library.alone += 1;
    else if (made) isWritten(library, places);
    library.at -= alone ? -1 : 1;
    letIn(library);
  }
}

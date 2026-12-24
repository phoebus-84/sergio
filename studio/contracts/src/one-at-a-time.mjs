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
// by. Each says it was made; and one that was judged before another that counts
// for it was made is judged again, at its place in the line, before it is made.
//
// It is taken last, after the locks of the files, and nothing is waited for
// inside but the disk. It is of this process: what another process changes, or
// a hand, is seen by the look, not waited for.
// ---------------------------------------------------------------------------

/** One for the process, however many copies of this module are loaded in it. */
const libraries = (globalThis[Symbol.for("@studio/contracts/one-at-a-time")] ??= new Map());

/** What was changed in the library at `root` until now, for a judgement to say what it was made by. */
export function madeSoFar(root) {
  const { alone, beside } = libraries.get(root) ?? { alone: 0, beside: 0 };
  return { alone, beside };
}

/** Say that a change of the library at `root` is made at once, by what does not make it here; `alone`, one that moves or takes something away. */
export function madeAtOnce(root, { alone = false } = {}) {
  of(root)[alone ? "alone" : "beside"] += 1;
}

function of(root) {
  if (!libraries.has(root)) libraries.set(root, { alone: 0, beside: 0, at: 0, line: [] });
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
 * and may judge it first. `alone`: nothing else is made meanwhile.
 */
export async function madeInTurn(root, { alone = false }, work) {
  const library = of(root);
  await new Promise((enter) => {
    library.line.push({ alone, enter });
    letIn(library);
  });
  try {
    return await work();
  } finally {
    library[alone ? "alone" : "beside"] += 1;
    library.at -= alone ? -1 : 1;
    letIn(library);
  }
}

// For the tests of what goes on beside another process of the engine that moves
// things in the library: it is told of as that process tells of it, while the
// library is looked at, once at each thing the look asks, `left` times. No clock
// is counted on.

import { appendFileSync, mkdirSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { askedThrough, atTheDoors, looks } from "../../src/doors.mjs";
import { answering } from "../../src/look-thread.mjs";
import { threads } from "../../src/look-threads.mjs";

/** Whose moves are told of now: the threads are kept from one library to the next. */
let now = null;

/**
 * Have the looks of this process answered here, beside moves of the library
 * `root()`, told of only `when()`; `end` puts back what was. Where `when()`
 * answers a promise, nothing is told of, and the question has its answer once
 * that is settled: who asked it stays where it is until then.
 */
export function movesBeside(root) {
  const was = threads.begin;
  const moves = { left: 0, when: () => true, root, end: () => { threads.begin = was; now = null; } };
  now = moves;
  threads.begin = () => {
    const answer = answering();
    let calls = 1;
    return {
      ask: (question, done) => {
        calls += 1;
        const when = now?.left > 0 && now.when();
        if (when instanceof Promise) return void when.finally(() => done(null, answer(question))).catch(() => undefined);
        if (when) {
          now.left -= 1;
          mkdirSync(join(now.root(), ".locks"), { recursive: true });
          appendFileSync(join(now.root(), ".locks/moves"), ".");
        }
        setImmediate(() => done(null, answer(question)));
      },
      beats: () => (calls += 1), leave: () => undefined, end: () => undefined,
    };
  };
  return moves;
}

/** Every file, folder and link below `root`, but the engine's own locks and cache: with what a file says. */
function allOf(root, dir = root, all = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, entry.name);
    if ([".locks", ".cache"].includes(entry.name)) continue;
    all.set(relative(root, at), entry.isDirectory() ? "a folder" : entry.isSymbolicLink() ? readlinkSync(at) : readFileSync(at, "latin1"));
    if (entry.isDirectory()) allOf(root, at, all);
  }
  return all;
}

/**
 * Let the agent have `run(root)` done in the library `make()` while the moves
 * beside it never end, then once they have. Answers how it was refused
 * (`code`), what of the library it left otherwise than it was, folders too
 * (`left`), and what came of asking again: null, or its error (`again`).
 */
export async function refusedBeside({ make, run }) {
  const root = await make();
  const moves = movesBeside(() => root);
  const most = looks.most;
  const asked = () => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => run(root))).then(() => null, (error) => error);
  try {
    const before = allOf(root);
    looks.most = 2;
    moves.left = Infinity;
    const refused = await asked();
    const after = allOf(root);
    moves.left = 0;
    looks.most = most;
    const left = [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort();
    return { code: refused?.code ?? refused?.message ?? null, left, again: (await asked())?.message ?? null };
  } finally {
    looks.most = most;
    moves.end();
  }
}

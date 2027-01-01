// ---------------------------------------------------------------------------
// What is written while a person's request is served, file by file (ADR-0090)
// ---------------------------------------------------------------------------
// While an agent works on a unit, a person may ask the gateway for something
// that writes in it too: a stage executed, a cut saved, a take put in place.
// Whose a file is cannot be told afterwards from where it is, or from when it
// changed. So the code that writes it says so, as it does: which file, what it
// was just before, and what it is just after (`reportWrite`, or `reportMaking`
// for one that takes a while to make). Whoever serves the request holds the
// ledger (`withLedger`), and what was not reported is not the request's.
//
// The request is known by its asynchronous context, so that what writes needs
// to be handed nothing: the film package, the style's, the runtime and the
// stages' performers report the same way whoever asks. Outside a ledger, and
// with no agent's turn open in the library, a report costs nothing or one look
// at a folder.
//
// What becomes of what is reported is turn-files.mjs's (`requestLedger`).
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { readRegularFileSync } from "./regular-file.mjs";

/** One for the process, however many copies of this module are loaded in it (built packages, and a test's own). */
const shared = (globalThis[Symbol.for("@studio/contracts/write-ledger")] ??= {
  asked: new AsyncLocalStorage(),
  /** What keeps each file before it is written, where the history has it kept (kept-in-one-go.mjs). */
  keeping: new AsyncLocalStorage(),
  /** The files being made, by a request that reports them once they are, with how many make each. */
  making: new Map(),
});

/** Run `work`, and all it starts, with `ledger` told of what it writes: `{ open(file), text(file, size), add(entry) }`. */
export function withLedger(ledger, work) {
  return shared.asked.run(ledger, work);
}

/** Run `work` with `keep` called, at once, with the files it is about to write, replace or remove, before each is: one that throws leaves them as they are. */
export function withKeeping(keep, work) {
  return shared.keeping.run(keep, work);
}

/** A path as the file system has it, no link followed at its end. */
function whole(file) {
  try {
    return path.join(realpathSync(path.dirname(file)), path.basename(file));
  } catch {
    return path.resolve(file);
  }
}

/** The bytes a report reads at most: a text's. */
const MOST = 8 * 1024 * 1024;

/**
 * What a file is, looked at at once: `{ state, bytes }`, the state as
 * turn-files.mjs has it, and the bytes of a small file `text` holds for.
 */
function look(file, text) {
  try {
    const stat = lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink()) return { state: { link: readlinkSync(file), ctime: String(stat.ctimeNs) }, bytes: null };
    if (!stat.isFile()) return { state: null, bytes: null };
    const state = { size: Number(stat.size), ino: String(stat.ino), mtime: String(stat.mtimeNs), ctime: String(stat.ctimeNs) };
    const bytes = state.size <= MOST && text(file, state.size) ? readRegularFileSync(file, { maxBytes: MOST }) : null;
    return { state, bytes: bytes?.length === state.size ? bytes : null };
  } catch {
    return { state: null, bytes: null };
  }
}

/** The ledger to tell of `files`, when there is one, with those of them a turn is open over; null when none is. */
function ledgerOf(files) {
  const ledger = shared.asked.getStore();
  if (!ledger) return null;
  const over = files.filter((file) => ledger.open(file));
  return over.length > 0 ? { ledger, over } : null;
}

const listed = (files) => [...new Set((Array.isArray(files) ? files : [files]).map(whole))];

/**
 * Write, replace or remove `files` by `work`, which does it at once: nothing
 * else of this process comes between what they were, the work, and what they
 * are. A work that throws has written what it has written.
 */
export function reportWrite(files, work) {
  shared.keeping.getStore()?.(listed(files));
  const told = shared.asked.getStore() ? ledgerOf(listed(files)) : null;
  if (!told) return work();
  const { ledger, over } = told;
  const before = over.map((file) => ({ file, before: look(file, ledger.text) }));
  try {
    return work();
  } finally {
    const at = Date.now();
    for (const each of before) ledger.add({ ...each, after: look(each.file, ledger.text), at });
  }
}

/**
 * Make `files` by `work`, which takes a while: another program, most often.
 * Until it is done they, and what is written beside them under a longer name
 * (`<file>.partial.mp4`) or in them, are nobody's yet. One that fails has made
 * nothing that is reported. `made`: the files it made in a folder of its own
 * among `files`, whose names its answer says.
 */
export async function reportMaking(files, work, { made: madeBy = () => [] } = {}) {
  if (!shared.asked.getStore()) return work();
  const names = listed(files);
  const start = ledgerOf(names);
  if (start) for (const file of start.over) start.ledger.add({ file, before: look(file, start.ledger.text), at: Date.now() });
  for (const file of names) shared.making.set(file, (shared.making.get(file) ?? 0) + 1);
  try {
    const made = await work();
    const end = ledgerOf([...names, ...listed(madeBy(made))]);
    if (end) for (const file of end.over) end.ledger.add({ file, after: look(file, end.ledger.text), at: Date.now() });
    return made;
  } finally {
    for (const file of names) {
      const left = shared.making.get(file) - 1;
      if (left > 0) shared.making.set(file, left);
      else shared.making.delete(file);
    }
  }
}

/** Who the request in progress is made for, `human` or `agent`; undefined outside one that has a ledger. */
export function askedBy() {
  return shared.asked.getStore()?.origin;
}

/** Whether a file is being made by a request that will report it. */
export function beingMade(file) {
  if (shared.making.size === 0) return false;
  for (const made of shared.making.keys()) if (file === made || file.startsWith(`${made}.`) || file.startsWith(made + path.sep)) return true;
  return false;
}

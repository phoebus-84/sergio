// ---------------------------------------------------------------------------
// The thread a look at a library asks the disk by
// ---------------------------------------------------------------------------
// A look (guarded-names.mjs) asks of thousands of folders, some of them on
// another disk, through a link. A call on a disk that does not answer never
// returns: made at once it would hold the process, and made as Node makes them
// it would hold one of the four threads all its files share (disk-gate.mjs). So
// they are made here, at once, in a thread of their own (look-threads.mjs), which is
// all that such a disk then holds. Before each, `beat` counts one more: whoever
// waits tells a disk that is slow from one that is silent.
//
// It keeps what a look has read, for the next one to ask again: each folder it
// listed by its times, and by its list when these may hide a change; each entry,
// link and reference by what is there now. It answers a look with what it was
// first told, so that what changed meanwhile is a change for the next.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import path from "node:path";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { SHARED } from "./look-cells.mjs";
import { namedBy, standing } from "./named-renders.mjs";
import { readRegularFileSync } from "./regular-file.mjs";

/**
 * The coarsest clock a disk gives a folder its time by: a tick of 1 to 16 ms
 * on Linux, by its build (finer since 6.13), a nanosecond's on APFS, a second
 * on HFS+ and old ext, two on FAT. Two changes within one tick leave a folder
 * the same time. So a listing is relied on only when it was read longer than
 * this after its folder was first seen with the time it has: by this process's
 * own clock, whatever the disk's says.
 */
const COARSEST_TICK_MS = 2_000;
/** Whether a folder's times tell a change of what it holds: on Windows it was not tried, and every look reads all. */
const STAMPS_TELL = process.platform !== "win32";
const BY_THE_NANOSECOND = { bigint: true, throwIfNoEntry: false };

const letterOf = (entry) => (entry.isSymbolicLink() ? "l" : entry.isDirectory() ? "d" : "f");
const sameStamp = (a, b) => (a && b
  ? a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.ino === b.ino && a.dev === b.dev && a.mode === b.mode
  : a === null && b === null);

/** Answers what a look asks (`{ what, … }`), one at a time. `beat` is called before each call on the disk. */
export function answering(beat = () => undefined) {
  /** What each part of a look has read, by its number. */
  const memories = new Map();
  const now = () => performance.now();

  /** What a call answers, or `failed` when it cannot be made. */
  const asked = (call, failed) => {
    beat();
    try {
      return call();
    } catch {
      return failed;
    }
  };
  /** Null when nothing is there; undefined when it cannot be told. */
  const stampOf = (at) => asked(() => fs.lstatSync(at, BY_THE_NANOSECOND) ?? null, undefined);
  /** What a folder holds, as one string: a letter and a name for each, sorted, `/` between; null when it is none, or cannot be read. */
  const listOf = (at) => asked(() => fs.readdirSync(at, { withFileTypes: true }).map((entry) => letterOf(entry) + entry.name).sort().join("/"), null);
  const kindOf = (at) => asked(() => {
    const is = fs.lstatSync(at, { throwIfNoEntry: false });
    return is ? letterOf(is) : null;
  }, null);
  const linkOf = (at) => asked(() => fs.readlinkSync(at), null);
  /** The renders that the references of a series name, as text: a line for each episode. */
  const rendersOf = (series, folds) => {
    const texts = [];
    const names = (at) => asked(() => fs.readdirSync(at).sort(), []);
    for (const template of names(path.join(series, "templates"))) {
      const dir = path.join(series, "templates", template, "references");
      for (const entry of standing(names(dir))) texts.push(asked(() => String(readRegularFileSync(path.join(dir, entry))), ""));
    }
    return JSON.stringify([...namedBy(texts, folds)]);
  };
  const readList = (at, stamp, since = now()) => {
    const read = { stamp, since, at: now() };
    return { ...read, said: listOf(at) };
  };
  /** What `memory` was first told of `key`, else what `ask` says now, kept in it. */
  const first = (of, key, ask) => {
    if (!of) return ask();
    if (!of.has(key)) of.set(key, ask());
    return of.get(key);
  };

  /** Ask again for all a memory has: what is not as it was, which it has from now on; null when nothing is. */
  const again = ({ lists, kinds, links, renders }) => {
    const changed = { lists: [], kinds: [], links: [], renders: [] };
    for (const [folder, read] of lists) {
      const stamp = stampOf(folder);
      const as = sameStamp(stamp, read.stamp);
      // One that is not there held nothing, and does not now.
      if (as && STAMPS_TELL && (stamp === null || read.at - read.since > COARSEST_TICK_MS)) continue;
      const next = readList(folder, stamp, as ? read.since : undefined);
      lists.set(folder, next);
      if (next.said !== read.said) changed.lists.push([folder, next.said]);
    }
    for (const [of, ask, into] of [[kinds, kindOf, changed.kinds], [links, linkOf, changed.links]]) {
      for (const [at, was] of of) {
        const is = ask(at);
        if (is === was) continue;
        of.set(at, is);
        into.push([at, is]);
      }
    }
    for (const [key, was] of renders) {
      const is = { ...was, said: rendersOf(was.series, was.folds) };
      if (is.said === was.said) continue;
      renders.set(key, is);
      changed.renders.push([key, is.said]);
    }
    return Object.values(changed).some((each) => each.length > 0) ? changed : null;
  };

  const memoryOf = (number) => {
    if (number === undefined) return undefined;
    if (!memories.has(number)) memories.set(number, { lists: new Map(), kinds: new Map(), links: new Map(), renders: new Map() });
    return memories.get(number);
  };
  return ({ what, memory: number, of, folds }) => {
    if (what === "forget") return void memories.delete(number);
    if (what === "again") return memories.has(number) ? { changed: again(memories.get(number)) } : { lost: true };
    const memory = memoryOf(number);
    if (what === "lists") return of.map((folder) => first(memory?.lists, folder, () => readList(folder, stampOf(folder))).said);
    if (what === "kind") return first(memory?.kinds, of, () => kindOf(of));
    if (what === "link") return first(memory?.links, of, () => linkOf(of));
    if (what === "renders") return first(memory?.renders, of, () => ({ series: of, folds, said: rendersOf(of, folds) })).said;
    throw new Error(`a look asks nothing by the name of ${what}`);
  };
}

/** How long answers are kept before they are said, in milliseconds: many are said at once, and who waits for one waits no longer than this for others. */
const SAID_AFTER_MS = 5;

if (!isMainThread && workerData?.looks) {
  const cells = new Int32Array(workerData.looks);
  const answer = answering(() => Atomics.add(cells, SHARED.beats, 1));
  parentPort.on("message", (questions) => {
    Atomics.add(cells, SHARED.beats, 1); // it is heard, whether or not the disk is asked
    let answers = [];
    let since = performance.now();
    for (const [i, asked] of questions.entries()) {
      Atomics.store(cells, SHARED.at, i);
      if (i > 0 && Atomics.load(cells, SHARED.left) === 1) break;
      try {
        answers.push({ value: answer(asked) });
      } catch (error) {
        answers.push({ error: String(error?.message ?? error) });
      }
      if (performance.now() - since < SAID_AFTER_MS) continue;
      parentPort.postMessage({ answers });
      answers = [];
      since = performance.now();
    }
    parentPort.postMessage({ answers, isAll: true });
  });
}

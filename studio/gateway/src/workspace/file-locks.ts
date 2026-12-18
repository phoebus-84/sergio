// ---------------------------------------------------------------------------
// One file, one lock (#239, #251)
// ---------------------------------------------------------------------------
// A route that changes a file checks it, keeps what it held and changes it,
// each after an `await`: two such changes of one file must not interleave
// (#239). One gateway process serves a library, so the locks are in memory,
// by the file's one key (workspace/file-place.ts: the real path, case folded
// where the file system folds it), never by a path as a request spelled it.
//
// A change takes all the keys it needs at once: a move its two paths, an
// upload every file it writes. A lock on a folder is a lock on everything
// under it, so a folder deleted with everything in it does not run under a
// write to one of its files. A change waits only for the changes asked
// before it that share a key with it, or hold a folder of one: none waits
// for one asked after it, so two moves in opposite directions cannot wait
// on each other for ever.
//
// A lock is held only while the change is made: after the request's body is
// read, never across a wait on a person or the network, and it is released
// however the change ends, a thrown error included.
// ---------------------------------------------------------------------------

import * as path from "node:path";

interface Held {
  keys: readonly string[];
  done: Promise<void>;
}

/** The changes asked and not yet ended, in the order they were asked. */
const asked: Held[] = [];

/** Whether two keys are one file, or one is a folder holding the other. */
function overlap(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short.endsWith(path.sep) ? short : short + path.sep);
}

/** Run `work` once no change asked before it holds one of `keys` or a folder of one; release them however it ends. */
export async function withFileLocks<T>(keys: readonly string[], work: () => Promise<T>): Promise<T> {
  const mine = [...new Set(keys)].sort();
  const before = asked.filter((held) => held.keys.some((key) => mine.some((own) => overlap(key, own))));
  let release!: () => void;
  const entry: Held = { keys: mine, done: new Promise<void>((resolve) => (release = resolve)) };
  asked.push(entry);
  try {
    await Promise.all(before.map((held) => held.done));
    return await work();
  } finally {
    asked.splice(asked.indexOf(entry), 1);
    release();
  }
}

/** How many changes hold or wait for a lock now: none once every request has ended. */
export function fileLocksAsked(): number {
  return asked.length;
}

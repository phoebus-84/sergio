// ---------------------------------------------------------------------------
// Who asks the disk for a look, and what a silent disk holds
// ---------------------------------------------------------------------------
// A look (guarded-names.mjs) is taken in parts, a project of the library each,
// since a project is what a person keeps on another disk. Each part's questions
// go to a thread (look-thread.mjs), one question at a time. One question is
// many calls, however long all of them take; when a single call is not answered
// for `silentMs`, the disk is silent (`Silent`):
//
// - its part is not asked again until the call returns, or the project is a
//   link that leads elsewhere by then: at once it is said to be silent still;
// - the thread is left to wait for it, and what waited behind goes to another.
//   What that thread kept is lost with it (`Lost`), and is read anew.
//
// So a silent disk holds one thread that nothing else needs, once.
//
// A disk that is slow, and answers, is waited for by who needs it, and by no
// other part: projects that are links have threads apart from the rest, and one
// question that takes longer than `slowMs` has what waits behind it asked of
// another. Up to AT_ONCE threads of each kind ask, once any is silent or slow.
// With MOST_SILENT threads waiting, no other
// project that is a link is asked: it is silent too. The library itself, and what is in it
// through no link, always is.
//
// A plan of freeing space asks through its gate (disk.mjs), and never here.
// ---------------------------------------------------------------------------

import { Worker } from "node:worker_threads";
import { gated } from "./disk.mjs";
import { FilesBusyError } from "./file-locks.mjs";

/**
 * How a thread is begun; how long one call may take: a disk that slept answers
 * late, and is known again when it does; how long a person's change waits for the
 * projects it is not of; and how long one question holds others up. A test gives its own.
 */
export const threads = { begin: () => beginThread(), silentMs: 3_000, othersMs: 500, slowMs: 100 };
const LOOKED_AT = 6;
/** What a thread counts until it is asked its first question: it is being begun, however busy the machine is. */
const NOT_BEGUN = 0;
const AT_ONCE = 4;
const MOST_SILENT = 8;

/** The disk of a part does not answer. Whoever takes the look says of which (guarded-names.mjs); of one that stops as a change is being judged, this does. */
export class Silent extends FilesBusyError {
  constructor() {
    super("A disk that the library leads to stopped answering while this was asked: nothing was changed. Try again, and wake or connect that disk if it is said again");
    this.name = "Silent";
    this.why = this.message;
  }
}
/** What was kept of a part is gone, with the thread that kept it: it is asked anew. */
export class Lost extends Error {}

/** A thread, begun with `execArgv`: `ask(question, answered)`, `beats()`, how many calls it has begun, and `end()`. */
export function beginThread(execArgv = []) {
  const looks = new SharedArrayBuffer(4);
  const beats = new Int32Array(looks);
  const worker = new Worker(new URL("./look-thread.mjs", import.meta.url), { workerData: { looks }, execArgv });
  let waiting = null;
  const answered = (error, value) => {
    const done = waiting;
    waiting = null;
    // The process may end while nothing is asked, and not while something is.
    worker.unref();
    done?.(error, value);
  };
  worker.unref();
  worker.on("message", ({ value, error }) => answered(error === undefined ? null : new Error(error), value));
  worker.on("error", (error) => answered(new Lost(error.message)));
  worker.on("exit", () => answered(new Lost("the thread that looks at the library ended")));
  return {
    ask(question, done) {
      waiting = done;
      worker.ref();
      worker.postMessage(question);
    },
    beats: () => Atomics.load(beats, 0),
    leave: () => worker.unref(),
    end: () => void worker.terminate(),
  };
}

/**
 * What waits for a thread, first come first asked. A look of a library asks of
 * each of its projects at once: the rest is not moved as each is taken, or a
 * look would cost by the square of them. `moved` counts what was, for its test.
 */
export class Line {
  #waiting = [];
  #first = 0;
  moved = 0;

  get length() {
    return this.#waiting.length - this.#first;
  }

  push(one) {
    this.#waiting.push(one);
  }

  /** The first, taken; undefined where none waits. */
  shift() {
    if (this.length === 0) return undefined;
    const one = this.#waiting[this.#first];
    this.#waiting[this.#first] = undefined;
    this.#first += 1;
    if (this.#first * 2 >= this.#waiting.length) this.#keep(this.#waiting.slice(this.#first));
    return one;
  }

  /** Take all those that `is` says, or all; answers them in their order. */
  take(is = () => true) {
    const [taken, left] = [[], []];
    for (const one of this.#waiting.slice(this.#first)) (is(one) ? taken : left).push(one);
    this.#keep(left);
    return taken;
  }

  #keep(left) {
    this.moved += left.length;
    this.#waiting = left;
    this.#first = 0;
  }
}

/** The threads that answer: `{ thread, line, at }`, `at` the question under way. */
const pool = new Set();
/** The parts that are silent, by their key: where their link led, and the thread that waits. */
const silent = new Map();
/** How many threads wait for a disk that is silent. */
let held = 0;

/** Whether a part was silent when it was last asked, and is still. `leads`: where its link leads now, asked only of one that was. */
export async function isSilent(key, leads) {
  const was = silent.get(key);
  return was !== undefined && was.leads === await leads();
}

function begunFor(far) {
  const host = { thread: threads.begin(), line: new Line(), at: null, far, slow: false };
  pool.add(host);
  return host;
}

/** Whether a part waits behind the slow question of another. */
const isHeldUp = (host, lane) => host.slow && host.at?.lane.key !== lane.key;
const waitingOn = (host) => host.line.length + (host.at ? 1 : 0);

function hostFor(lane, keeps) {
  const far = lane.leads !== "";
  if (!keeps) {
    // Asked beside the looks: of a thread that none of them holds, while there may be one.
    const free = [...pool].find((host) => host.far === far && waitingOn(host) === 0);
    if (free) return free;
    if ([...pool].filter((host) => host.far === far).length < AT_ONCE && !(far && held >= MOST_SILENT)) return begunFor(far);
  }
  if (lane.host && pool.has(lane.host) && !isHeldUp(lane.host, lane)) return lane.host;
  const kin = [...pool].filter((host) => host.far === far);
  const idle = kin.filter((host) => !isHeldUp(host, lane)).sort((a, b) => waitingOn(a) - waitingOn(b))[0] ?? (kin.length < AT_ONCE ? undefined : kin.sort((a, b) => waitingOn(a) - waitingOn(b))[0]);
  if (!idle || (waitingOn(idle) > 0 && (held > 0 || kin.some((host) => host.slow)) && kin.length < AT_ONCE)) {
    if (held >= MOST_SILENT && far) throw new Silent();
    return (lane.host = begunFor(far));
  }
  return (lane.host = idle);
}

/** Ask a question of the part `lane` (`{ key, leads }`): what the thread answers. Throws Silent, or Lost. */
export async function askOf(lane, question) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await askOnce(lane, question);
    } catch (error) {
      // Of what is not kept, nothing is lost with a thread: another is asked.
      if (!(error instanceof Lost) || question.memory !== undefined || tries >= 20) throw error;
      lane.host = undefined;
    }
  }
}

async function askOnce(lane, question) {
  if (gated()) throw new Error("a look asks a thread of its own where every call goes through the gate");
  // What a thread keeps is asked of that one.
  const keeps = question.memory !== undefined && lane.host !== undefined;
  if (keeps && !pool.has(lane.host)) throw new Lost("the thread that kept it is gone");
  if (keeps && isHeldUp(lane.host, lane) && canBegin(lane.host)) throw new Lost("the thread that kept it is held up");
  const host = hostFor(lane, question.memory !== undefined);
  return new Promise((resolve, reject) => {
    host.line.push({ lane, question, resolve, reject });
    if (!host.at) next(host);
  });
}

const canBegin = (host) => [...pool].filter(({ far }) => far === host.far).length < AT_ONCE;

function next(host) {
  const asked = host.line.shift();
  host.at = asked ?? null;
  host.slow = false;
  if (!asked) return;
  // What waits behind it, of other parts, is asked of another thread.
  const isLong = setTimeout(() => {
    if (host.at !== asked) return;
    host.slow = true;
    if (!canBegin(host)) return;
    for (const one of host.line.take(({ lane }) => lane.key !== asked.lane.key)) one.reject(new Lost("the thread that kept it is held up"));
  }, threads.slowMs);
  let clock;
  let beats = host.thread.beats();
  // Looked at several times in the limit, and counted: a machine that slept in between is seen once.
  let still = 0;
  const watch = () => {
    clock = setTimeout(() => setImmediate(() => { // what has answered while this process was busy is heard first
      if (host.at !== asked) return;
      const now = host.thread.beats();
      // A thread that has not begun yet says nothing of a disk.
      still = now === beats && now !== NOT_BEGUN ? still + 1 : 0;
      beats = now;
      if (still < LOOKED_AT) watch();
      else isGivenUp(host, asked);
    }), threads.silentMs / LOOKED_AT);
  };
  watch();
  host.thread.ask(asked.question, (error, value) => {
    clearTimeout(clock);
    clearTimeout(isLong);
    if (asked.given) return asked.given();
    if (error instanceof Lost) {
      pool.delete(host);
      for (const one of [asked, ...host.line.take()]) one.reject(error);
      return;
    }
    if (error) asked.reject(error);
    else asked.resolve(value);
    next(host);
  });
}

/** A call is not answered: its thread is left to it, and what waited behind is asked of another. */
function isGivenUp(host, asked) {
  pool.delete(host);
  held += 1;
  const { key, leads } = asked.lane;
  const mine = { leads };
  silent.set(key, mine);
  host.thread.leave();
  asked.given = () => {
    held -= 1;
    if (silent.get(key) === mine) silent.delete(key);
    host.thread.end();
  };
  asked.reject(new Silent());
  for (const one of host.line.take()) one.reject(one.lane.key === key ? new Silent() : new Lost("another disk holds the thread that kept it"));
}


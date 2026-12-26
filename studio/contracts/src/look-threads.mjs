// ---------------------------------------------------------------------------
// Who asks the disk for a look, and what a silent disk holds
// ---------------------------------------------------------------------------
// A look (guarded-names.mjs) is taken in parts, a project of the library each,
// since a project is what a person keeps on another disk. Each part's questions
// go to a thread (look-thread.mjs), which answers one question at a time, and is
// handed many in one message where they are of projects that are no links: a
// library has thousands, and a message costs more than most questions. Which one
// is under way is known at any time, and those after it are taken back from it
// where that one is slow or silent, as if each had been asked alone. One question is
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
import { SHARED } from "./look-cells.mjs";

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

/** A thread, begun with `execArgv`: `askAll(questions, each, done)`, `each` told of each answer in its turn and `done` once no more comes; `at()`, which question is under way; `leaveRest()`, that those after it are not answered; `beats()`, how many calls it has begun; and `end()`. */
export function beginThread(execArgv = []) {
  const looks = new SharedArrayBuffer(4 * Object.keys(SHARED).length);
  const cells = new Int32Array(looks);
  const worker = new Worker(new URL("./look-thread.mjs", import.meta.url), { workerData: { looks }, execArgv });
  let waiting = null;
  const ended = (error) => {
    const { done } = waiting ?? {};
    waiting = null;
    // The process may end while nothing is asked, and not while something is.
    worker.unref();
    done?.(error);
  };
  worker.unref();
  worker.on("message", ({ answers, isAll }) => {
    for (const { value, error } of answers) waiting?.each(error === undefined ? null : new Error(error), value);
    if (isAll) ended(null);
  });
  worker.on("error", (error) => ended(new Lost(error.message)));
  worker.on("exit", () => ended(new Lost("the thread that looks at the library ended")));
  return {
    askAll(questions, each, done) {
      waiting = { each, done };
      Atomics.store(cells, SHARED.at, 0);
      Atomics.store(cells, SHARED.left, 0);
      worker.ref();
      worker.postMessage(questions);
    },
    at: () => Atomics.load(cells, SHARED.at),
    leaveRest: () => Atomics.store(cells, SHARED.left, 1),
    beats: () => Atomics.load(cells, SHARED.beats),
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

/** The threads that answer: `{ thread, line, at, behind }`, `at` the question under way, and `behind` how many it was handed with it are not answered yet. */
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
  const host = { thread: threads.begin(), line: new Line(), at: null, behind: 0, far, slow: false };
  pool.add(host);
  return host;
}

/** Whether a part waits behind the slow question of another. */
const isHeldUp = (host, lane) => host.slow && host.at?.lane.key !== lane.key;
const waitingOn = (host) => host.line.length + (host.at ? 1 + host.behind : 0);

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
  if (keeps && isHeldUp(lane.host, lane) && canMove(lane.host)) throw new Lost("the thread that kept it is held up");
  const host = hostFor(lane, question.memory !== undefined);
  return new Promise((resolve, reject) => {
    host.line.push({ lane, question, resolve, reject });
    if (!host.at) next(host);
  });
}

/** Whether what waits behind a question of `host` can be asked elsewhere: of a thread that can still be begun, or of one that has nothing to do. */
const canMove = (host) => {
  const kin = [...pool].filter(({ far }) => far === host.far);
  return kin.length < AT_ONCE || kin.some((one) => one !== host && waitingOn(one) === 0);
};

/** How many questions one message has at most. */
const MOST_ASKED = 1_000;

/** Ask a thread that takes one question at a time, a test's own, as one that takes many is. */
const askOne = (thread) => (questions, each, done) => thread.ask(questions[0], (error, value) => {
  if (!(error instanceof Lost)) each(error, value);
  done(error instanceof Lost ? error : null);
});

function next(host) {
  const { thread } = host;
  // Those of projects on other disks one by one: one that is silent, or slow, is to hold no other.
  const most = host.far || !thread.askAll ? 1 : MOST_ASKED;
  const all = [];
  while (all.length < most && host.line.length > 0) all.push(host.line.shift());
  host.at = all[0] ?? null;
  host.behind = Math.max(0, all.length - 1);
  host.slow = false;
  if (all.length === 0) return;
  let told = 0;
  let isOver = false;
  /** Those handed to the thread that it is still to answer. */
  const pending = new Set(all);
  /** Take back what is not under way, all or what `is` says: what follows is not to be answered, and what was, and is not said yet, is not waited for. They are asked of another thread, and what this one may say of them still is not heard. */
  const takeBack = (at, is = () => true) => {
    const rest = [...pending].filter((one) => one !== all[at] && is(one));
    if (rest.some((one) => all.indexOf(one) > at)) thread.leaveRest?.();
    for (const one of rest) pending.delete(one);
    host.behind = Math.max(0, pending.size - 1);
    return rest;
  };
  const underWay = () => Math.min(Math.max(told, thread.at?.() ?? 0), all.length - 1);
  // What waits behind a question that is slow, of other parts, is asked of another thread.
  let clockOfSlow;
  const isLong = (was) => {
    clockOfSlow = setTimeout(() => {
      if (isOver) return;
      const at = underWay();
      host.slow = at === was && pending.has(all[at]);
      if (host.slow && canMove(host)) {
        host.at = all[at];
        const { key } = all[at].lane;
        const others = ({ lane }) => lane.key !== key;
        for (const one of [...takeBack(at, others), ...host.line.take(others)]) one.reject(new Lost("the thread that kept it is held up"));
        // The thread leaves what follows: what of it is of the same project comes next.
        for (const one of takeBack(at, (each) => all.indexOf(each) > at)) host.line.push(one);
      }
      isLong(at);
    }, threads.slowMs);
  };
  isLong(0);
  let clock;
  let beats = thread.beats();
  // Looked at several times in the limit, and counted: a machine that slept in between is seen once.
  let still = 0;
  const watch = () => {
    clock = setTimeout(() => setImmediate(() => { // what has answered while this process was busy is heard first
      if (isOver) return;
      const now = thread.beats();
      // A thread that has not begun yet says nothing of a disk.
      still = now === beats && now !== NOT_BEGUN ? still + 1 : 0;
      beats = now;
      if (still < LOOKED_AT) return watch();
      isOver = true;
      clearTimeout(clockOfSlow);
      const at = underWay();
      isGivenUp(host, all[at], takeBack(at));
    }), threads.silentMs / LOOKED_AT);
  };
  watch();
  const each = (error, value) => {
    const one = all[told];
    told += 1;
    if (isOver || !pending.delete(one)) return;
    host.slow = false;
    // The last stays until the thread says it is done: nothing is asked of it before.
    host.at = pending.size > 0 ? pending.values().next().value : one;
    host.behind = Math.max(0, pending.size - 1);
    if (error) one.reject(error);
    else one.resolve(value);
  };
  const done = (error) => {
    clearTimeout(clock);
    clearTimeout(clockOfSlow);
    if (isOver) return all.find((one) => one.given)?.given();
    isOver = true;
    if (error instanceof Lost) {
      pool.delete(host);
      for (const one of [...pending, ...host.line.take()]) one.reject(error);
      return;
    }
    next(host);
  };
  (thread.askAll ?? askOne(thread))(all.map(({ question }) => question), each, done);
}

/** A call is not answered: its thread is left to it, and what waited behind, `rest` of what it was handed with it too, is asked of another. */
function isGivenUp(host, asked, rest) {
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
  for (const one of [...rest, ...host.line.take()]) one.reject(one.lane.key === key ? new Silent() : new Lost("another disk holds the thread that kept it"));
}


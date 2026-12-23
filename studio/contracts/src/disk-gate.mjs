// ---------------------------------------------------------------------------
// Asking a disk that may never answer (ADR-0094)
// ---------------------------------------------------------------------------
// Freeing space looks through folders on whatever disks a library links to. A
// call on a disk that does not answer keeps one of the process's file threads
// until it does, and nothing can take the thread back: Node has four, for all
// its files. So every such call goes through here, whoever asks:
//
// - at most AT_ONCE are out at a time in the whole process, and one is out
//   until it really returns, whether or not anyone still waits for it. One
//   thread is always left for the rest of the process;
// - one that does not answer in ANSWER_MS is given up (NotAnswering). It goes on
//   counting among those out;
// - what is known not to answer is not asked again while it is out, so a second
//   try takes no second thread; and when nothing but such are out, no one waits
//   for a place that may never come.
// ---------------------------------------------------------------------------

/** How many calls are out at once in the process, of its four file threads. */
export const AT_ONCE = 3;

/**
 * How long one is waited for. The largest folder measured, 200,000 files, is
 * listed in a quarter of a second; a disk that slept takes some seconds to turn.
 */
export const ANSWER_MS = 10_000;

/** A disk did not answer. `link`: what was asked, by its path in the library. */
export class NotAnswering extends Error {
  constructor(link, ms) {
    super(`${link} did not answer in ${ms / 1000} s, so what is there, and what it names, is not known`);
    this.name = "NotAnswering";
    this.link = link;
    this.remedy = "Bring the disk it is on back, or remove the link, and ask again (the gateway may have to be started again to let go of a disk that never answers)";
  }
}

/** That it was not told what is there, for one of the two reasons no one who asks may take for an answer of the disk's. */
export const notTold = (error) => error instanceof NotAnswering || error?.name === "AbortError";

/** The calls that are out: `{ at, link, ms, given }`, `given` once it was given up. */
const out = new Set();
/** Those that wait for a place, first come first served. */
const waiting = [];

const givenUp = () => (out.size >= AT_ONCE && [...out].every((one) => one.given) ? out.values().next().value : null);

function next() {
  while (out.size < AT_ONCE && waiting.length > 0) waiting.shift().go();
  const stuck = givenUp();
  if (stuck) for (const one of waiting.splice(0)) one.fail(new NotAnswering(stuck.link(), stuck.ms));
}

/**
 * Ask the disk about `at`, said as `link()` if it does not answer: `call` is given
 * what to call when it is done, as a callback of Node's, and what to call when
 * it is still at it (a file read a piece at a time). `done(error, value)` once,
 * and never after `signal` or the time has ended it. By callbacks: tens of
 * thousands are asked, and a promise for each costs more than the asking.
 */
export function ask({ at, link, signal, answerMs = ANSWER_MS }, call, done) {
  let over = false;
  const finish = (error, value) => {
    if (over) return;
    over = true;
    signal?.removeEventListener("abort", stop);
    done(error, value);
  };
  const place = { go, fail: finish };
  function stop() {
    const i = waiting.indexOf(place);
    if (i >= 0) waiting.splice(i, 1);
    finish(signal.reason);
  }
  function go() {
    const one = { at, link, ms: answerMs, given: false };
    out.add(one);
    const giveUp = () => {
      one.given = true;
      finish(new NotAnswering(link(), answerMs));
      next();
    };
    // Also of one nobody waits for any more: it is no less in the way.
    // What has answered while this process was busy is heard first.
    const late = () => setImmediate(() => { if (out.has(one)) giveUp(); });
    let clock = setTimeout(late, answerMs);
    call((error, value) => {
      if (!out.delete(one)) return;
      clearTimeout(clock);
      finish(error, value);
      next();
    }, () => {
      if (one.given) return;
      clearTimeout(clock);
      clock = setTimeout(late, answerMs);
    });
  }
  if (signal?.aborted) return finish(signal.reason);
  for (const one of out) if (one.given && one.at === at) return finish(new NotAnswering(link(), one.ms));
  const stuck = givenUp();
  if (stuck) return finish(new NotAnswering(stuck.link(), stuck.ms));
  signal?.addEventListener("abort", stop, { once: true });
  if (out.size < AT_ONCE) go();
  else waiting.push(place);
}

/** The same of what answers a promise: `work` is handed what to call when it is still at it. */
export const asked = (what, work) => new Promise((resolve, reject) => {
  ask(what, (done, alive) => {
    work(alive).then((value) => done(null, value), done);
  }, (error, value) => (error ? reject(error) : resolve(value)));
});

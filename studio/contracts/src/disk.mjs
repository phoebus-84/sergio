// ---------------------------------------------------------------------------
// The disk, as freeing space asks it (ADR-0094)
// ---------------------------------------------------------------------------
// `node:fs/promises` by the same names, for the modules that plan and free
// space and those they call. What is asked inside `within` goes, call by call,
// through the one gate of the process (disk-gate.mjs), whichever module asks
// it, and nothing has to be handed down for that. Outside, as for every other
// route that uses the same modules, a call is node:fs's own.
//
// Once one call of a `within` did not answer, or its signal stopped it, no
// other of it is made: each is refused with the same reason. So a `catch` that
// takes any error for "it is not there" can take a disk that hangs for that,
// and nothing comes of it: nothing is read, written or removed after.
//
// A module of the step imports this and never node:fs; tests hold it
// (test/disk.test.mjs), by its source and by what a plan and a drop call.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import * as path from "node:path";
import { ANSWER_MS, NotAnswering, ask } from "./disk-gate.mjs";

const asking = new AsyncLocalStorage();

/** What a person calls the place at `at`: its path in the library, or the link that leads to the folder out of it that it is in. */
function nameOf(from, at) {
  let best = null;
  for (let one = from; one; one = one.around) {
    for (const [dir, name] of one.names) {
      const rest = path.relative(dir, at);
      if (rest === ".." || rest.startsWith(`..${path.sep}`) || path.isAbsolute(rest) || (best && best.dir.length >= dir.length)) continue;
      best = { dir, name: name || rest.split(path.sep).join("/") || "The library" };
    }
  }
  return best?.name ?? at;
}

/** End `one`, and what is around it, with why; whoever stopped only this one does not stop those. */
function end(one, error) {
  one.failed ??= error;
  if (error instanceof NotAnswering && one.around) end(one.around, error);
}

/** Ask for `call` of `at` as part of `one`. */
function through(one, at, call, done, more) {
  if (one.failed) return void done(one.failed);
  ask({ at, link: () => nameOf(one, path.resolve(String(at))), signal: one.signal, answerMs: one.answerMs, ...more }, call, (error, value) => {
    if (error instanceof NotAnswering || (error && one.signal?.aborted && error === one.signal.reason)) end(one, error);
    // Another's call can be what lets this one go: what follows is this one's all the same.
    asking.run(one, done, error, value);
  });
}

/**
 * Do `work` with every call it makes here through the gate, each waited for
 * `answerMs`, until `signal` stops them. `names`: what folders are called, as
 * `[dir, name]`, for a refusal to say which did not answer.
 */
export const within = ({ signal, answerMs = ANSWER_MS, names = [] }, work) =>
  asking.run({ signal, answerMs, names: new Map(names), around: asking.getStore(), failed: null }, work);

/** The same for what only reads: a call that was not answered, or was stopped, is what comes of it, whatever became of it on the way. */
export const reading = (options, work) => within(options, async () => {
  let answer;
  try {
    answer = await work();
  } catch (error) {
    throw failed() ?? error;
  }
  if (failed()) throw failed();
  return answer;
});

/** Why nothing more is asked here, once a call was not answered or was stopped; else null. */
export const failed = () => asking.getStore()?.failed ?? null;

/** Throw that, if there is one: before anything is kept beyond the plan or the run, which a call cut short must not answer for. */
export const goOn = () => {
  if (failed()) throw failed();
};

/** Whether what is asked here goes through the gate. */
export const gated = () => asking.getStore() !== undefined;

/** Say what the folder `dir` is called here, `""` for the library. */
export const called = (dir, name) => void asking.getStore()?.names.set(dir, name);

/** One call of the gate, whatever it is made of. */
const asOne = (work) => (at, ...rest) => {
  const one = asking.getStore();
  if (!one) return work(at, ...rest);
  return new Promise((resolve, reject) => {
    through(one, at, (done) => work(at, ...rest).then((value) => done(null, value), done), (error, value) => (error ? reject(error) : resolve(value)));
  });
};
const plain = (name) => asOne((at, ...rest) => fs.promises[name](at, ...rest));

export const access = plain("access");
export const appendFile = plain("appendFile");
export const chmod = plain("chmod");
export const copyFile = plain("copyFile");
export const lstat = plain("lstat");
export const mkdir = plain("mkdir");
export const readFile = plain("readFile");
export const readdir = plain("readdir");
export const readlink = plain("readlink");
export const realpath = plain("realpath");
export const rename = plain("rename");
export const rmdir = plain("rmdir");
export const stat = plain("stat");
export const writeFile = plain("writeFile");
export const { constants } = fs;

/** One that was asked and not answered can still happen when the disk is back: the error has its place as `removing`. */
export const rm = (at, options) => removing(at, () => plain("rm")(at, options));
async function removing(at, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof NotAnswering && error.asked && error.removing === undefined) error.removing = at;
    throw error;
  }
}

/**
 * Remove what is at `at` by `work`, which takes none of this process's file
 * threads (it has a thread of its own) and may wait `waitMs` for a lock before it begins: so it takes no
 * place of the gate, and is waited for that much longer; `signal` ends the wait at once, and it may go all the same.
 */
export const removeApart = (at, work, waitMs, signal) => removing(at, () => new Promise((resolve, reject) => {
  const one = asking.getStore();
  if (!one) return void work().then(resolve, reject);
  if (one.failed) return void reject(one.failed);
  if (signal?.aborted) return void reject(signal.reason);
  const ms = one.answerMs + waitMs;
  const timer = setTimeout(() => {
    const error = new NotAnswering(nameOf(one, at), ms, true);
    end(one, error);
    reject(error);
  }, ms);
  const stop = () => reject(signal.reason);
  signal?.addEventListener("abort", stop, { once: true });
  work().then(resolve, reject).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  });
}));

/** What the folder at `at` holds, to a callback: for the tens of thousands of a library, where a promise for each costs more than its listing. */
export function list(at, done) {
  const one = asking.getStore();
  const call = (answer) => fs.readdir(at, { withFileTypes: true }, answer);
  if (one) through(one, at, call, done);
  else call(done);
}

/** A pipe, a socket or a device was where a file should be: it was not read. */
export class NotRegularFile extends Error {
  constructor(at) {
    super(`Path "${at}" is not a regular file: a FIFO, a socket or a device is not read`);
    this.name = "NotRegularFile";
    this.code = "NOT_A_REGULAR_FILE";
  }
}

/** Open a file to read it, without waiting: a pipe with nobody at its other end would be waited on for good. What was opened is looked at, and only a file is handed on; a folder too, whose read says what it is. */
function openToRead(file, _flags, mode, done) {
  fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0), mode, (error, fd) => {
    // A socket, and a device with nothing behind it, are refused by the open itself.
    if (error) return void done(error.code === "ENXIO" ? new NotRegularFile(file) : error);
    fs.fstat(fd, (failed, stat) => {
      if (!failed && (stat.isFile() || stat.isDirectory())) return void done(null, fd);
      fs.close(fd, () => done(failed ?? new NotRegularFile(file)));
    });
  });
}

/** A regular file opened to be read, and its `stat`; `refuse`, given its length, answers why it is not taken, or null. */
async function opened(at, refuse) {
  const handle = await fs.promises.open(at, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)).catch((error) => {
    throw error.code === "ENXIO" ? new NotRegularFile(at) : error;
  });
  try {
    const stat = await handle.stat();
    const why = stat.isFile() ? refuse(stat.size) : new NotRegularFile(at);
    if (why) throw why;
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** The bytes a handle has now, `size` of them at the most: one that grows holds nobody. */
async function bytesOf(handle, size) {
  const bytes = Buffer.allocUnsafe(size);
  let at = 0;
  while (at < size) {
    const { bytesRead } = await handle.read(bytes, at, size - at, at);
    if (bytesRead === 0) break;
    at += bytesRead;
  }
  return bytes.subarray(0, at);
}

/** What a regular file holds as it is opened (regular-file.mjs has the two of them for everybody else). */
export const readRegular = asOne(async (at, refuse) => {
  const { handle, stat } = await opened(at, refuse);
  try {
    return await bytesOf(handle, stat.size);
  } finally {
    await handle.close();
  }
});
/** The same, held open: `{ handle, stat }`, for whoever closes it. */
export const openRegular = asOne(opened);

/** A file read a piece at a time, each piece asked for by itself: a long one is waited for as long as it comes. What is no regular file is refused (`NotRegularFile`), and not waited on. */
export function createReadStream(at, options = {}) {
  const one = asking.getStore();
  if (!one) return fs.createReadStream(at, { ...options, fs: { open: openToRead, read: fs.read, close: fs.close } });
  // What was opened is closed, whatever ended the reading, once the disk is done with it: it waits for its place.
  let out = null;
  const close = (fd) => ask({ at: Symbol("a file that is closed"), link: () => nameOf(one, at), patient: true }, (done) => fs.close(fd, done), () => undefined);
  const asked = (call, unheard) => (done) => {
    let back;
    out = new Promise((resolve) => { back = resolve; });
    call((error, ...values) => {
      out = null;
      back();
      if (!done(error, values) && !error) unheard?.(...values);
    });
  };
  return fs.createReadStream(at, {
    ...options,
    fs: {
      open: (file, flags, mode, done) => through(one, at, asked((answer) => openToRead(file, flags, mode, answer), close), (error, values) => done(error, ...(values ?? []))),
      read: (fd, buffer, offset, length, position, done) => through(one, at, asked((answer) => fs.read(fd, buffer, offset, length, position, answer)), (error, values) => done(error, ...(values ?? []))),
      close: (fd, done) => {
        if (out) void out.then(() => close(fd));
        else close(fd);
        done(null);
      },
    },
  });
}

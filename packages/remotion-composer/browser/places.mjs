// Where the headless Chrome videos are drawn with is kept. No dependencies,
// and plain JavaScript: a render, the music check (@av/strudel) and the doctor
// all ask it here, so that they never disagree.
// Never a place of the folder a process starts in, nor one a file names.

import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

/** The variable that names another folder for it, in the environment alone. */
export const BROWSER_DIR_ENV = 'SERGIO_BROWSER_DIR';

/** How ensure.mjs ends when there is no browser, for who starts it to tell why: it can be kept nowhere, or could not be fetched. */
export const NO_BROWSER_EXITS = Object.freeze({'not-writable': 3, 'not-fetched': 4});

/** This package. */
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** The person's cache, beside where the models are: used by an engine whose own folder cannot be written. */
const cache = () => join(homedir(), '.cache', 'sergio', 'browser');

/**
 * The folders it may be kept under, in the order they are looked in: the one
 * SERGIO_BROWSER_DIR names, alone; else this package (`home`, but for tests),
 * then the person's cache.
 */
export function browserPlaces(home = PACKAGE, env = process.env) {
  const named = env[BROWSER_DIR_ENV];
  if (named) {
    if (!isAbsolute(named)) throw new Error(`${BROWSER_DIR_ENV} is ${named}: it names a folder by its whole path, from the root of the disk`);
    return [named];
  }
  return [home, cache()].filter((folder) => isAbsolute(folder));
}

/** Where Remotion keeps the browsers it fetches when it is started in `folder`, which has a package.json. */
export const keptIn = (folder) => join(folder, 'node_modules', '.remotion');

/** What `look` finds, or null when what it looked at is there no more: another process may be fetching the same browser. */
const unlessGone = (look) => {
  try {
    return look();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

/**
 * Whether Remotion, started in `folder`, looks there and nowhere above: it goes
 * by the package.json, a plain file here. Null when there is none yet.
 */
const isNamed = (folder) => unlessGone(() => lstatSync(join(folder, 'package.json')))?.isFile() ?? null;

/** Whether a browser of that kind was fetched whole under `folder`: its version is written last. */
const holds = (folder, mode) => existsSync(join(keptIn(folder), mode === 'headless-shell' ? 'chrome-headless-shell' : 'chrome-for-testing', 'VERSION'));

/**
 * Why what is in `folder` is not to be run, when it is the person's cache: the
 * folder is theirs and nobody else can look or write in it (0700), and all that
 * is in it is theirs, is writable by nobody else, and is no link out of it. With
 * the command that puts it right, where one does: what others could write is not
 * mended unasked. Null when it holds, when there is no folder yet, and for the
 * other places: the engine's own is as the engine is, and a person answers for
 * the one they name. Windows keeps a person's own folder by its permissions,
 * which are not read.
 */
export function whyNotTheirs(folder) {
  const top = folder === cache() && process.getuid ? unlessGone(() => lstatSync(folder)) : null;
  if (!top) return null;
  const person = process.getuid();
  if (!top.isDirectory() || top.uid !== person) return "it is not a folder of the person's own";
  if ((top.mode & 0o077) !== 0) return `others can look in it: delete it, or if only you wrote in it, chmod -R go-rwx "${folder}"`;
  const real = realpathSync(folder);
  const each = (dir) => {
    for (const entry of unlessGone(() => readdirSync(dir)) ?? []) {
      const path = join(dir, entry);
      const is = unlessGone(() => lstatSync(path));
      if (!is) continue;
      if (is.uid !== person) return `${path} is another's: delete the folder`;
      if (is.isSymbolicLink()) {
        const to = unlessGone(() => realpathSync(path));
        if (!to?.startsWith(real + sep)) return `${path} is a link out of it: delete the folder`;
      } else if ((is.mode & 0o022) !== 0) return `${path} can be written by others: delete the folder, or if only you wrote in it, chmod -R go-w "${folder}"`;
      else if (is.isDirectory()) {
        const why = each(path);
        if (why) return why;
      }
    }
    return null;
  };
  return each(folder);
}

/** The folder of a browser of that kind that was fetched whole and may be run, the first of the places; null when there is none. */
export function whereBrowserIs(mode = 'headless-shell', home = PACKAGE, env = process.env) {
  return browserPlaces(home, env).find((folder) => holds(folder, mode) && isNamed(folder) && whyNotTheirs(folder) === null) ?? null;
}

/**
 * Makes `folder` ready for Remotion to fetch a browser into: the folders, tried
 * by making one more, and a package.json. Null when it is, else why not. The
 * person's cache is made 0700.
 */
export function whyNotInto(folder, mode = 'headless-shell') {
  try {
    if (folder === cache() && !existsSync(folder)) {
      mkdirSync(folder, {recursive: true, mode: 0o700});
      chmodSync(folder, 0o700);
    }
    const why = whyNotTheirs(folder);
    if (why) return why;
    if (isNamed(folder) === false) return 'its package.json is no plain file';
    mkdirSync(keptIn(folder), {recursive: true});
    rmdirSync(mkdtempSync(join(keptIn(folder), 'try-')));
    if (isNamed(folder) === null) writeFileSync(join(folder, 'package.json'), '{"private":true}\n');
    return null;
  } catch (error) {
    if (!error.code) throw error;
    const cannot = `it cannot be written: ${error.code}`;
    return holds(folder, mode) && isNamed(folder) === null ? `it holds one, but not the package.json it is found by, and ${cannot}` : cannot;
  }
}

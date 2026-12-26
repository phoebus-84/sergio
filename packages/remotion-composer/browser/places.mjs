// Where the headless Chrome videos are drawn with is kept. No dependencies,
// and plain JavaScript: a render, the music check (@av/strudel) and the doctor
// all ask it here, so that they never disagree.
// Never a place of the folder a process starts in, nor one a file names.

import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

/** The variable that names another folder for it, in the environment alone. */
export const BROWSER_DIR_ENV = 'SERGIO_BROWSER_DIR';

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

/**
 * Why what is in `folder` is not to be run, when it is the person's cache: the
 * folder is theirs and nobody else can look or write in it (0700), and all that
 * is in it is theirs, is writable by nobody else, and is no link out of it. Null
 * when it holds, when there is no folder yet, and for the other places: the
 * engine's own is as the engine is, and a person answers for the one they name.
 * Windows keeps a person's own folder by its permissions, which are not read.
 */
export function whyNotTheirs(folder) {
  if (folder !== cache() || !process.getuid || !existsSync(folder)) return null;
  const person = process.getuid();
  const top = lstatSync(folder);
  if (!top.isDirectory() || top.uid !== person || (top.mode & 0o077) !== 0) return "it is not the person's alone, as a folder of theirs that is 0700 is";
  const real = realpathSync(folder);
  const each = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      const is = lstatSync(path);
      if (is.uid !== person) return `${path} is another's`;
      if (is.isSymbolicLink()) {
        if (!existsSync(path) || !realpathSync(path).startsWith(real + sep)) return `${path} is a link out of it`;
      } else if ((is.mode & 0o022) !== 0) return `${path} can be written by others`;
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
  // Its version is written last.
  const whole = (folder) => existsSync(join(keptIn(folder), mode === 'headless-shell' ? 'chrome-headless-shell' : 'chrome-for-testing', 'VERSION'));
  return browserPlaces(home, env).find((folder) => whole(folder) && whyNotTheirs(folder) === null) ?? null;
}

/** Why nothing can be fetched into `folder`, tried by making a folder there; null when it can. The person's cache is made 0700. */
export function whyNotInto(folder) {
  try {
    if (folder === cache() && !existsSync(folder)) {
      mkdirSync(folder, {recursive: true, mode: 0o700});
      chmodSync(folder, 0o700);
    }
    const why = whyNotTheirs(folder);
    if (why) return why;
    mkdirSync(keptIn(folder), {recursive: true});
    rmdirSync(mkdtempSync(join(keptIn(folder), 'try-')));
    return null;
  } catch (error) {
    return error.code ?? String(error);
  }
}

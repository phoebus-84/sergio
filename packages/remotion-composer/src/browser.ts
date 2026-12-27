// The headless Chrome everything here is drawn in: the engine's own, under
// this package or where browser/places.mjs says, whatever folder the process
// was started in. Remotion looks for
// its browser by that folder unless it is given one, so what opens a browser is
// called from here, with it: no other file takes these from @remotion/renderer
// (test/browser.test.ts).

import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ownRuntime} from '@av/start-environment/runtime';
import * as remotion from '@remotion/renderer';
import {NO_BROWSER_EXITS} from '../browser/places.mjs';
import {NoBrowserError} from './errors.js';

export type ChromeMode = 'headless-shell' | 'chrome-for-testing';

/** This package: src/ and its build are both one folder below it. */
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const known = new Map<ChromeMode, Promise<string>>();

/**
 * The path of the engine's own headless Chrome, fetched once, into this package
 * when it can be written (browser/ensure.mjs). `home` stands for this package
 * in tests; a process asks once per mode.
 */
export function engineBrowser(mode: ChromeMode = 'headless-shell', home: string = PACKAGE): Promise<string> {
  let found = known.get(mode);
  if (!found) {
    found = ensure(mode, home);
    known.set(mode, found);
    found.catch(() => known.delete(mode));
  }
  return found;
}

function ensure(mode: ChromeMode, home: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const {command, args} = ownRuntime([path.join(PACKAGE, 'browser', 'ensure.mjs'), mode, home]);
    const child = spawn(command, args, {cwd: PACKAGE, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
    let out = '', err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err = (err + chunk).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => {
      const found = out.trim();
      const why = (Object.keys(NO_BROWSER_EXITS) as (keyof typeof NO_BROWSER_EXITS)[]).find((one) => NO_BROWSER_EXITS[one] === code);
      if (code === 0 && path.isAbsolute(found)) resolve(found);
      else if (why) reject(new NoBrowserError(why, err.trim()));
      else reject(new Error(err.trim() || `the program that finds the headless Chrome videos are drawn with ended (${code})`));
    });
  });
}

/** What Remotion says of a browser that is there and does not start: BrowserRunner.js, whichever of its functions opened it. */
const NOT_STARTED = /Failed to launch the browser process|while trying to connect to the browser/;

/** Have Remotion do what opens a browser: one that does not start is said as such, apart from what fails in it. */
const opening = <T>(work: Promise<T>): Promise<T> => work.catch((error: unknown) => {
  const said = error instanceof Error ? error.message : String(error);
  throw NOT_STARTED.test(said) ? new NoBrowserError('does-not-start', said) : error;
});

const given = async <T extends {chromeMode?: ChromeMode; browserExecutable?: unknown}>(options: T): Promise<T> =>
  ({...options, browserExecutable: await engineBrowser(options.chromeMode)});

export const openBrowser = async (browser: 'chrome', options: NonNullable<Parameters<typeof remotion.openBrowser>[1]> = {}) =>
  opening(remotion.openBrowser(browser, await given(options)));
export const selectComposition = async (options: Parameters<typeof remotion.selectComposition>[0]) => opening(remotion.selectComposition(await given(options)));
export const renderStill = async (options: Parameters<typeof remotion.renderStill>[0]) => opening(remotion.renderStill(await given(options)));
export const renderMedia = async (options: Parameters<typeof remotion.renderMedia>[0]) => opening(remotion.renderMedia(await given(options)));

#!/usr/bin/env node
// The headless Chrome this package draws with, found or fetched: prints its
// path. Remotion keeps the browser it downloads by the folder it starts in,
// so this is a program of its own that goes where the browser is kept
// (places.mjs), wherever the process that asks for it was started
// (src/browser.ts).
//
//   npm run browser --workspace @av/remotion-composer [-- chrome-for-testing]
//
// Standard output is the path alone; what is said on the way goes to standard error.

import {existsSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {BROWSER_DIR_ENV, browserPlaces, whereBrowserIs, whyNotInto} from './places.mjs';

const stop = (words) => {
  console.error(words);
  process.exit(1);
};

const [mode = 'headless-shell', home] = process.argv.slice(2);
let places, place;
try {
  places = browserPlaces(home);
  // One already there first, wherever it is; else the first place that can be written.
  place = whereBrowserIs(mode, home);
} catch (error) {
  stop(error.message);
}
const cannot = [];
for (const folder of place ? [] : places) {
  const why = whyNotInto(folder);
  if (why === null) {
    place = folder;
    break;
  }
  cannot.push(`${folder} (${why})`);
}
if (!place) stop(`There is no headless Chrome to draw with yet, and none can be kept in ${cannot.join(' or ')}. Set ${BROWSER_DIR_ENV}, in the environment Sergio is started with, to a folder that can be written, by its whole path`);
// What is fetched is the person's to write, and nobody else's.
process.umask(0o022 | process.umask());
// Remotion looks from here up for a package.json, and keeps the browser beside it.
if (!existsSync(join(place, 'package.json'))) writeFileSync(join(place, 'package.json'), '{"private":true}\n');
process.chdir(place);
const print = console.log;
console.log = console.error;
const {ensureBrowser} = await import('@remotion/renderer');
const notFetched = (error) => stop(`The headless Chrome videos are drawn with could not be fetched into ${place}: ${error.message}`);
// An address that is not found is thrown past the call.
process.on('uncaughtException', notFetched);
let found;
try {
  found = await ensureBrowser({
    chromeMode: mode,
    logLevel: 'error',
    onBrowserDownload: () => {
      console.error(`Fetching the headless Chrome videos are drawn with, once, into ${place}`);
      return {version: null, onProgress: () => {}};
    },
  });
} catch (error) {
  notFetched(error);
}
if (!('path' in found)) stop('Remotion has no headless Chrome for this machine');
print(found.path);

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

import {BROWSER_DIR_ENV, NO_BROWSER_EXITS, browserPlaces, whereBrowserIs, whyNotInto} from './places.mjs';

const stop = (words, exit = 1) => {
  console.error(words);
  process.exit(exit);
};

// What is made and fetched here is the person's to write, and nobody else's,
// whatever their account's own setting: else the next to ask would not take it.
process.umask(0o022 | process.umask());
const [mode = 'headless-shell', home] = process.argv.slice(2);
let places, place;
try {
  places = browserPlaces(home);
  // One already there first, wherever it is; else the first place that can be written.
  place = whereBrowserIs(mode, home);
} catch (error) {
  stop(error.message, NO_BROWSER_EXITS['not-writable']);
}
const cannot = [];
for (const folder of place ? [] : places) {
  const why = whyNotInto(folder, mode);
  if (why === null) {
    place = folder;
    break;
  }
  cannot.push(`${folder} (${why})`);
}
if (!place) stop(`There is no headless Chrome to draw with yet, and none can be kept in ${cannot.join(' or ')}. Set ${BROWSER_DIR_ENV}, in the environment Sergio is started with, to a folder that can be written, by its whole path`, NO_BROWSER_EXITS['not-writable']);
process.chdir(place);
const print = console.log;
console.log = console.error;
const {ensureBrowser} = await import('@remotion/renderer');
const notFetched = (error) => stop(`The headless Chrome videos are drawn with could not be fetched into ${place}: ${error.message}`, NO_BROWSER_EXITS['not-fetched']);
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

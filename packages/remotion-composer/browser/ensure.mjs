#!/usr/bin/env node
// The headless Chrome this package draws with, found or fetched: prints its
// path. Remotion keeps the browser it downloads by the folder it starts in,
// so this is a program of its own that starts in this package, wherever the
// process that asks for the browser was started (src/browser.ts).
//
//   npm run browser --workspace @av/remotion-composer [-- chrome-for-testing]
//
// Standard output is the path alone; what is said on the way goes to standard error.

import {fileURLToPath} from 'node:url';

const [mode = 'headless-shell', home = fileURLToPath(new URL('..', import.meta.url))] = process.argv.slice(2);
process.chdir(home);
const print = console.log;
console.log = console.error;
const {ensureBrowser} = await import('@remotion/renderer');
const found = await ensureBrowser({
  chromeMode: mode,
  logLevel: 'error',
  onBrowserDownload: () => {
    console.error(`Fetching the headless Chrome videos are drawn with, once, into ${home}`);
    return {version: null, onProgress: () => {}};
  },
});
if (!('path' in found)) throw new Error('Remotion has no headless Chrome for this machine');
print(found.path);

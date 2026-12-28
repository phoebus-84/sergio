#!/usr/bin/env node
// render-timeline <timeline.json> <out.mp4> --assets <dir> [--shared <dir,dir>] [--concurrency <n>] [--cache <dir>]

import {readFile} from 'node:fs/promises';
import {ComposerError, renderTimeline} from './index.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith('--') && !['--assets', '--shared', '--concurrency', '--cache'].includes(args[i - 1] ?? ''));
const [timelinePath, outputPath] = positional;
const assetRoot = flag('--assets');
if (!timelinePath || !outputPath || !assetRoot) {
  console.error('Usage: render-timeline <timeline.json> <out.mp4> --assets <dir> [--shared <dir,dir>] [--concurrency <n>] [--cache <dir>]');
  process.exit(1);
}

try {
  const timeline = JSON.parse(await readFile(timelinePath, 'utf8')) as unknown;
  const concurrency = flag('--concurrency');
  const result = await renderTimeline({
    timeline, assetRoot, outputPath,
    // folders outside --assets that assets may come from (a channel's theme release, ADR-0040)
    ...(flag('--shared') ? {sharedRoots: flag('--shared')!.split(',')} : {}),
    ...(flag('--cache') ? {cacheDir: flag('--cache')} : {}),
    ...(concurrency ? {concurrency: Number(concurrency)} : {}),
    onProgress: (p) => process.stderr.write(`\rrendering ${Math.round(p * 100)}%`),
  });
  process.stderr.write('\n');
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  process.stderr.write('\n');
  if (e instanceof ComposerError) {
    console.error(`${e.code}: ${e.message}`);
    // Where it was looked for, and what the system said: for who runs this on their own machine.
    if (e.cause instanceof Error) console.error(e.cause.message);
    process.exit(2);
  }
  throw e;
}

// Which Chrome everything here is drawn in: the engine's own, whatever is in
// the folder the process starts in or in one above it. The browsers of these
// tests are scripts that say they were started and stop. The renderer is the
// build in dist/, as an install makes it: `npm run build` after a change.
import {after, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {cacheTimeline} from './cache-fixture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'composer-browser-')));
after(() => rmSync(root, {recursive: true, force: true}));
const {TESTED_VERSION} = require(path.join(path.dirname(require.resolve('@remotion/renderer/package.json')), 'dist/browser/get-chrome-download-url.js')) as {TESTED_VERSION: string};
const PLATFORM = process.platform === 'darwin' ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64') : process.platform === 'win32' ? 'win64' : process.arch === 'arm64' ? 'linux-arm64' : 'linux64';

/** A browser as Remotion keeps it under `cache`, of the version it expects: a script that writes `mark` and stops. */
function browser(cache: string, mark: string): string {
  const shell = path.join(cache, 'chrome-headless-shell');
  const dir = path.join(shell, PLATFORM, `chrome-headless-shell-${PLATFORM}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(path.join(shell, 'VERSION'), TESTED_VERSION);
  const file = path.join(dir, process.platform === 'win32' ? 'chrome-headless-shell.exe' : PLATFORM === 'linux-arm64' ? 'headless_shell' : 'chrome-headless-shell');
  writeFileSync(file, `#!/bin/sh\n: > '${mark}'\nexit 1\n`);
  chmodSync(file, 0o755);
  return file;
}

describe('the Chrome everything is drawn in', {skip: process.platform === 'win32' && 'the browsers of these tests are shell scripts'}, () => {
  const home = path.join(root, 'engine');
  mkdirSync(home);
  writeFileSync(path.join(home, 'package.json'), '{}');
  const engines = path.join(root, 'ran-the-engines');
  const own = browser(path.join(home, 'node_modules', '.remotion'), engines);

  // Remotion's two places: node_modules of the nearest folder with a package.json, else the folder itself.
  const places: [string, (dir: string, mark: string) => string][] = [
    ['in the folder, which has a package.json', (dir, mark) => { writeFileSync(path.join(dir, 'package.json'), '{}'); browser(path.join(dir, 'node_modules', '.remotion'), mark); return dir; }],
    ['in the folder, which has none', (dir, mark) => { browser(path.join(dir, '.remotion'), mark); return dir; }],
    ['in a folder above, which has a package.json', (dir, mark) => { writeFileSync(path.join(dir, 'package.json'), '{}'); browser(path.join(dir, 'node_modules', '.remotion'), mark); const below = path.join(dir, 'a', 'b'); mkdirSync(below, {recursive: true}); return below; }],
  ];
  for (const [index, [what, plant]] of places.entries()) {
    it(`a render, a cached render and a layout sheet open the engine's, with another ${what}`, async () => {
      const folder = path.join(root, `folder-${index}`);
      mkdirSync(folder);
      const planted = path.join(root, `ran-planted-${index}`);
      const cwd = plant(folder, planted);
      rmSync(engines, {force: true});
      const timeline = path.join(root, 'timeline.json');
      const whole = cacheTimeline();
      writeFileSync(timeline, JSON.stringify({...whole, assets: {}, tracks: whole.tracks.filter((track) => track.id === 'captions')}));
      const {stdout} = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(here, 'fixtures-opens-browser.ts'), path.join(here, '..', 'dist'), home, timeline],
        {cwd, env: {PATH: process.env.PATH, HOME: root, TMPDIR: root}});
      const said = JSON.parse(stdout) as Record<string, string>;
      assert.equal(existsSync(planted), false, 'the browser of the folder was started');
      assert.equal(existsSync(engines), true, `the engine's was not started: ${stdout}`);
      for (const one of ['render', 'cached', 'sheet']) assert.match(said[one]!, /could not (render|draw)/, one);
    });
  }

  it('is found where the engine keeps it, asked from any folder', async () => {
    const {stdout} = await promisify(execFile)(process.execPath, [path.join(here, '..', 'browser', 'ensure.mjs'), 'headless-shell', home], {cwd: root});
    assert.equal(stdout, `${own}\n`);
  });
});

/** The code files of the repository that may open one of Remotion's browsers. */
function code(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'dist'].includes(entry.name) ? [] : code(file);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [file] : [];
  });
}

it('only browser.ts and the program it starts take from Remotion what opens a browser', () => {
  const repository = path.join(here, '..', '..', '..');
  const opens = /\b(openBrowser|ensureBrowser|renderMedia|renderStill|renderFrames|selectComposition|getCompositions)\b/;
  const taken = ['packages', 'studio', 'integrations', 'tools'].flatMap((dir) => code(path.join(repository, dir))).filter((file) => {
    const text = readFileSync(file, 'utf8');
    const from = [...text.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+['"]@remotion\/renderer['"]/g)].map((m) => m[1]!);
    const loaded = /(?:import|require)\(\s*['"]@remotion\/renderer['"]\s*\)/.test(text) || from.some((names) => names.includes('*'));
    return loaded ? opens.test(text) : from.some((names) => opens.test(names));
  });
  assert.deepEqual(taken.map((file) => path.relative(repository, file).split(path.sep).join('/')).sort(),
    ['packages/remotion-composer/browser/ensure.mjs', 'packages/remotion-composer/src/browser.ts']);
});
